const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');
const mammoth = require('mammoth');
const cheerio = require('cheerio');
let Pool = null;
try { ({ Pool } = require('pg')); } catch (_) { /* PostgreSQL is optional for local development. */ }
const { getMarketSnapshot, calc, makeQuote } = require('./rates');
const { verifyUsdtTransfer } = require('./chain-verification');
const TurkishBanks = require('../assets/bank-directory');
const { makeSyntheticIdentity, makeSyntheticUsername, makeSyntheticMembers, makeSyntheticTransactions, makeSyntheticWallets, walletForSyntheticDeposit } = require('./synthetic-finance-fixtures');

const ROOT = path.resolve(__dirname, '..');
const PACKAGE_VERSION = require('../package.json').version;
const DATA_DIR = path.join(__dirname, 'data');
const DATA = path.join(DATA_DIR, 'db.json');
const MAINTENANCE_DATA = path.join(DATA_DIR, 'maintenance.json');
const PORT = Number(process.env.PORT || 10000);
const DATABASE_URL = process.env.DATABASE_URL || '';
const USE_POSTGRES = !!DATABASE_URL && !!Pool;
const pool = USE_POSTGRES ? new Pool({ connectionString: DATABASE_URL, ssl: process.env.PGSSL === 'false' ? false : { rejectUnauthorized:false } }) : null;
if(process.env.NODE_ENV==='production'&&!pool){throw new Error('A persistent PostgreSQL DATABASE_URL is required in production.');}
const TTL = Number(process.env.SESSION_TTL_SECONDS || 3600) * 1000;
// Staff sessions are persistent across Render restarts/instances and use a rolling inactivity lifetime.
const configuredStaffTtlSeconds=Number(process.env.STAFF_SESSION_TTL_SECONDS);
const STAFF_SESSION_TTL_SECONDS=Number.isFinite(configuredStaffTtlSeconds)&&configuredStaffTtlSeconds>0
  ?Math.min(2592000,Math.max(3600,configuredStaffTtlSeconds))
  :43200;
const STAFF_TTL=STAFF_SESSION_TTL_SECONDS*1000;
const sessions = new Map();
const resetTokens = new Map();
const passwordResetCodes = new Map(); // email -> {codeHash, expires, attempts, verified}
const verificationCodes = new Map();
const adminSessions = new Map();
const ownerSessions = new Map();
const auditLog = [];
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL||'').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ADMIN_TOTP_SECRET = process.env.ADMIN_TOTP_SECRET || '';
if(process.env.NODE_ENV==='production'&&(!ADMIN_EMAIL||!ADMIN_PASSWORD||!ADMIN_TOTP_SECRET)){console.error('ADMIN_EMAIL, ADMIN_PASSWORD and ADMIN_TOTP_SECRET are required in production.');process.exit(1);}
const TEAM_ADMIN_EMAIL = process.env.TEAM_ADMIN_EMAIL || '';
const TEAM_ADMIN_PASSWORD = process.env.TEAM_ADMIN_PASSWORD || '';
const TEAM_ADMIN_TOTP_SECRET = process.env.TEAM_ADMIN_TOTP_SECRET || '';
const DEFAULT_TEAM_PERMISSIONS = Object.freeze({ dashboard:true, transactions:true, reports:true, wallets:true, support:true });
const SYNTHETIC_FINANCE_SEED_ENABLED = process.env.SYNTHETIC_FINANCE_SEED_ENABLED === 'true';
const SYNTHETIC_TEST_COMMISSION_RATE = 0.03;
const ADMIN_COOKIE = 'sp_admin_session';
const SUPPORT_COOKIE = 'sp_support_session';
const OWNER_COOKIE = 'sp_owner_session';
const DEFAULT_RATE_SETTINGS = { usdTrySpread: 1, trc20FeeUsdt: 0, erc20FeeUsdt: 0, quoteTtlSeconds: 60, maxRateAgeSeconds: 300, minRate: 0, maxRate: 100000 };
const DEFAULT_REQUEST_LIMITS = { depositCooldownSeconds:120, withdrawalCooldownSeconds:120 };
const TX_CONTROL = { autoRejectMinutes: 30, lockMinutes: 5, largeApprovalThreshold: 10000 };
const txLocks = new Map();
const idempotencyCache = new Map();
const quoteStore = new Map();
const requestCooldowns = new Map();
const loginThrottleMemory = new Map();
const totpReplayMemory = new Map();
const LOGIN_FAILURE_LIMIT=5;
const LOGIN_FAILURE_WINDOW_MS=15*60*1000;
const LOGIN_BLOCK_MS=15*60*1000;
const DEFAULT_MAINTENANCE = {
  site: { enabled:false, until:null, message:'Sitemiz güncelleniyor. Daha iyi bir deneyim için kısa bir bakım çalışması yapıyoruz.' },
  panel: { enabled:false, until:null, message:'Yönetim paneli güncelleniyor. Ekip erişimi bakım tamamlandığında yeniden açılacaktır.' }
};
async function getMaintenance(){
  if(pool){const r=await pool.query('SELECT content FROM site_content WHERE id=$1',['maintenance']);const raw=r.rows[0]?.content||{};return {site:{...DEFAULT_MAINTENANCE.site,...(raw.site||{})},panel:{...DEFAULT_MAINTENANCE.panel,...(raw.panel||{})}};}
  try{ if(fs.existsSync(MAINTENANCE_DATA)){ const raw=JSON.parse(fs.readFileSync(MAINTENANCE_DATA,'utf8')); return {site:{...DEFAULT_MAINTENANCE.site,...(raw.site||{})},panel:{...DEFAULT_MAINTENANCE.panel,...(raw.panel||{})}}; } }catch(_){ }
  return JSON.parse(JSON.stringify(DEFAULT_MAINTENANCE));
}
async function saveMaintenance(next){if(pool){await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['maintenance',JSON.stringify(next)]);return next;}fs.writeFileSync(MAINTENANCE_DATA,JSON.stringify(next,null,2));return next;}
async function getMemberPagesAccess(){
  let stored={};
  if(pool){const result=await pool.query('SELECT content FROM site_content WHERE id=$1',['member-pages-access']);stored=result.rows[0]?.content||{};}
  else stored=readDb().memberPagesAccess||{};
  return {enabled:stored.enabled!==false,updatedAt:stored.updatedAt||null};
}
async function saveMemberPagesAccess(enabled){
  const next={enabled:!!enabled,updatedAt:new Date().toISOString()};
  if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['member-pages-access',JSON.stringify(next)]);
  else{const db=readDb();db.memberPagesAccess=next;writeDb(db);}
  return next;
}

async function getRateSettings(){
  if(pool){const r=await pool.query('SELECT content FROM site_content WHERE id=$1',['rate-settings']);return {...DEFAULT_RATE_SETTINGS,...(r.rows[0]?.content||{})};}
  const db=readDb(); return {...DEFAULT_RATE_SETTINGS,...(db.rateSettings||{})};
}
async function saveRateSettings(x){
  const value={...DEFAULT_RATE_SETTINGS,...x};
  if(pool){await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['rate-settings',JSON.stringify(value)]);return value;}
  const db=readDb();db.rateSettings=value;writeDb(db);return value;
}
function rateSnapshotError(snapshot,settings){
  const market=Number(snapshot?.market),spread=Number(settings?.usdTrySpread||0),safeRate=calc(market,spread),ageSeconds=Number(snapshot?.ageMs||0)/1000,maxAge=Number(settings?.maxRateAgeSeconds||DEFAULT_RATE_SETTINGS.maxRateAgeSeconds),minRate=Number(settings?.minRate||0),maxRate=Number(settings?.maxRate||DEFAULT_RATE_SETTINGS.maxRate);
  if(!Number.isFinite(market)||market<=0||!Number.isFinite(safeRate)||safeRate<=0)return {error:'rate_unavailable',message:'Güncel TRY/USDT kuru alınamıyor.'};
  if(!Number.isFinite(spread)||spread<0||spread>=market)return {error:'invalid_rate_spread',message:'Tanımlı kur farkı piyasa kurundan yüksek; TRY işlemleri güvenlik için durduruldu.'};
  if(!Number.isFinite(ageSeconds)||ageSeconds>maxAge)return {error:'rate_stale',message:'Döviz kuru güncellik süresini aştı; güvenliğiniz için işlem durduruldu.'};
  if(minRate>0&&safeRate<minRate)return {error:'rate_below_configured_min',message:'Güncel EC PAYS kuru tanımlı güvenlik alt kurunun altında.'};
  if(maxRate>0&&safeRate>maxRate)return {error:'rate_above_configured_max',message:'Güncel EC PAYS kuru tanımlı güvenlik üst kurunun üzerinde.'};
  return null;
}
async function getCheckedRateSnapshot(settings){
  try{const snapshot=await getMarketSnapshot(),error=rateSnapshotError(snapshot,settings);return {snapshot,error};}
  catch(_){return {snapshot:null,error:{error:'rate_unavailable',message:'Canlı TRY/USDT kuru şu anda alınamıyor.'}};}
}

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, {recursive:true});
function readDb(){ return JSON.parse(fs.readFileSync(DATA,'utf8')); }
function writeDb(db){ fs.writeFileSync(DATA, JSON.stringify(db,null,2)); }
function safeContentLink(value){const raw=String(value||'events.html').trim().slice(0,500);if(!raw||raw.startsWith('//')||raw.includes('\\'))return 'events.html';if(/^[a-z][a-z0-9+.-]*:/i.test(raw)&&!/^https:\/\//i.test(raw))return 'events.html';try{const url=new URL(raw,'https://ecpay.invalid/');return url.origin==='https://ecpay.invalid'||url.protocol==='https:'?raw:'events.html';}catch(_){return 'events.html';}}
function cleanPublishedContent(items){return (Array.isArray(items)?items:[]).filter(x=>x&&['news','event'].includes(x.kind)).slice(0,100).map(x=>({id:String(x.id||`content-${crypto.randomUUID()}`).slice(0,80),kind:x.kind,title:String(x.title||'').trim().slice(0,140),excerpt:String(x.excerpt||'').trim().slice(0,700),image:/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(String(x.image||''))&&String(x.image).length<=1500000?String(x.image):'',cta:String(x.cta||'').trim().slice(0,80),link:safeContentLink(x.link),published:x.published!==false,reward:String(x.reward||'').trim().slice(0,100),deadline:String(x.deadline||'').trim().slice(0,100),createdAt:x.createdAt||new Date().toISOString()})).filter(x=>x.title.length>=3&&x.excerpt.length>=3);}
async function getPublishedContent(){if(pool){const r=await pool.query('SELECT content FROM site_content WHERE id=$1',['published-content']);return cleanPublishedContent(r.rows[0]?.content||[]);}const db=readDb();return cleanPublishedContent(db.publishedContent||[]);}
async function savePublishedContent(items){const clean=cleanPublishedContent(items);if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['published-content',JSON.stringify(clean)]);else{const db=readDb();db.publishedContent=clean;writeDb(db);}return clean;}
const DEFAULT_PUBLIC_STATS_DISPLAY={enabled:false,intervalSeconds:90,membersMin:0,membersMax:0,activeUsersMin:0,activeUsersMax:0,transactionsMin:0,transactionsMax:0,approvedMin:0,approvedMax:0};
async function getPublicStatsDisplay(){
  if(pool){const result=await pool.query('SELECT content FROM site_content WHERE id=$1',['public-stats-display']);return {...DEFAULT_PUBLIC_STATS_DISPLAY,...(result.rows[0]?.content||{})};}
  return {...DEFAULT_PUBLIC_STATS_DISPLAY,...(readDb().publicStatsDisplay||{})};
}
async function savePublicStatsDisplay(input){
  const next={...DEFAULT_PUBLIC_STATS_DISPLAY,enabled:!!input.enabled};
  for(const [minKey,maxKey] of [['membersMin','membersMax'],['activeUsersMin','activeUsersMax'],['transactionsMin','transactionsMax'],['approvedMin','approvedMax']]){
    const min=Number(input[minKey]),max=Number(input[maxKey]);if(!Number.isInteger(min)||!Number.isInteger(max)||min<0||max<min||max>1e9)throw new Error('Her sayaç için 0–1.000.000.000 aralığında tam sayı girin; üst sınır alt sınırdan küçük olamaz.');
    next[minKey]=min;next[maxKey]=max;
  }
  const interval=Number(input.intervalSeconds);if(!Number.isInteger(interval)||interval<30||interval>3600)throw new Error('Güncelleme süresi 30–3600 saniye olmalı.');next.intervalSeconds=interval;next.updatedAt=new Date().toISOString();
  if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['public-stats-display',JSON.stringify(next)]);
  else{const db=readDb();db.publicStatsDisplay=next;writeDb(db);}
  publicStatsCache={at:0,value:null,expiresAt:0};return next;
}
function cleanSupportAttachments(input){
  if(input===undefined||input===null)return [];
  if(!Array.isArray(input)||input.length>4)throw new Error('support_attachment_invalid');
  let total=0;
  const files=input.map(file=>{
    const name=String(file?.name||'attachment').replace(/[\\/\r\n\0]/g,'_').slice(0,120),type=String(file?.type||''),data=String(file?.data||'');
    if(!['application/pdf','image/png','image/jpeg'].includes(type))throw new Error('support_attachment_invalid');
    const match=data.match(/^data:(application\/pdf|image\/png|image\/jpeg);base64,([A-Za-z0-9+/]+={0,2})$/);
    if(!match||match[1]!==type)throw new Error('support_attachment_invalid');
    const bytes=Buffer.from(match[2],'base64');total+=bytes.length;
    if(bytes.length<1||bytes.length>4*1024*1024||total>4*1024*1024)throw new Error('support_attachment_invalid');
    return {name,type,data:`data:${type};base64,${bytes.toString('base64')}`};
  });
  return files;
}
async function getSupportTelegramConfig(){
  if(pool){const r=await pool.query('SELECT content FROM site_content WHERE id=$1',['support-telegram']);return r.rows[0]?.content||{};}
  return readDb().supportTelegramConfig||{};
}
async function saveSupportTelegramConfig(config){
  if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['support-telegram',JSON.stringify(config)]);
  else{const db=readDb();db.supportTelegramConfig=config;writeDb(db);}
  return config;
}
function publicSupportTelegramConfig(config){return {configured:!!config.botToken,tokenHint:config.botToken?`••••${config.botToken.slice(-5)}`:'',chatIds:Array.isArray(config.chatIds)?config.chatIds:[],webhookReady:!!config.webhookSecret};}
async function telegramCall(tokenValue,method,payload){
  const response=await fetch(`https://api.telegram.org/bot${tokenValue}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const result=await response.json().catch(()=>({}));
  if(!response.ok||!result.ok)throw new Error(`telegram_${method}_failed`);
  return result.result;
}
async function forwardSupportMessageToTelegram(ticket,message){
  try{
    const config=await getSupportTelegramConfig();if(!config.botToken||!config.chatIds?.length)return;
    const summary=`EC PAYS destek · ${ticket.id}\nKonu: ${ticket.subject}\nÜye: ${ticket.userName||ticket.userId}\n\n${message.message||'(Ek dosya gönderildi)'}\n\nYanıt: /reply ${ticket.id} mesajınız`;
    for(const chatId of config.chatIds){
      await telegramCall(config.botToken,'sendMessage',{chat_id:chatId,text:summary});
      for(const file of message.attachments||[]){
        const match=file.data.match(/^data:[^;]+;base64,(.+)$/);if(!match)continue;
        const form=new FormData();form.append('chat_id',String(chatId));form.append('caption',`${ticket.id} · ${file.name}`);form.append('document',new Blob([Buffer.from(match[1],'base64')],{type:file.type}),file.name);
        const response=await fetch(`https://api.telegram.org/bot${config.botToken}/sendDocument`,{method:'POST',body:form});const result=await response.json().catch(()=>({}));if(!response.ok||!result.ok)throw new Error('telegram_send_document_failed');
      }
    }
  }catch(error){console.error('Support Telegram delivery failed:',error.message);}
}

function cleanTeamPermissions(value={}){
  return Object.fromEntries(Object.keys(DEFAULT_TEAM_PERMISSIONS).map(key=>[key,value?.[key]===true]));
}
function cleanTeamRole(value){return value==='support_staff'?'support_staff':'team_admin';}
function permissionsForTeamRole(role,value={}){return cleanTeamRole(role)==='support_staff'?{dashboard:false,transactions:false,reports:false,wallets:false,support:true,supportTeamIds:Array.isArray(value.supportTeamIds)?[...new Set(value.supportTeamIds.map(id=>String(id||'').trim()).filter(Boolean))]:[],supportCanApproveDepositIncreases:value.supportCanApproveDepositIncreases===true}:cleanTeamPermissions(value);}
function supportTeamIdsFrom(value,accounts=[]){
  if(value===undefined||value===null)return [];
  if(!Array.isArray(value)||value.length>200)return null;
  const ids=[...new Set(value.map(id=>String(id||'').trim()).filter(Boolean))],allowed=new Set(accounts.filter(account=>cleanTeamRole(account.accessRole)==='team_admin'&&account.active!==false&&!account.deletedAt).map(account=>String(account.id)));
  return ids.every(id=>allowed.has(id))?ids:null;
}
async function getRequestLimits(){
  let stored={};
  if(pool){const result=await pool.query('SELECT content FROM site_content WHERE id=$1',['request-limits']);stored=result.rows[0]?.content||{};}
  else stored=readDb().requestLimits||{};
  const clean=value=>Math.min(86400,Math.max(0,Math.round(Number(value)||0)));
  return {depositCooldownSeconds:clean(stored.depositCooldownSeconds??DEFAULT_REQUEST_LIMITS.depositCooldownSeconds),withdrawalCooldownSeconds:clean(stored.withdrawalCooldownSeconds??DEFAULT_REQUEST_LIMITS.withdrawalCooldownSeconds)};
}
async function saveRequestLimits(value){
  const clean=field=>{const number=Number(value?.[field]);if(!Number.isInteger(number)||number<0||number>86400)throw new Error('Bekleme süreleri 0–86400 saniye arasında tam sayı olmalıdır.');return number;};
  const limits={depositCooldownSeconds:clean('depositCooldownSeconds'),withdrawalCooldownSeconds:clean('withdrawalCooldownSeconds')};
  if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['request-limits',JSON.stringify(limits)]);
  else{const db=readDb();db.requestLimits=limits;writeDb(db);}
  return limits;
}
async function getWithdrawalCompanies(){
  let stored=[];
  if(pool){const result=await pool.query('SELECT content FROM site_content WHERE id=$1',['withdrawal-companies']);stored=result.rows[0]?.content?.companies||[];}
  else{const db=readDb();stored=db.withdrawalCompanies||[];}
  return Array.isArray(stored)?[...new Set(stored.map(value=>String(value||'').trim().slice(0,80)).filter(Boolean))].slice(0,30):[];
}
async function saveWithdrawalCompanies(input){
  const companies=Array.isArray(input)?[...new Set(input.map(value=>String(value||'').trim().replace(/\s+/g,' ').slice(0,80)).filter(Boolean))].slice(0,30):[];
  if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['withdrawal-companies',JSON.stringify({companies})]);
  else{const db=readDb();db.withdrawalCompanies=companies;writeDb(db);}
  return companies;
}
async function getInvestmentCompanies(){let stored=[];if(pool){const q=await pool.query('SELECT content FROM site_content WHERE id=$1',['investment-companies']);stored=q.rows[0]?.content?.companies||[];}else stored=readDb().investmentCompanies||[];return Array.isArray(stored)?[...new Set(stored.map(x=>String(x||'').trim().slice(0,80)).filter(Boolean))].slice(0,30):[];}
async function saveInvestmentCompanies(input){const companies=Array.isArray(input)?[...new Set(input.map(x=>String(x||'').trim().slice(0,80)).filter(Boolean))].slice(0,30):[];if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['investment-companies',JSON.stringify({companies})]);else{const db=readDb();db.investmentCompanies=companies;writeDb(db);}return companies;}
async function getDepositSettings(){
  let stored={};
  if(pool){const result=await pool.query('SELECT content FROM site_content WHERE id=$1',['deposit-settings']);stored=result.rows[0]?.content||{};}
  else stored=readDb().depositSettings||{};
  return {requireTxId:stored.requireTxId!==false,requireWithdrawalTxHash:stored.requireWithdrawalTxHash!==false};
}
async function saveDepositSettings(value){
  const current=await getDepositSettings(),provided=value&&typeof value==='object'?value:{};
  const settings={
    requireTxId:Object.prototype.hasOwnProperty.call(provided,'requireTxId')?provided.requireTxId!==false:current.requireTxId,
    requireWithdrawalTxHash:Object.prototype.hasOwnProperty.call(provided,'requireWithdrawalTxHash')?provided.requireWithdrawalTxHash!==false:current.requireWithdrawalTxHash
  };
  if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['deposit-settings',JSON.stringify(settings)]);
  else{const db=readDb();db.depositSettings=settings;writeDb(db);}
  return settings;
}
const DEFAULT_INVESTMENT_DISTRIBUTION={enabled:true,routingMode:'weighted',preferredTeamId:'',pendingOverflowThreshold:0,pendingOverflowTeamId:'',maxPerTransaction:{USDT:0,TRY:0},maxDailyAmount:{USDT:0,TRY:0},maxDailyCount:0,maxPendingCount:0,teamLimits:{}};
function normalizeInvestmentDistribution(value={},teamIds=null){
  const amount=(v)=>{const n=Number(v??0);return Number.isFinite(n)&&n>=0&&n<=1e15?n:null;};
  const count=(v)=>{const n=Number(v??0);return Number.isInteger(n)&&n>=0&&n<=100000?n:null;};
  const maxPerTransaction={USDT:amount(value.maxPerTransaction?.USDT),TRY:amount(value.maxPerTransaction?.TRY)},maxDailyAmount={USDT:amount(value.maxDailyAmount?.USDT),TRY:amount(value.maxDailyAmount?.TRY)},maxDailyCount=count(value.maxDailyCount),maxPendingCount=count(value.maxPendingCount),pendingOverflowThreshold=count(value.pendingOverflowThreshold??0);
  if(Object.values(maxPerTransaction).some(v=>v===null)||Object.values(maxDailyAmount).some(v=>v===null)||maxDailyCount===null||maxPendingCount===null||pendingOverflowThreshold===null)return null;
  const validIds=teamIds?new Set(teamIds.map(String)):null,teamLimits={};
  for(const [id,raw] of Object.entries(value.teamLimits||{})){
    if(validIds&&!validIds.has(String(id)))continue;
    const weight=count(raw?.weight??1),dailyAmountLimit=amount(raw?.dailyAmountLimit),dailyTransactionLimit=count(raw?.dailyTransactionLimit),pendingCountLimit=count(raw?.pendingCountLimit),perTransactionLimit=amount(raw?.perTransactionLimit);
    if(weight===null||weight<1||weight>100||dailyAmountLimit===null||dailyTransactionLimit===null||pendingCountLimit===null||perTransactionLimit===null)return null;
    teamLimits[String(id)]={weight,dailyAmountLimit,dailyTransactionLimit,pendingCountLimit,perTransactionLimit};
  }
  const routingMode=['weighted','preferred'].includes(value.routingMode)?value.routingMode:'weighted',preferredTeamId=String(value.preferredTeamId||'').slice(0,100),overflowCandidate=String(value.pendingOverflowTeamId||'').slice(0,100),pendingOverflowTeamId=validIds&&!validIds.has(overflowCandidate)?'':overflowCandidate;
  if(pendingOverflowThreshold>0&&!pendingOverflowTeamId)return null;
  return {enabled:value.enabled!==false,routingMode,preferredTeamId,pendingOverflowThreshold,pendingOverflowTeamId,maxPerTransaction,maxDailyAmount,maxDailyCount,maxPendingCount,teamLimits};
}
async function getInvestmentDistributionSettings(client=null){
  let stored={};if(pool){const q=client||pool,result=await q.query('SELECT content FROM site_content WHERE id=$1',['investment-distribution']);stored=result.rows[0]?.content||{};}else stored=readDb().investmentDistribution||{};
  return normalizeInvestmentDistribution({...DEFAULT_INVESTMENT_DISTRIBUTION,...stored,maxPerTransaction:{...DEFAULT_INVESTMENT_DISTRIBUTION.maxPerTransaction,...(stored.maxPerTransaction||{})},maxDailyAmount:{...DEFAULT_INVESTMENT_DISTRIBUTION.maxDailyAmount,...(stored.maxDailyAmount||{})},teamLimits:stored.teamLimits||{}})||DEFAULT_INVESTMENT_DISTRIBUTION;
}
async function saveInvestmentDistributionSettings(value,teamIds){
  const settings=normalizeInvestmentDistribution(value,teamIds);if(!settings)throw new Error('Geçersiz yatırım dağıtım limitleri. Tutarlar sıfır veya üzeri, işlem adetleri tam sayı olmalı.');
  if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['investment-distribution',JSON.stringify(settings)]);
  else{const db=readDb();db.investmentDistribution=settings;writeDb(db);}return settings;
}
const DEFAULT_OWNER_SECURITY_SETTINGS={requireActionTotp:true};
async function getOwnerSecuritySettings(){
  let stored={};
  if(pool){const result=await pool.query('SELECT content FROM site_content WHERE id=$1',['owner-security-settings']);stored=result.rows[0]?.content||{};}
  else stored=readDb().ownerSecuritySettings||{};
  return {...DEFAULT_OWNER_SECURITY_SETTINGS,requireActionTotp:stored.requireActionTotp!==false};
}
async function saveOwnerSecuritySettings(value){
  const settings={requireActionTotp:value?.requireActionTotp!==false,updatedAt:new Date().toISOString()};
  if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['owner-security-settings',JSON.stringify(settings)]);
  else{const db=readDb();db.ownerSecuritySettings=settings;writeDb(db);}
  return settings;
}
async function getTeamCompanyVisibility(){
  let stored={};
  if(pool){const result=await pool.query('SELECT content FROM site_content WHERE id=$1',['team-company-visibility']);stored=result.rows[0]?.content||{};}
  else stored=readDb().teamCompanyVisibility||{};
  return {enabled:stored.enabled!==false};
}
async function saveTeamCompanyVisibility(value){
  const settings={enabled:value?.enabled===true,updatedAt:new Date().toISOString()};
  if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['team-company-visibility',JSON.stringify(settings)]);
  else{const db=readDb();db.teamCompanyVisibility=settings;writeDb(db);}
  return settings;
}
async function verifyOwnerActionTotp(code){
  if(!(await getOwnerSecuritySettings()).requireActionTotp)return true;
  return /^\d{6}$/.test(String(code||''))&&!!ADMIN_TOTP_SECRET&&verifyTotp(ADMIN_TOTP_SECRET,String(code));
}
function makeLegacyTeamAccount(){
  if(!TEAM_ADMIN_EMAIL||!TEAM_ADMIN_PASSWORD||!TEAM_ADMIN_TOTP_SECRET)return null;
  if(TEAM_ADMIN_EMAIL.toLowerCase()===ADMIN_EMAIL.toLowerCase()||TEAM_ADMIN_PASSWORD===ADMIN_PASSWORD||TEAM_ADMIN_TOTP_SECRET===ADMIN_TOTP_SECRET)return null;
  return {id:'TEAM-ADMIN-001',email:TEAM_ADMIN_EMAIL.toLowerCase(),passwordHash:hashPassword(TEAM_ADMIN_PASSWORD),totpSecret:TEAM_ADMIN_TOTP_SECRET,twoFactorEnabled:true,active:true,accessRole:'team_admin',permissions:{...DEFAULT_TEAM_PERMISSIONS},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
}
async function bootstrapTeamAccounts(){
  const existing=await getTeamAccounts();
  if(existing.length)return;
  const account=makeLegacyTeamAccount();if(!account)return;
  await saveTeamAccount(account);
}
async function getTeamAccounts(){
  if(pool){const result=await pool.query('SELECT id,email,display_name AS "displayName",password_hash AS "passwordHash",totp_secret AS "totpSecret",two_factor_enabled AS "twoFactorEnabled",active,access_role AS "accessRole",permissions,wallet_limit AS "walletLimit",collateral_total AS "collateralTotal",collateral_balance AS "collateralBalance",currency,commission_percent AS "commissionPercent",allow_self_disable AS "allowSelfDisable",allow_team_wallet_limit_changes AS "allowTeamWalletLimitChanges",collateral_auto_pause AS "collateralAutoPause",collateral_pause_percent AS "collateralPausePercent",collateral_paused AS "collateralPaused",deposits_paused AS "depositsPaused",require_chain_verification AS "requireChainVerification",show_deposit_company_name AS "showDepositCompanyName",show_withdrawal_company_name AS "showWithdrawalCompanyName",deleted_at AS "deletedAt",created_at AS "createdAt",updated_at AS "updatedAt" FROM team_accounts ORDER BY created_at');return result.rows.map(account=>({...account,accessRole:cleanTeamRole(account.accessRole),displayName:String(account.displayName||'').trim()||account.id,currency:account.currency==='TRY'?'TRY':'USDT',walletLimit:Number(account.walletLimit||0),collateralTotal:Number(account.collateralTotal||0),collateralBalance:Number(account.collateralBalance||0),commissionPercent:Number(account.commissionPercent??3),collateralPausePercent:Number(account.collateralPausePercent??80),allowSelfDisable:!!account.allowSelfDisable,allowTeamWalletLimitChanges:account.allowTeamWalletLimitChanges!==false,collateralAutoPause:!!account.collateralAutoPause,collateralPaused:!!account.collateralPaused,depositsPaused:!!account.depositsPaused,requireChainVerification:account.requireChainVerification!==false,showDepositCompanyName:account.showDepositCompanyName!==false,showWithdrawalCompanyName:account.showWithdrawalCompanyName!==false,permissions:permissionsForTeamRole(account.accessRole,account.permissions)}));}
  return (readDb().teamAccounts||[]).map(account=>({...account,accessRole:cleanTeamRole(account.accessRole),displayName:String(account.displayName||'').trim()||account.id,currency:account.currency==='TRY'?'TRY':'USDT',walletLimit:Number(account.walletLimit||0),collateralTotal:Number(account.collateralTotal||0),collateralBalance:Number(account.collateralBalance||0),commissionPercent:Number(account.commissionPercent??3),collateralPausePercent:Number(account.collateralPausePercent??80),allowSelfDisable:!!account.allowSelfDisable,allowTeamWalletLimitChanges:account.allowTeamWalletLimitChanges!==false,collateralAutoPause:!!account.collateralAutoPause,collateralPaused:!!account.collateralPaused,depositsPaused:!!account.depositsPaused,requireChainVerification:account.requireChainVerification!==false,showDepositCompanyName:account.showDepositCompanyName!==false,showWithdrawalCompanyName:account.showWithdrawalCompanyName!==false,permissions:permissionsForTeamRole(account.accessRole,account.permissions)}));
}
async function saveTeamAccount(account){
  if(pool){await pool.query('INSERT INTO team_accounts (id,email,display_name,password_hash,totp_secret,two_factor_enabled,active,access_role,permissions,wallet_limit,collateral_total,collateral_balance,currency,commission_percent,allow_self_disable,allow_team_wallet_limit_changes,collateral_auto_pause,collateral_pause_percent,collateral_paused,deposits_paused,require_chain_verification,show_deposit_company_name,show_withdrawal_company_name,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25) ON CONFLICT (id) DO UPDATE SET email=EXCLUDED.email,display_name=EXCLUDED.display_name,password_hash=EXCLUDED.password_hash,totp_secret=EXCLUDED.totp_secret,two_factor_enabled=EXCLUDED.two_factor_enabled,active=EXCLUDED.active,access_role=EXCLUDED.access_role,permissions=EXCLUDED.permissions,wallet_limit=EXCLUDED.wallet_limit,collateral_total=EXCLUDED.collateral_total,collateral_balance=EXCLUDED.collateral_balance,currency=EXCLUDED.currency,commission_percent=EXCLUDED.commission_percent,allow_self_disable=EXCLUDED.allow_self_disable,allow_team_wallet_limit_changes=EXCLUDED.allow_team_wallet_limit_changes,collateral_auto_pause=EXCLUDED.collateral_auto_pause,collateral_pause_percent=EXCLUDED.collateral_pause_percent,collateral_paused=EXCLUDED.collateral_paused,deposits_paused=EXCLUDED.deposits_paused,require_chain_verification=EXCLUDED.require_chain_verification,show_deposit_company_name=EXCLUDED.show_deposit_company_name,show_withdrawal_company_name=EXCLUDED.show_withdrawal_company_name,updated_at=EXCLUDED.updated_at',[account.id,account.email,String(account.displayName||account.id),account.passwordHash,account.totpSecret||null,!!account.twoFactorEnabled,account.active!==false,cleanTeamRole(account.accessRole),JSON.stringify(permissionsForTeamRole(account.accessRole,account.permissions)),Number(account.walletLimit||0),Number(account.collateralTotal||0),Number(account.collateralBalance||0),account.currency==='TRY'?'TRY':'USDT',Number(account.commissionPercent||0),!!account.allowSelfDisable,account.allowTeamWalletLimitChanges!==false,!!account.collateralAutoPause,Number(account.collateralPausePercent??80),!!account.collateralPaused,!!account.depositsPaused,account.requireChainVerification!==false,account.showDepositCompanyName!==false,account.showWithdrawalCompanyName!==false,account.createdAt||new Date().toISOString(),account.updatedAt||new Date().toISOString()]);return;}
  const db=readDb();db.teamAccounts=Array.isArray(db.teamAccounts)?db.teamAccounts:[];const index=db.teamAccounts.findIndex(item=>item.id===account.id);const clean={...account,accessRole:cleanTeamRole(account.accessRole),permissions:permissionsForTeamRole(account.accessRole,account.permissions),updatedAt:account.updatedAt||new Date().toISOString()};if(index<0)db.teamAccounts.push(clean);else db.teamAccounts[index]=clean;writeDb(db);
}
function publicTeamAccount(account,metrics={}){const commissionPercent=Number(account.commissionPercent??3),collateralTotal=Math.max(0,Number(metrics.collateralTotal??account.collateralTotal??0)),collateralExposure=Number(metrics.collateralExposure||0),collateralAutoPause=!!account.collateralAutoPause,collateralPausePercent=Number(account.collateralPausePercent??80),atPauseThreshold=collateralTotal>0&&collateralExposure>=collateralTotal*(collateralAutoPause?collateralPausePercent:100)/100,collateralPaused=!!account.collateralPaused||atPauseThreshold,investmentCapacityPaused=Number(metrics.investmentCapacityAvailable||0)<=0;return {id:account.id,displayName:String(account.displayName||'').trim()||account.id,email:account.email,accessRole:cleanTeamRole(account.accessRole),currency:account.currency==='TRY'?'TRY':'USDT',active:account.active!==false,deletedAt:account.deletedAt||null,depositsPaused:!!account.depositsPaused,investmentCapacityPaused,acceptingDeposits:account.active!==false&&!account.depositsPaused&&!collateralPaused&&!investmentCapacityPaused,twoFactorEnabled:!!account.twoFactorEnabled,twoFactorSetupPending:!!account.totpSecret&&!account.twoFactorEnabled,permissions:permissionsForTeamRole(account.accessRole,account.permissions),walletLimit:Number(account.walletLimit||0),collateralTotal,collateralBalance:Number(account.collateralBalance||0),collateralExposure,collateralAvailable:Math.max(0,collateralTotal-collateralExposure),paidChecks:Number(metrics.paidChecks||0),investmentsReceived:Number(metrics.investmentsReceived||0),pendingInvestments:Number(metrics.pendingInvestments||0),repayments:Number(metrics.repayments||0),investmentCapacityAvailable:Number(metrics.investmentCapacityAvailable||0),cashBalance:Number(metrics.cashBalance||0),manualCashAdjustment:Number(metrics.manualCashAdjustment||0),commissionPercent,commissionEarned:Number(metrics.commissionEarnedToday||0),commissionEarnedLifetime:Number(metrics.commissionEarned||0),allowSelfDisable:!!account.allowSelfDisable,allowTeamWalletLimitChanges:account.allowTeamWalletLimitChanges!==false,showDepositCompanyName:true,showWithdrawalCompanyName:true,collateralAutoPause,collateralPausePercent,collateralPaused,requireChainVerification:account.requireChainVerification!==false,createdAt:account.createdAt||null,updatedAt:account.updatedAt||null};}
function readTeamControls(value={},current={},creating=false){
  const number=(key,fallback)=>value[key]===undefined?Number(current[key]??fallback):Number(value[key]);
  const walletLimit=number('walletLimit',0),collateralTotal=number('collateralTotal',0),collateralBalance=number('collateralBalance',creating?collateralTotal:0),collateralPausePercent=number('collateralPausePercent',80),commissionPercent=number('commissionPercent',3),currency=value.currency===undefined?(current.currency==='TRY'?'TRY':'USDT'):String(value.currency).toUpperCase();
  if(!['USDT','TRY'].includes(currency))return null;
  if(!Number.isInteger(walletLimit)||walletLimit<0||walletLimit>5000||![collateralTotal,collateralBalance,collateralPausePercent,commissionPercent].every(Number.isFinite)||collateralTotal<0||collateralBalance<0||collateralPausePercent<0||collateralPausePercent>100||commissionPercent<0||commissionPercent>100)return null;
  const allowSelfDisable=value.allowSelfDisable===undefined?!!current.allowSelfDisable:!!value.allowSelfDisable;
  const allowTeamWalletLimitChanges=value.allowTeamWalletLimitChanges===undefined?current.allowTeamWalletLimitChanges!==false:!!value.allowTeamWalletLimitChanges;


  const collateralAutoPause=value.collateralAutoPause===undefined?!!current.collateralAutoPause:!!value.collateralAutoPause;
  if(collateralAutoPause&&collateralTotal<=0)return null;
  return {walletLimit,collateralTotal,collateralBalance,commissionPercent,allowSelfDisable,allowTeamWalletLimitChanges,collateralAutoPause,collateralPausePercent,currency};
}
async function clearTeamSessions(accountId){
  if(pool){await pool.query("DELETE FROM staff_sessions WHERE portal='admin' AND subject_id=$1",[accountId]);return;}
  for(const [sessionId,session] of adminSessions.entries())if(session.adminId===accountId)adminSessions.delete(sessionId);
}
async function clearOwnerSessions(){
  if(pool){await pool.query("DELETE FROM staff_sessions WHERE portal='owner' AND subject_id='OWNER-001'");return;}
  ownerSessions.clear();
}
function teamPermissionForPath(path){
  if(path==='/api/admin/team/issues')return 'dashboard';
  if(path==='/api/admin/users')return 'transactions';
  if(path.startsWith('/api/admin/user-center')||path.startsWith('/api/admin/user/')||path==='/api/admin/kyc'||path==='/api/admin/kyc/decision')return 'members';
  if(path==='/api/admin/audit')return 'audit';
  if(path.startsWith('/api/admin/transactions'))return 'transactions';
  if(path.startsWith('/api/admin/wallet-addresses'))return 'wallets';
  if(path.startsWith('/api/admin/support'))return 'support';
  if(path==='/api/admin/stats')return 'dashboard';
  if(path.startsWith('/api/admin/finance/')||path==='/api/admin/ledger')return 'reports';
  return 'dashboard';
}

async function pgInit(){
  if(!pool){await bootstrapTeamAccounts();return;}
  await pool.query(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, first_name TEXT NOT NULL, last_name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
    phone TEXT UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', balance NUMERIC(20,8) NOT NULL DEFAULT 0,
    referral_earnings NUMERIC(20,8) NOT NULL DEFAULT 0, referral_code TEXT UNIQUE NOT NULL DEFAULT ('SAFE-' || upper(replace(gen_random_uuid()::text,'-',''))), referred_by TEXT,
    two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE, phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`);
  await pool.query("ALTER TABLE users ALTER COLUMN id SET DEFAULT ('USR-' || upper(replace(gen_random_uuid()::text,'-','')))");
  await pool.query('ALTER TABLE users ALTER COLUMN phone DROP NOT NULL');
  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS balance_currency TEXT NOT NULL DEFAULT 'USDT'");
  await pool.query("ALTER TABLE users ADD CONSTRAINT users_balance_currency_check CHECK (balance_currency IN ('USDT','TRY')) NOT VALID").catch(error=>{if(!String(error.message||'').includes('already exists'))throw error;});
  await pool.query("ALTER TABLE users ALTER COLUMN referral_code SET DEFAULT ('SAFE-' || upper(replace(gen_random_uuid()::text,'-','')))");
  await pool.query(`CREATE OR REPLACE FUNCTION safepays_fill_referral_code()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.referral_code IS NULL OR BTRIM(NEW.referral_code) = '' THEN
        NEW.referral_code := 'SAFE-' || upper(replace(gen_random_uuid()::text,'-',''));
      END IF;
      RETURN NEW;
    END $$`);
  await pool.query(`DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='users'::regclass AND tgname='trg_users_referral_code' AND NOT tgisinternal) THEN
        EXECUTE 'CREATE TRIGGER trg_users_referral_code BEFORE INSERT ON users FOR EACH ROW EXECUTE FUNCTION safepays_fill_referral_code()';
      END IF;
    END $$`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;`);
  await pool.query('ALTER TABLE users ALTER COLUMN username DROP NOT NULL');
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username));`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS kyc_status TEXT NOT NULL DEFAULT 'not_started';`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS kyc_name TEXT;`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS kyc_submitted_at TIMESTAMPTZ;`);
  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS security_status TEXT NOT NULL DEFAULT 'active';");
  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS withdrawal_frozen BOOLEAN NOT NULL DEFAULT FALSE;");
  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS deposit_frozen BOOLEAN NOT NULL DEFAULT FALSE;");
  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS security_reason TEXT;");
  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS security_updated_at TIMESTAMPTZ;");
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS is_test_account BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS is_synthetic BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS test_run_id TEXT');
  await pool.query(`CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY DEFAULT ('TX-' || upper(replace(gen_random_uuid()::text,'-',''))), user_id TEXT NOT NULL REFERENCES users(id), type TEXT NOT NULL, amount NUMERIC(20,8) NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USDT', network TEXT, status TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), tx_hash TEXT
  );`);
  await pool.query("ALTER TABLE transactions ALTER COLUMN id SET DEFAULT ('TX-' || upper(replace(gen_random_uuid()::text,'-','')))");
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS address TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS company_name TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS rejection_reason TEXT');

  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS wallet_id TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS request_key TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS locked_by TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS decision_by TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS decision_at TIMESTAMPTZ');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_request_key ON transactions(request_key) WHERE request_key IS NOT NULL');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_tx_hash_unique ON transactions(LOWER(tx_hash)) WHERE tx_hash IS NOT NULL AND tx_hash <> \'\'');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS is_synthetic BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS test_run_id TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS team_account_id TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS transfer_amount_try NUMERIC(20,2)');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS payment_amount_usdt NUMERIC(20,8)');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS exchange_rate NUMERIC(20,8)');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS support_routing_id TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS claimed_by_team_id TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS payout_wallet_id TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS payout_receipt_data TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS payout_receipt_mime TEXT');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS payout_receipt_name TEXT');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_transactions_test_run ON transactions(test_run_id,created_at) WHERE is_synthetic=TRUE');
  await pool.query(`CREATE TABLE IF NOT EXISTS ledger_entries (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), transaction_id TEXT, direction TEXT NOT NULL,
    amount NUMERIC(20,8) NOT NULL, currency TEXT NOT NULL DEFAULT 'USDT', balance_before NUMERIC(20,8) NOT NULL,
    balance_after NUMERIC(20,8) NOT NULL, reason TEXT NOT NULL, metadata JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_ledger_user_created ON ledger_entries(user_id, created_at DESC)');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_ledger_tx ON ledger_entries(transaction_id)');
  await pool.query('ALTER TABLE ledger_entries ADD COLUMN IF NOT EXISTS is_synthetic BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE ledger_entries ADD COLUMN IF NOT EXISTS test_run_id TEXT');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_ledger_test_run ON ledger_entries(test_run_id,created_at) WHERE is_synthetic=TRUE');
  await pool.query(`CREATE TABLE IF NOT EXISTS synthetic_finance_runs (
    id TEXT PRIMARY KEY, target_user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL, start_date DATE NOT NULL, end_date DATE NOT NULL,
    member_count INTEGER NOT NULL, transaction_count INTEGER NOT NULL, commission_rate NUMERIC(8,6) NOT NULL,
    team_account_id TEXT
  )`);
  await pool.query('ALTER TABLE synthetic_finance_runs ADD COLUMN IF NOT EXISTS team_account_id TEXT');
  await pool.query('CREATE TABLE IF NOT EXISTS site_content (id TEXT PRIMARY KEY, content JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS requested_amount NUMERIC(20,8)');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS received_amount NUMERIC(20,8)');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS secondary_approval JSONB');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS team_commission_percent NUMERIC(5,2)');
  await pool.query(`CREATE TABLE IF NOT EXISTS wallet_addresses (
    id TEXT PRIMARY KEY, network TEXT NOT NULL CHECK (network IN ('TRC20','ERC20','BANK')), address TEXT NOT NULL,
    label TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE, team_id TEXT,
    created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (network,address)
  )`);
  await pool.query('ALTER TABLE wallet_addresses DROP CONSTRAINT IF EXISTS wallet_addresses_network_check');
  await pool.query("ALTER TABLE wallet_addresses ADD CONSTRAINT wallet_addresses_network_check CHECK (network IN ('TRC20','ERC20','BANK'))");
  // Older deployed databases may have this table without the rotation/audit columns.
  // CREATE TABLE IF NOT EXISTS does not add columns to an existing table.
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS team_id TEXT');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS created_by TEXT');
  await pool.query("UPDATE wallet_addresses SET created_by='system:legacy' WHERE created_by IS NULL OR BTRIM(created_by)=''");
  await pool.query("ALTER TABLE wallet_addresses ALTER COLUMN created_by SET DEFAULT 'system:legacy'");
  await pool.query('ALTER TABLE wallet_addresses ALTER COLUMN created_by SET NOT NULL');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS use_count INTEGER NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS min_deposit_amount NUMERIC(20,8)');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS max_deposit_amount NUMERIC(20,8)');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS min_deposit_owner_set BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS max_deposit_owner_set BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS bank_name TEXT');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS account_holder TEXT');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS approval_pending BOOLEAN NOT NULL DEFAULT FALSE CHECK (NOT approval_pending OR NOT active)');
  await pool.query('ALTER TABLE wallet_addresses ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0');
  await pool.query(`CREATE TABLE IF NOT EXISTS deposit_intents (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), wallet_id TEXT NOT NULL REFERENCES wallet_addresses(id),
    amount NUMERIC(20,8) NOT NULL, network TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ
  )`);
  await pool.query('ALTER TABLE deposit_intents ADD COLUMN IF NOT EXISTS company_name TEXT');
  await pool.query('ALTER TABLE deposit_intents ADD COLUMN IF NOT EXISTS transfer_amount_try NUMERIC(20,2)');
  await pool.query("ALTER TABLE deposit_intents ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'USDT'");
  await pool.query('ALTER TABLE deposit_intents ADD COLUMN IF NOT EXISTS payment_amount_usdt NUMERIC(20,8)');
  await pool.query('ALTER TABLE deposit_intents ADD COLUMN IF NOT EXISTS exchange_rate NUMERIC(20,8)');
  await pool.query(`CREATE TABLE IF NOT EXISTS partner_payment_sessions (
    id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, integration_id TEXT NOT NULL, partner_reference TEXT NOT NULL,
    customer_first_name TEXT NOT NULL, customer_last_name TEXT NOT NULL, amount NUMERIC(20,8) NOT NULL,
    currency TEXT NOT NULL, network TEXT NOT NULL, wallet_id TEXT REFERENCES wallet_addresses(id),
    team_account_id TEXT, status TEXT NOT NULL DEFAULT 'created', tx_hash TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL, submitted_at TIMESTAMPTZ,
    decided_at TIMESTAMPTZ, decided_by TEXT, rejection_reason TEXT,
    UNIQUE(integration_id,partner_reference)
  )`);
  await pool.query('ALTER TABLE partner_payment_sessions ALTER COLUMN wallet_id DROP NOT NULL');
  await pool.query('ALTER TABLE partner_payment_sessions ALTER COLUMN team_account_id DROP NOT NULL');
  await pool.query('ALTER TABLE partner_payment_sessions ADD COLUMN IF NOT EXISTS team_commission_percent NUMERIC(5,2)');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_partner_payment_tx_hash ON partner_payment_sessions(LOWER(tx_hash)) WHERE tx_hash IS NOT NULL AND tx_hash<>\'\'');
  await pool.query(`CREATE TABLE IF NOT EXISTS support_tickets (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), subject TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query('ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS assigned_support_id TEXT');
  await pool.query(`CREATE TABLE IF NOT EXISTS support_messages (
    id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
    sender_role TEXT NOT NULL CHECK (sender_role IN ('user','admin')), sender_id TEXT NOT NULL,
    message TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query("ALTER TABLE support_messages ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb");
  await pool.query('CREATE INDEX IF NOT EXISTS idx_support_ticket_user_updated ON support_tickets(user_id,updated_at DESC)');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_support_messages_ticket_created ON support_messages(ticket_id,created_at)');
  await pool.query(`CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY, action TEXT NOT NULL, actor TEXT NOT NULL, meta JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC)');
  await pool.query(`CREATE TABLE IF NOT EXISTS team_accounts (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, totp_secret TEXT,
    two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE, active BOOLEAN NOT NULL DEFAULT TRUE, access_role TEXT NOT NULL DEFAULT 'team_admin',
    permissions JSONB NOT NULL DEFAULT '{"dashboard":true,"transactions":true,"reports":true,"wallets":true,"support":true}'::jsonb,
    wallet_limit INTEGER NOT NULL DEFAULT 0, collateral_total NUMERIC(20,8) NOT NULL DEFAULT 0,
    collateral_balance NUMERIC(20,8) NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USDT', allow_self_disable BOOLEAN NOT NULL DEFAULT FALSE,
    allow_team_wallet_limit_changes BOOLEAN NOT NULL DEFAULT TRUE,
    commission_percent NUMERIC(5,2) NOT NULL DEFAULT 3,
    collateral_auto_pause BOOLEAN NOT NULL DEFAULT FALSE, collateral_pause_percent NUMERIC(5,2) NOT NULL DEFAULT 80,
    collateral_paused BOOLEAN NOT NULL DEFAULT FALSE,
    deposits_paused BOOLEAN NOT NULL DEFAULT FALSE,
    require_chain_verification BOOLEAN NOT NULL DEFAULT TRUE,
    show_deposit_company_name BOOLEAN NOT NULL DEFAULT TRUE,
    show_withdrawal_company_name BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query("ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS access_role TEXT NOT NULL DEFAULT 'team_admin'");
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS wallet_limit INTEGER NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS collateral_total NUMERIC(20,8) NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS collateral_balance NUMERIC(20,8) NOT NULL DEFAULT 0');
  await pool.query("ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'USDT'");
  await pool.query("ALTER TABLE team_accounts ADD CONSTRAINT team_accounts_currency_check CHECK (currency IN ('USDT','TRY')) NOT VALID").catch(error=>{if(!String(error.message||'').includes('already exists'))throw error;});
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS allow_self_disable BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS allow_team_wallet_limit_changes BOOLEAN NOT NULL DEFAULT TRUE');
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS collateral_auto_pause BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS collateral_pause_percent NUMERIC(5,2) NOT NULL DEFAULT 80');
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS collateral_paused BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS deposits_paused BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS currency_changed_at TIMESTAMPTZ');
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS require_chain_verification BOOLEAN NOT NULL DEFAULT TRUE');
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS show_deposit_company_name BOOLEAN NOT NULL DEFAULT TRUE');
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS show_withdrawal_company_name BOOLEAN NOT NULL DEFAULT TRUE');
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS commission_percent NUMERIC(5,2) NOT NULL DEFAULT 3');
  await pool.query("ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT ''");
  await pool.query('ALTER TABLE team_accounts ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ');
  await pool.query(`CREATE TABLE IF NOT EXISTS team_issue_reports (id TEXT PRIMARY KEY,team_account_id TEXT NOT NULL REFERENCES team_accounts(id),team_name TEXT NOT NULL,team_email TEXT NOT NULL,subject TEXT NOT NULL,description TEXT NOT NULL,image_data TEXT,image_mime TEXT,image_name TEXT,status TEXT NOT NULL DEFAULT 'open',reply TEXT,replied_by TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_team_issue_reports_updated ON team_issue_reports(updated_at DESC)');
  await pool.query(`CREATE TABLE IF NOT EXISTS team_capacity_adjustments (id TEXT PRIMARY KEY,team_account_id TEXT NOT NULL REFERENCES team_accounts(id),amount NUMERIC(20,8) NOT NULL CHECK (amount>0),reason TEXT NOT NULL,created_by TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_team_capacity_adjustments_team_created ON team_capacity_adjustments(team_account_id,created_at DESC)');
  await pool.query(`CREATE TABLE IF NOT EXISTS team_cash_adjustments (id TEXT PRIMARY KEY,team_account_id TEXT NOT NULL REFERENCES team_accounts(id),amount NUMERIC(20,8) NOT NULL CHECK (amount<>0),commission_amount NUMERIC(20,8) NOT NULL DEFAULT 0 CHECK (commission_amount>=0),commission_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (commission_percent>=0 AND commission_percent<=100),capacity_amount NUMERIC(20,8) NOT NULL DEFAULT 0,currency TEXT NOT NULL CHECK (currency IN ('USDT','TRY')),reason TEXT NOT NULL,created_by TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query('ALTER TABLE team_cash_adjustments ADD COLUMN IF NOT EXISTS commission_amount NUMERIC(20,8) NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE team_cash_adjustments ADD COLUMN IF NOT EXISTS commission_percent NUMERIC(5,2) NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE team_cash_adjustments ADD COLUMN IF NOT EXISTS capacity_amount NUMERIC(20,8) NOT NULL DEFAULT 0');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_team_cash_adjustments_team_created ON team_cash_adjustments(team_account_id,created_at DESC)');
  await pool.query(`WITH assigned AS (
    SELECT t.id,COALESCE(t.team_account_id,w.team_id) AS team_id
    FROM transactions t LEFT JOIN wallet_addresses w ON w.id=t.wallet_id
  )
  UPDATE transactions t SET team_commission_percent=(
    SELECT (a.meta->>'commissionPercent')::numeric FROM audit_logs a
    WHERE a.action IN ('team_account_updated','team_account_created') AND a.meta->>'teamAccountId'=assigned.team_id
      AND a.created_at<=COALESCE(t.decision_at,(SELECT MIN(d.created_at) FROM audit_logs d WHERE d.action='transaction_decision' AND d.meta->>'transactionId'=t.id AND d.meta->>'decision'='approved'),t.created_at)
      AND (a.meta->>'commissionPercent') ~ '^[0-9]+([.][0-9]+)?$'
    ORDER BY a.created_at DESC LIMIT 1
  )
  FROM assigned JOIN team_accounts team ON team.id=assigned.team_id
  WHERE t.id=assigned.id AND t.type='deposit' AND t.status='approved' AND t.is_synthetic=FALSE
    AND EXISTS (SELECT 1 FROM audit_logs a WHERE a.action IN ('team_account_updated','team_account_created') AND a.meta->>'teamAccountId'=assigned.team_id
      AND a.created_at<=COALESCE(t.decision_at,(SELECT MIN(d.created_at) FROM audit_logs d WHERE d.action='transaction_decision' AND d.meta->>'transactionId'=t.id AND d.meta->>'decision'='approved'),t.created_at)
      AND (a.meta->>'commissionPercent') ~ '^[0-9]+([.][0-9]+)?$')`);
  await pool.query(`UPDATE partner_payment_sessions p SET team_commission_percent=(
    SELECT (a.meta->>'commissionPercent')::numeric FROM audit_logs a
    WHERE a.action IN ('team_account_updated','team_account_created') AND a.meta->>'teamAccountId'=p.team_account_id
      AND a.created_at<=COALESCE(p.decided_at,(SELECT MIN(d.created_at) FROM audit_logs d WHERE d.action='partner_payment_approved' AND d.meta->>'sessionId'=p.id),p.created_at)
      AND (a.meta->>'commissionPercent') ~ '^[0-9]+([.][0-9]+)?$'
    ORDER BY a.created_at DESC LIMIT 1
  )
  FROM team_accounts team
  WHERE p.team_account_id=team.id AND p.status='approved'
    AND EXISTS (SELECT 1 FROM audit_logs a WHERE a.action IN ('team_account_updated','team_account_created') AND a.meta->>'teamAccountId'=p.team_account_id
      AND a.created_at<=COALESCE(p.decided_at,(SELECT MIN(d.created_at) FROM audit_logs d WHERE d.action='partner_payment_approved' AND d.meta->>'sessionId'=p.id),p.created_at)
      AND (a.meta->>'commissionPercent') ~ '^[0-9]+([.][0-9]+)?$')`);
  await pool.query(`CREATE TABLE IF NOT EXISTS staff_sessions (
    token_hash TEXT PRIMARY KEY, portal TEXT NOT NULL CHECK (portal IN ('admin','owner')),
    subject_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL,
    permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
    expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_staff_sessions_expiry ON staff_sessions(expires_at)');
  await pool.query(`CREATE TABLE IF NOT EXISTS auth_login_throttles (throttle_key TEXT PRIMARY KEY, window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), failures INTEGER NOT NULL DEFAULT 0, blocked_until TIMESTAMPTZ)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS member_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_member_sessions_user ON member_sessions(user_id)');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_member_sessions_expires ON member_sessions(expires_at)');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email))');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_transactions_user_created ON transactions (user_id, created_at DESC)').catch(e=>console.error('index_failed',e.message));
  await pool.query("CREATE INDEX IF NOT EXISTS idx_transactions_pending_expiry ON transactions (expires_at) WHERE status='pending'").catch(e=>console.error('index_failed',e.message));
  await pool.query(`CREATE TABLE IF NOT EXISTS staff_totp_replay (scope_key TEXT PRIMARY KEY, counter BIGINT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await bootstrapTeamAccounts();
}
const USER_SELECT_SQL='SELECT id, first_name AS "firstName", last_name AS "lastName", email, username, phone, password_hash AS "passwordHash", role, balance, balance_currency AS "balanceCurrency", referral_earnings AS "referralEarnings", referral_code AS "referralCode", referred_by AS "referredBy", two_factor_enabled AS "twoFactorEnabled", phone_verified AS "phoneVerified", email_verified AS "emailVerified", totp_secret AS "totpSecret", kyc_status AS "kycStatus", kyc_name AS "kycName", kyc_submitted_at AS "kycSubmittedAt", created_at AS "createdAt", security_status AS "securityStatus", withdrawal_frozen AS "withdrawalFrozen", deposit_frozen AS "depositFrozen", security_reason AS "securityReason", security_updated_at AS "securityUpdatedAt", is_test_account AS "isTestAccount", is_synthetic AS "isSynthetic", test_run_id AS "testRunId" FROM users';
async function getUsers(){
  if(!pool) return readDb().users.map(user=>({...user,balanceCurrency:user.balanceCurrency==='TRY'?'TRY':'USDT'}));
  const r=await pool.query(USER_SELECT_SQL);
  return r.rows;
}
const TX_SELECT_SQL='SELECT id, user_id AS "userId", type, amount, requested_amount AS "requestedAmount", received_amount AS "receivedAmount", team_commission_percent AS "teamCommissionPercent", secondary_approval AS "secondaryApproval", currency, network, status, created_at AS "createdAt", tx_hash AS "txHash", address, company_name AS "companyName", rejection_reason AS "rejectionReason", wallet_id AS "walletId", team_account_id AS "teamAccountId", claimed_by_team_id AS "claimedByTeamId", claimed_at AS "claimedAt", support_routing_id AS "supportRoutingId", request_key AS "requestKey", locked_by AS "lockedBy", locked_at AS "lockedAt", decision_by AS "decisionBy", decision_at AS "decisionAt", expires_at AS "expiresAt", transfer_amount_try AS "transferAmountTry", payment_amount_usdt AS "paymentAmountUsdt", exchange_rate AS "exchangeRate", payout_wallet_id AS "payoutWalletId", payout_receipt_mime AS "payoutReceiptMime", payout_receipt_name AS "payoutReceiptName", is_synthetic AS "isSynthetic", test_run_id AS "testRunId" FROM transactions';
async function getTransactionsByUser(userId,client=null){
  if(!pool)return readDb().transactions.filter(x=>x.userId===userId);
  const r=await (client||pool).query(TX_SELECT_SQL+' WHERE user_id=$1 ORDER BY created_at DESC',[userId]);
  return r.rows;
}
async function getTransactions(client=null){
  if(!pool) return readDb().transactions;
  const r=await (client||pool).query(TX_SELECT_SQL+' ORDER BY created_at DESC');
  return r.rows;
}
async function getLedger(userId){
  if(!pool){const rows=readDb().ledger||[]; return rows.filter(x=>!userId||x.userId===userId).sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt));}
  const q=userId ? await pool.query('SELECT id, user_id AS "userId", transaction_id AS "transactionId", direction, amount, currency, balance_before AS "balanceBefore", balance_after AS "balanceAfter", reason, metadata, created_at AS "createdAt", is_synthetic AS "isSynthetic", test_run_id AS "testRunId" FROM ledger_entries WHERE user_id=$1 ORDER BY created_at DESC',[userId]) : await pool.query('SELECT id, user_id AS "userId", transaction_id AS "transactionId", direction, amount, currency, balance_before AS "balanceBefore", balance_after AS "balanceAfter", reason, metadata, created_at AS "createdAt", is_synthetic AS "isSynthetic", test_run_id AS "testRunId" FROM ledger_entries ORDER BY created_at DESC');
  return q.rows;
}
async function addLedgerEntry({userId,transactionId=null,direction,amount,currency='USDT',reason,metadata={},isSynthetic=false,testRunId=null,createdAt=new Date().toISOString()} , client=null, dbState=null){
  const amt=Number(amount); if(!Number.isFinite(amt)||amt<=0) throw new Error('invalid_ledger_amount');
  let before,userCurrency;
  if(pool){const q=client||pool;const result=await q.query(`SELECT balance,balance_currency AS currency FROM users WHERE id=$1${client?' FOR UPDATE':''}`,[userId]);if(!result.rows[0])throw new Error('user_not_found');before=Number(result.rows[0].balance||0);userCurrency=result.rows[0].currency||'USDT';}
  else{const user=(dbState?.users||await getUsers()).find(x=>String(x.id)===String(userId));if(!user)throw new Error('user_not_found');before=Number(user.balance||0);userCurrency=user.balanceCurrency||'USDT';}
  if(userCurrency!==currency)throw new Error('user_currency_mismatch');
  const after=Number((direction==='credit'?before+amt:before-amt).toFixed(8));
  if(after<0) throw new Error('negative_balance');
  const entry={id:`LED-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,userId,transactionId,direction,amount:amt,currency,balanceBefore:before,balanceAfter:after,reason,metadata,createdAt,isSynthetic:!!isSynthetic,testRunId:testRunId||null};
  if(pool){ const q=client||pool; await q.query('INSERT INTO ledger_entries (id,user_id,transaction_id,direction,amount,currency,balance_before,balance_after,reason,metadata,created_at,is_synthetic,test_run_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',[entry.id,userId,transactionId,direction,amt,currency,before,after,reason,JSON.stringify(metadata),entry.createdAt,!!isSynthetic,testRunId||null]); await q.query('UPDATE users SET balance=$1 WHERE id=$2',[after,userId]); }
  else { const db=dbState||readDb(); const u=db.users.find(x=>String(x.id)===String(userId)); if(!u) throw new Error('user_not_found'); u.balance=after; db.ledger=db.ledger||[]; db.ledger.unshift(entry); if(!dbState)writeDb(db); }
  return entry;
}
async function insertUser(user, client=null){
  let existingUsers=null;
  if(!user.id||!String(user.referralCode||'').trim())existingUsers=await getUsers();
  if(!user.id)user.id=makeUserId(existingUsers);
  if(!user.passwordHash||!String(user.passwordHash).startsWith('scrypt$'))throw new Error('password_hash_required');
  if(!user.referralCode||!String(user.referralCode).trim()){
    const used=new Set(existingUsers.map(item=>String(item.referralCode||'').trim().toUpperCase()).filter(Boolean));
    let referralCode='';
    do{referralCode=`SAFE-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;}while(used.has(referralCode));
    user.referralCode=referralCode;
  }
  user.username=String(user.username||'').trim()||null;
  user.phone=String(user.phone||'').trim()||null;
  user.role=user.role||'user';
  user.balance=user.balance??0;
  user.balanceCurrency=user.balanceCurrency==='TRY'?'TRY':'USDT';
  user.referralEarnings=user.referralEarnings??0;
  user.twoFactorEnabled=!!user.twoFactorEnabled;
  user.phoneVerified=!!user.phoneVerified;
  user.emailVerified=!!user.emailVerified;
  user.createdAt=user.createdAt||new Date().toISOString();
  if(!pool){const db=readDb();db.users.push(user);writeDb(db);return;}
  await (client||pool).query('INSERT INTO users (id,first_name,last_name,email,username,phone,password_hash,role,balance,balance_currency,referral_earnings,referral_code,referred_by,two_factor_enabled,phone_verified,email_verified,created_at,is_test_account,is_synthetic,test_run_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)',[user.id,user.firstName,user.lastName,user.email,user.username,user.phone,user.passwordHash,user.role,user.balance,user.balanceCurrency,user.referralEarnings,user.referralCode,user.referredBy||null,user.twoFactorEnabled,user.phoneVerified,user.emailVerified,user.createdAt,!!user.isTestAccount,!!user.isSynthetic,user.testRunId||null]);
}
async function findUserByEmail(email){if(pool){const r=await pool.query(USER_SELECT_SQL+' WHERE LOWER(email)=LOWER($1) LIMIT 1',[String(email||'')]);return r.rows[0];}const users=await getUsers();return users.find(u=>u.email.toLowerCase()===email.toLowerCase());}
async function findUserByPhone(phone){const users=await getUsers();return users.find(u=>normalizePhone(u.phone)===phone);} 
async function findUserById(id){if(pool){const r=await pool.query(USER_SELECT_SQL+' WHERE id=$1 LIMIT 1',[String(id||'')]);return r.rows[0];}const users=await getUsers();return users.find(u=>u.id===id);} 
async function adoptUserCurrencyForFirstTransaction(userId,currency,{client=null,dbState=null}={}){
  if(!['USDT','TRY'].includes(currency))return false;
  if(pool){
    const q=client||pool,result=await q.query(`SELECT balance,balance_currency AS currency FROM users WHERE id=$1${client?' FOR UPDATE':''}`,[userId]),user=result.rows[0];
    if(!user)return false;if((user.currency||'USDT')===currency)return true;if(Number(user.balance||0)!==0)return false;
    const tx=await q.query('SELECT 1 FROM transactions WHERE user_id=$1 LIMIT 1',[userId]);if(tx.rows.length)return false;
    const ledger=await q.query('SELECT 1 FROM ledger_entries WHERE user_id=$1 LIMIT 1',[userId]);if(ledger.rows.length)return false;
    await q.query('UPDATE users SET balance_currency=$1 WHERE id=$2',[currency,userId]);return true;
  }
  const db=dbState||readDb(),user=(db.users||[]).find(row=>String(row.id)===String(userId));
  if(!user)return false;if((user.balanceCurrency||'USDT')===currency)return true;if(Number(user.balance||0)!==0)return false;
  if((db.transactions||[]).some(tx=>String(tx.userId)===String(userId))||(db.ledger||[]).some(entry=>String(entry.userId)===String(userId)))return false;
  user.balanceCurrency=currency;if(!dbState)writeDb(db);return true;
}
// ===================== V254 SECURITY HARDENING =====================
const zlib=require('zlib');
const TRUST_PROXY_HEADERS=process.env.TRUST_PROXY_HEADERS!=='false';
const TRUSTED_PROXY_HOPS=Math.max(1,Number(process.env.TRUSTED_PROXY_HOPS||1));
function cleanIp(v){const x=String(v||'').trim();return /^[0-9a-fA-F:.]{2,64}$/.test(x)?x:'';}
// Client IP. Render appends the visitor IP to X-Forwarded-For but never strips values the client sent, so the
// first entry is attacker-controlled. CF-Connecting-IP / True-Client-IP are written by the edge; the XFF fallback
// takes the entry added by the last trusted proxy (counted from the right).
function clientIp(req){
  const sock=cleanIp(String(req.socket?.remoteAddress||'').replace(/^::ffff:/,''))||'unknown';
  if(!TRUST_PROXY_HEADERS)return sock;
  const edge=cleanIp(req.headers['cf-connecting-ip'])||cleanIp(req.headers['true-client-ip']);
  if(edge)return edge;
  const xff=String(req.headers['x-forwarded-for']||'').split(',').map(cleanIp).filter(Boolean);
  if(xff.length)return xff[Math.max(0,xff.length-TRUSTED_PROXY_HOPS)];
  return sock;
}
const CSP_VALUE="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'";
function applySecurityHeaders(res){
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','SAMEORIGIN');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy','camera=(self), microphone=(), geolocation=(), payment=()');
  res.setHeader(process.env.CSP_REPORT_ONLY==='true'?'Content-Security-Policy-Report-Only':'Content-Security-Policy',CSP_VALUE);
  if(process.env.NODE_ENV==='production')res.setHeader('Strict-Transport-Security','max-age=31536000');
}
const rateBuckets=new Map();
function rateLimited(req,res,name,limit,windowMs,extraKey=''){
  const now=Date.now(),key=name+':'+clientIp(req)+(extraKey?':'+extraKey:'');
  let b=rateBuckets.get(key);
  if(!b||b.reset<=now){b={count:0,reset:now+windowMs};rateBuckets.set(key,b);}
  b.count++;
  if(b.count<=limit)return false;
  json(res,429,{error:'rate_limited',message:'Çok fazla istek gönderdiniz. Lütfen biraz bekleyip tekrar deneyin.'},{'Retry-After':String(Math.max(1,Math.ceil((b.reset-now)/1000)))});
  return true;
}
setInterval(()=>{const now=Date.now();for(const [k,b] of rateBuckets)if(b.reset<=now)rateBuckets.delete(k);},60000).unref();
const scryptAsync=require('util').promisify(crypto.scrypt);
async function hashPasswordAsync(password,salt=crypto.randomBytes(16).toString('hex')){const hash=(await scryptAsync(String(password),salt,64)).toString('hex');return `scrypt$${salt}$${hash}`;}
async function verifyPasswordAsync(password,stored){
  if(!stored||!String(stored).startsWith('scrypt$'))return false;
  const [,salt,hex]=String(stored).split('$');
  const actual=await scryptAsync(String(password),salt,64),expected=Buffer.from(hex||'','hex');
  return expected.length===actual.length&&crypto.timingSafeEqual(actual,expected);
}
const DUMMY_PASSWORD_HASH=hashPassword('dummy-'+crypto.randomBytes(12).toString('hex'));
// ---- member sessions are stored (hashed) in PostgreSQL so deploys/restarts do not log everybody out
const sessionHash=t=>crypto.createHash('sha256').update(String(t)).digest('hex');
async function createMemberSession(userId){
  const t=token(),expires=Date.now()+TTL;
  if(pool)await pool.query('INSERT INTO member_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)',[sessionHash(t),userId,new Date(expires)]);
  else sessions.set(t,{userId,expires});
  return t;
}
async function destroyMemberSession(t){
  if(!t)return;
  if(pool)await pool.query('DELETE FROM member_sessions WHERE token_hash=$1',[sessionHash(t)]);
  sessions.delete(t);
}
async function destroyUserSessions(userId,exceptToken=null){
  if(pool){
    if(exceptToken)await pool.query('DELETE FROM member_sessions WHERE user_id=$1 AND token_hash<>$2',[userId,sessionHash(exceptToken)]);
    else await pool.query('DELETE FROM member_sessions WHERE user_id=$1',[userId]);
  }
  for(const [t,item] of sessions.entries())if(item.userId===userId&&t!==exceptToken)sessions.delete(t);
}
async function auth(req){
  const h=req.headers.authorization||'',t=h.startsWith('Bearer ')?h.slice(7):'';
  if(!t)return null;
  if(pool){const r=await pool.query('SELECT user_id FROM member_sessions WHERE token_hash=$1 AND expires_at>NOW()',[sessionHash(t)]);return r.rows[0]?.user_id||null;}
  const item=sessions.get(t);if(!item||item.expires<Date.now()){sessions.delete(t);return null;}
  return item.userId;
}
if(pool)setInterval(()=>{pool.query('DELETE FROM member_sessions WHERE expires_at<NOW()').catch(()=>{});},10*60*1000).unref();
// ---- indexed user lookups (the old code loaded the whole users table on every login/register)
async function findUserForLogin(loginName,normalizedPhone){
  if(!pool){const users=await getUsers();return users.find(x=>String(x.email||'').toLowerCase()===loginName||normalizePhone(x.phone)===normalizedPhone||String(x.username||'').toLowerCase()===loginName);}
  const phones=[...new Set([normalizedPhone,String(normalizedPhone).replace(/^\+90/,'0'),String(normalizedPhone).replace(/^\+/,''),String(normalizedPhone).replace(/^\+90/,'')].filter(x=>x&&x.length>=7))];
  const r=await pool.query(USER_SELECT_SQL+' WHERE LOWER(email)=$1 OR LOWER(username)=$1 OR phone=ANY($2::text[]) LIMIT 1',[loginName,phones]);
  return r.rows[0];
}
async function findRegistrationConflict(email,phone,username){
  if(!pool){const users=await getUsers();if(users.some(u=>u.email.toLowerCase()===email))return 'email';if(users.some(u=>normalizePhone(u.phone)===phone))return 'phone';if(users.some(u=>String(u.username||'').toLowerCase()===username))return 'username';return null;}
  const r=await pool.query('SELECT (LOWER(email)=$1) AS e,(phone=$2) AS p,(LOWER(COALESCE(username,\'\'))=$3) AS u FROM users WHERE LOWER(email)=$1 OR phone=$2 OR LOWER(username)=$3',[email,phone,username]);
  if(r.rows.some(x=>x.e))return 'email';if(r.rows.some(x=>x.p))return 'phone';if(r.rows.some(x=>x.u))return 'username';return null;
}
async function usernameTaken(username){
  if(!pool){const users=await getUsers();return users.some(u=>String(u.username||'').toLowerCase()===username);}
  const r=await pool.query('SELECT 1 FROM users WHERE LOWER(username)=$1 LIMIT 1',[username]);return r.rowCount>0;
}
async function makeUniqueUserId(){
  if(!pool)return makeUserId(await getUsers());
  for(let i=0;i<20;i++){const id=String(crypto.randomInt(10000000,100000000));const r=await pool.query('SELECT 1 FROM users WHERE id=$1',[id]);if(!r.rowCount)return id;}
  throw new Error('user_id_generation_failed');
}
// ===================== /V254 =====================
function json(res,status,payload,extraHeaders={}){
  const body=JSON.stringify(payload);
  const origin=String(res.req?.headers?.origin||'');
  const allowed=process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',').map(x=>x.trim()).filter(Boolean) : [];
  const corsOrigin=allowed.includes(origin) ? origin : (origin && origin === `http://${res.req?.headers?.host}` ? origin : '');
  const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Access-Control-Allow-Headers':'Content-Type, Authorization','Access-Control-Allow-Methods':'GET,POST,OPTIONS',...extraHeaders};
  if(corsOrigin){headers['Access-Control-Allow-Origin']=corsOrigin;headers['Access-Control-Allow-Credentials']='true';}
  res.writeHead(status,headers);
  res.end(body);
}
function body(req,maxBytes=2e6){ return new Promise((resolve,reject)=>{let s='',tooLarge=false;req.on('data',c=>{if(tooLarge)return;s+=c;if(s.length>maxBytes){tooLarge=true;s='';}});req.on('end',()=>{if(tooLarge){const e=new Error('payload_too_large');e.statusCode=413;reject(e);return;}try{resolve(s?JSON.parse(s):{})}catch(e){reject(e)}});req.on('error',reject)}); }
function token(){return crypto.randomBytes(32).toString('hex');}
function hashPassword(password, salt=crypto.randomBytes(16).toString('hex')){
  const hash=crypto.scryptSync(password,salt,64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function constantTimeStringEqual(left,right){const a=Buffer.from(String(left??''),'utf8'),b=Buffer.from(String(right??''),'utf8');return a.length===b.length&&crypto.timingSafeEqual(a,b);}
function verifyPassword(password, stored){
  if(!stored || !stored.startsWith('scrypt$')) return false;
  const [,salt,hex]=stored.split('$');
  const actual=crypto.scryptSync(password,salt,64);
  const expected=Buffer.from(hex,'hex');
  return expected.length===actual.length && crypto.timingSafeEqual(actual,expected);
}
function safeUser(u){const {passwordHash,totpSecret,isTestAccount,isSynthetic,testRunId,...safe}=u; return safe;}
function safeTeamMember(u){return {id:u.id,firstName:u.firstName||'',lastName:u.lastName||'',username:u.username||'',kycStatus:u.kycStatus||'not_started',kycSubmittedAt:u.kycSubmittedAt||null,createdAt:u.createdAt||null};}
function safeTransaction(tx){const {isSynthetic,testRunId,supportRoutingId,...safe}=tx;return safe;}
function maskBankIban(value){const raw=String(value||'').replace(/\s+/g,'').toUpperCase();if(!/^TR[0-9A-Z]{8,32}$/.test(raw))return 'IBAN maskelenemedi';return `${raw.slice(0,4)} ** ** ** ** ${raw.slice(-2)}`;}
function safeLedgerEntry(entry){const {isSynthetic,testRunId,...safe}=entry;return safe;}
function chainVerificationMessage(reason,network){
  const networkName=String(network||'').toUpperCase();
  const messages={
    missing_tx_hash:'Transferin blokzincirdeki işlem kimliği girilmemiş.',
    invalid_tx_hash:networkName==='TRC20'
      ?'TRC20 işlem kimliği 64 hexadecimal karakter olmalı. Cüzdan adresini değil, transferin TX ID bilgisini girin.'
      :'ERC20 işlem kimliği 0x ile başlayan 64 hexadecimal karakter olmalı. Cüzdan adresini değil, transferin TX ID bilgisini girin.',
    transaction_not_solidified:'TRON transferi henüz kesinleşmedi. Biraz sonra yeniden kontrol edin.',
    execution_status_unavailable:'Ağ transferinin sonucu henüz doğrulanamadı. Biraz sonra yeniden deneyin.',
    transaction_not_mined:'Ethereum transferi henüz bloğa alınmadı.',
    transaction_not_finalized:'Ethereum transferi henüz kesinleşmedi. Biraz sonra yeniden kontrol edin.',
    transaction_failed:'Blokzincir transferi başarısız olmuş.',
    usdt_transfer_not_found:'İşlem içinde doğrulanabilir USDT transferi bulunamadı.',
    recipient_mismatch:'USDT transferi bu talepteki alıcı adrese gönderilmemiş.',
    amount_mismatch:'Blokzincirdeki USDT tutarı talep tutarıyla uyuşmuyor.',
    wrong_chain:'Transfer Ethereum ana ağında gerçekleşmemiş.',
    ethereum_rpc_not_configured:'Ethereum doğrulaması şu anda yapılandırılmamış. Sistem yöneticisinin RPC ayarını kontrol etmesi gerekiyor.',
    provider_timeout:'Blokzincir sağlayıcısından zamanında yanıt alınamadı. Biraz sonra yeniden deneyin.',
    provider_unavailable:'Blokzincir sağlayıcısına şu anda ulaşılamıyor. Biraz sonra yeniden deneyin.',
    provider_response_error:'Blokzincir sağlayıcısından doğrulanabilir yanıt alınamadı.',
    provider_http_429:'Blokzincir sağlayıcısının istek sınırına ulaşıldı. Biraz sonra yeniden deneyin.',
    invalid_tron_address:'Kayıtlı TRON alıcı adresi doğrulanamadı.',
    invalid_usdt_amount:'Tutar, USDT transfer hassasiyetiyle uyuşmuyor.'
  };
  const detail=messages[reason]||'Blokzincir transferi doğrulanamadı. Girilen işlem kimliğini, ağı, alıcı adresi ve tutarı kontrol edin.';
  return `${detail} Transfer kesinleşmeden işlem onaylanamaz.`;
}
function base32Encode(buf){const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,val=0,out='';for(const b of buf){val=(val<<8)|b;bits+=8;while(bits>=5){out+=alphabet[(val>>(bits-5))&31];bits-=5;}}if(bits>0)out+=alphabet[(val<<(5-bits))&31];return out;}
function base32Decode(str){const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,val=0,out=[];for(const ch of String(str).replace(/=+$/,'').toUpperCase()){const n=alphabet.indexOf(ch);if(n<0)continue;val=(val<<5)|n;bits+=5;if(bits>=8){out.push((val>>(bits-8))&255);bits-=8;}}return Buffer.from(out);}
function totp(secret,counter){const key=base32Decode(secret);const buf=Buffer.alloc(8);buf.writeBigUInt64BE(BigInt(counter));const h=crypto.createHmac('sha1',key).update(buf).digest();const off=h[h.length-1]&15;const code=((h[off]&127)<<24|(h[off+1]&255)<<16|(h[off+2]&255)<<8|(h[off+3]&255))%1000000;return String(code).padStart(6,'0');}
function matchingTotpCounter(secret,code){if(!secret||!/^\d{6}$/.test(String(code||'')))return null;const c=Math.floor(Date.now()/30000);for(const d of [-1,0,1])if(totp(secret,c+d)===String(code))return c+d;return null;}
function verifyTotp(secret,code){return matchingTotpCounter(secret,code)!==null;}
async function consumeLoginTotp(secret,scope,code){const counter=matchingTotpCounter(secret,code);if(counter===null)return false;const scopeKey=crypto.createHash('sha256').update(`${scope}:${secret}`).digest('hex');if(pool){const result=await pool.query(`INSERT INTO staff_totp_replay(scope_key,counter) VALUES($1,$2) ON CONFLICT(scope_key) DO UPDATE SET counter=EXCLUDED.counter,updated_at=NOW() WHERE staff_totp_replay.counter<EXCLUDED.counter RETURNING counter`,[scopeKey,counter]);return result.rowCount===1;}const previous=Number(totpReplayMemory.get(scopeKey)??-1);if(counter<=previous)return false;totpReplayMemory.set(scopeKey,counter);return true;}
function loginThrottleKeys(req,scope,identifier){
  const ip=clientIp(req),account=String(identifier||'').trim().toLowerCase(),h=v=>crypto.createHash('sha256').update(v).digest('hex'),staff=scope==='owner'||scope==='team';
  // Staff keys are per account+IP so an outsider cannot lock the owner out; member accounts keep the account-wide lock.
  const keys=[h(staff?`${scope}:account-ip:${account}:${ip}`:`${scope}:account:${account}`),h(`${scope}:ip:${ip}`)];
  keys.limits=[LOGIN_FAILURE_LIMIT,20];
  return keys;
}
async function blockedLoginRetryAfter(keys){if(pool){const result=await pool.query('SELECT EXTRACT(EPOCH FROM (blocked_until-NOW())) AS seconds FROM auth_login_throttles WHERE throttle_key=ANY($1::text[]) AND blocked_until>NOW() ORDER BY blocked_until DESC LIMIT 1',[keys]);return Math.max(0,Math.ceil(Number(result.rows[0]?.seconds||0)));}const now=Date.now();let retry=0;for(const key of keys){const item=loginThrottleMemory.get(key);if(item?.blockedUntil>now)retry=Math.max(retry,Math.ceil((item.blockedUntil-now)/1000));else if(item&&now-item.windowStartedAt>LOGIN_FAILURE_WINDOW_MS)loginThrottleMemory.delete(key);}return retry;}
async function recordLoginFailure(keys){const now=Date.now();if(pool){for(const [ki,key] of keys.entries())await pool.query(`INSERT INTO auth_login_throttles(throttle_key,window_started_at,failures,blocked_until) VALUES($1,NOW(),1,NULL) ON CONFLICT(throttle_key) DO UPDATE SET window_started_at=CASE WHEN auth_login_throttles.window_started_at<=NOW()-INTERVAL '15 minutes' THEN NOW() ELSE auth_login_throttles.window_started_at END,failures=CASE WHEN auth_login_throttles.window_started_at<=NOW()-INTERVAL '15 minutes' THEN 1 ELSE auth_login_throttles.failures+1 END,blocked_until=CASE WHEN (CASE WHEN auth_login_throttles.window_started_at<=NOW()-INTERVAL '15 minutes' THEN 1 ELSE auth_login_throttles.failures+1 END)>=$2 THEN NOW()+INTERVAL '15 minutes' ELSE auth_login_throttles.blocked_until END`,[key,(keys.limits&&keys.limits[ki])||LOGIN_FAILURE_LIMIT]);return;}for(const [ki,key] of keys.entries()){let item=loginThrottleMemory.get(key);if(!item||now-item.windowStartedAt>LOGIN_FAILURE_WINDOW_MS)item={windowStartedAt:now,failures:0,blockedUntil:0};item.failures++;if(item.failures>=((keys.limits&&keys.limits[ki])||LOGIN_FAILURE_LIMIT))item.blockedUntil=now+LOGIN_BLOCK_MS;loginThrottleMemory.set(key,item);}if(loginThrottleMemory.size>10000)for(const [key,item] of loginThrottleMemory)if(now-item.windowStartedAt>LOGIN_FAILURE_WINDOW_MS&&item.blockedUntil<=now)loginThrottleMemory.delete(key);}
async function clearAccountLoginFailures(keys){if(pool){await pool.query('DELETE FROM auth_login_throttles WHERE throttle_key=$1',[keys[0]]);return;}loginThrottleMemory.delete(keys[0]);}
async function rejectThrottledLogin(req,res,scope,identifier){const keys=loginThrottleKeys(req,scope,identifier),retry=await blockedLoginRetryAfter(keys);if(!retry)return null;json(res,429,{error:'too_many_login_attempts',message:'Çok fazla başarısız giriş denemesi. Bir süre bekleyip yeniden deneyin.'},{'Retry-After':String(retry)});return true;}
function parseCookies(req){const raw=String(req.headers.cookie||'');const out={};for(const part of raw.split(';')){const i=part.indexOf('=');if(i>0)out[part.slice(0,i).trim()]=decodeURIComponent(part.slice(i+1).trim());}return out;}
function readSession(req,cookieName,store){
  const t=parseCookies(req)[cookieName]||'';
  const s=store.get(t);
  if(!s || s.expires<Date.now()){if(t)store.delete(t);return null;}
  return s;
}
function staffTokenHash(value){return crypto.createHash('sha256').update(String(value)).digest('hex');}
async function saveStaffSession(value,portal,session){
  if(pool){
    await pool.query('INSERT INTO staff_sessions (token_hash,portal,subject_id,email,role,permissions,expires_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)',[staffTokenHash(value),portal,portal==='owner'?session.ownerId:session.adminId,session.email,session.role,JSON.stringify(session.permissions||{}),new Date(session.expires).toISOString()]);
    return;
  }
  (portal==='owner'?ownerSessions:adminSessions).set(value,session);
}
async function deleteStaffSession(value,portal){
  if(!value)return;
  if(pool){await pool.query('DELETE FROM staff_sessions WHERE token_hash=$1 AND portal=$2',[staffTokenHash(value),portal]);return;}
  (portal==='owner'?ownerSessions:adminSessions).delete(value);
}
async function readStaffSession(req,cookieName,portal){
  const value=parseCookies(req)[cookieName]||'';
  if(!value)return null;
  if(!pool){
    const store=portal==='owner'?ownerSessions:adminSessions,session=readSession(req,cookieName,store);
    if(session)session.expires=Date.now()+STAFF_TTL;
    return session;
  }
  const result=await pool.query(`UPDATE staff_sessions SET expires_at=NOW()+($3::integer * INTERVAL '1 second') WHERE token_hash=$1 AND portal=$2 AND expires_at>NOW() RETURNING subject_id AS "subjectId",email,role,permissions,expires_at AS "expiresAt"`,[staffTokenHash(value),portal,STAFF_SESSION_TTL_SECONDS]);
  const row=result.rows[0];if(!row){await pool.query('DELETE FROM staff_sessions WHERE token_hash=$1 AND portal=$2',[staffTokenHash(value),portal]);return null;}
  const expires=new Date(row.expiresAt).getTime();
  return portal==='owner'?{ownerId:row.subjectId,email:row.email,role:row.role,expires}:{adminId:row.subjectId,email:row.email,role:row.role,permissions:permissionsForTeamRole(row.role,row.permissions),expires};
}
function adminSessionCookieName(req){
  const path=new URL(req.url,'http://localhost').pathname,referer=String(req.headers?.referer||'');
  let refererPath='';try{refererPath=new URL(referer,'http://localhost').pathname;}catch(_){}
  const supportPage=path==='/support/login.html'||path==='/admin/support.html'||(path.startsWith('/admin/support-')&&path.endsWith('.html'));
  const supportPath=supportPage||path==='/api/admin/support-login'||path==='/api/admin/support-history'||path.startsWith('/api/admin/support/');
  const supportPageReferer=['/api/admin/me','/api/admin/logout','/api/admin/verify-2fa','/api/admin/team/change-password'].includes(path)&&(/^\/admin\/support-/.test(refererPath)||refererPath==='/admin/support.html'||refererPath==='/support/login.html');
  return supportPath||supportPageReferer?SUPPORT_COOKIE:ADMIN_COOKIE;
}
async function adminAuth(req){return readStaffSession(req,adminSessionCookieName(req),'admin');}
async function ownerAuth(req){return readStaffSession(req,OWNER_COOKIE,'owner');}
function clearCookie(name){return name+'=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax'+(process.env.NODE_ENV==='production'?'; Secure':'');}
function sessionCookie(name,value,ttl=TTL){return name+'='+encodeURIComponent(value)+'; Max-Age='+Math.floor(ttl/1000)+'; Path=/; HttpOnly; SameSite=Lax'+(process.env.NODE_ENV==='production'?'; Secure':'');}
function addAudit(action,actor,meta={}){
  const item={id:`AUD-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,action,actor,meta,createdAt:new Date().toISOString()};auditLog.unshift(item);if(auditLog.length>500)auditLog.pop();
  if(pool)pool.query('INSERT INTO audit_logs (id,action,actor,meta,created_at) VALUES ($1,$2,$3,$4,$5)',[item.id,item.action,item.actor,JSON.stringify(item.meta),item.createdAt]).catch(e=>console.error('Audit persistence failed',e));
  else{try{const db=readDb();db.auditLog=db.auditLog||[];db.auditLog.unshift(item);db.auditLog=db.auditLog.slice(0,500);writeDb(db);}catch(e){console.error('Audit persistence failed',e);}}
}
async function getAuditLog(){
  if(!pool)return readDb().auditLog||auditLog;
  const r=await pool.query('SELECT id,action,actor,meta,created_at AS "createdAt" FROM audit_logs ORDER BY created_at DESC LIMIT 500');return r.rows;
}
function requestAuditMeta(req){
  const ua=String(req.headers['user-agent']||'');
  const ip=clientIp(req);
  const device=/iPhone/i.test(ua)?'iPhone':/iPad/i.test(ua)?'iPad':/Android/i.test(ua)?'Android cihaz':/Windows/i.test(ua)?'Windows cihaz':/Mac OS X/i.test(ua)?'Mac':'Bilinmeyen cihaz';
  const browser=/CriOS|Chrome/i.test(ua)?'Chrome':/FxiOS|Firefox/i.test(ua)?'Firefox':/Edg/i.test(ua)?'Edge':/Safari/i.test(ua)?'Safari':'Bilinmiyor';
  return {ip,device,browser,userAgent:ua};
}
function normalizePhone(p){let v=String(p||'').replace(/[\s().-]/g,''); if(v.startsWith('00')) v='+'+v.slice(2); if(/^0?5\d{9}$/.test(v)) v='+90'+v.replace(/^0/,''); else if(/^5\d{9}$/.test(v)) v='+90'+v; return v;}
function validEmail(v){return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);}
function validPhone(v){return /^\+90\d{10}$/.test(normalizePhone(v));}
const STATIC_DIRS=new Set(['assets','admin','owner','support']);
const STATIC_TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.svg':'image/svg+xml','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf'};
const STATIC_COMPRESSIBLE=new Set(['.html','.js','.css','.svg']);
const STATIC_LONG_CACHE=new Set(['.png','.jpg','.jpeg','.gif','.webp','.svg','.ico','.woff','.woff2','.ttf']);
// Only front-end files are public: root *.html pages and files under assets/, admin/, owner/, support/.
// Server code, package files, notes, scripts and data are never served.
function isPublicStaticPath(url){
  if(typeof url!=='string'||!url.startsWith('/')||url.includes('\0')||url.includes('\\'))return false;
  const parts=url.split('/').filter(Boolean);
  if(!parts.length||parts.some(p=>p.startsWith('.')))return false;
  const ext=path.extname(url).toLowerCase();
  if(!STATIC_TYPES[ext])return false;
  if(parts.length===1)return ext==='.html';
  return STATIC_DIRS.has(parts[0]);
}
function sendFile(req,res,servedPath){
  let url;try{url=servedPath??decodeURIComponent(req.url.split('?')[0]);}catch(_){return json(res,400,{error:'bad_path'});}
  if(url==='/')url='/index.html';
  if(url.includes('..')||!isPublicStaticPath(url))return json(res,404,{error:'not_found'});
  const file=path.join(ROOT,url);
  if(!path.resolve(file).startsWith(path.resolve(ROOT)+path.sep))return json(res,404,{error:'not_found'});
  fs.stat(file,(err,st)=>{
    if(err||!st.isFile())return json(res,404,{error:'not_found'});
    const ext=path.extname(file).toLowerCase(),isHtml=ext==='.html';
    const headers={'Content-Type':STATIC_TYPES[ext],'Cache-Control':isHtml?'no-store':(STATIC_LONG_CACHE.has(ext)?'public, max-age=3600':'no-cache'),'Vary':'Accept-Encoding'};
    if(!isHtml){
      headers.ETag='W/"'+st.size.toString(16)+'-'+Math.floor(st.mtimeMs).toString(16)+'"';
      if(req.headers['if-none-match']===headers.ETag){res.writeHead(304,headers);return res.end();}
    }
    const gz=STATIC_COMPRESSIBLE.has(ext)&&st.size>1024&&/\bgzip\b/.test(String(req.headers['accept-encoding']||''));
    if(gz)headers['Content-Encoding']='gzip';
    res.writeHead(200,headers);
    if(req.method==='HEAD')return res.end();
    const stream=fs.createReadStream(file);stream.on('error',()=>res.destroy());
    if(gz)stream.pipe(zlib.createGzip()).pipe(res);else stream.pipe(res);
  });
}
function emptyNotFound(res){res.writeHead(404,{'Cache-Control':'no-store'});res.end();}
function redirect(res,location){res.writeHead(302,{'Location':location,'Cache-Control':'no-store'});res.end();}

async function insertTransaction(tx, client=null){
  if(!pool){const db=readDb();db.transactions.unshift(tx);writeDb(db);return;}
  await (client||pool).query('INSERT INTO transactions (id,user_id,type,amount,requested_amount,received_amount,team_commission_percent,currency,network,status,created_at,tx_hash,address,company_name,wallet_id,team_account_id,claimed_by_team_id,claimed_at,request_key,locked_by,locked_at,decision_by,decision_at,expires_at,transfer_amount_try,payment_amount_usdt,exchange_rate,is_synthetic,test_run_id,payout_wallet_id,payout_receipt_data,payout_receipt_mime,payout_receipt_name,support_routing_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34)',[tx.id,tx.userId,tx.type,tx.amount,tx.requestedAmount??tx.amount,tx.receivedAmount??null,tx.teamCommissionPercent??null,tx.currency,tx.network,tx.status,tx.createdAt,tx.txHash||null,tx.address||null,tx.companyName||null,tx.walletId||null,tx.teamAccountId||null,tx.claimedByTeamId||null,tx.claimedAt||null,tx.requestKey||null,tx.lockedBy||null,tx.lockedAt||null,tx.decisionBy||null,tx.decisionAt||null,tx.expiresAt||null,tx.transferAmountTry??null,tx.paymentAmountUsdt??null,tx.exchangeRate??null,!!tx.isSynthetic,tx.testRunId||null,tx.payoutWalletId||null,tx.payoutReceiptData||null,tx.payoutReceiptMime||null,tx.payoutReceiptName||null,tx.supportRoutingId||null]);
}
async function syncTeamCollateral({teamId,exposure,client=null,dbState=null,at,allowOverLimit=false}){
  let account;
  if(client){const locked=await client.query('SELECT id,currency,collateral_total AS "collateralTotal",collateral_auto_pause AS "collateralAutoPause",collateral_pause_percent AS "collateralPausePercent",active,collateral_paused AS "collateralPaused" FROM team_accounts WHERE id=$1 FOR UPDATE',[teamId]);account=locked.rows[0];}
  else account=(dbState?.teamAccounts||[]).find(item=>item.id===teamId);
  if(!account)throw new Error('team_account_not_found');
  const normalizedCurrency=account.currency==='TRY'?'TRY':'USDT',capacityAdjustment=client?Number((await client.query('SELECT COALESCE(SUM(capacity_amount),0) AS amount FROM team_cash_adjustments WHERE team_account_id=$1 AND currency=$2',[teamId,normalizedCurrency])).rows[0]?.amount||0):(dbState?.teamCashAdjustments||[]).filter(item=>item.teamAccountId===teamId&&item.currency===normalizedCurrency).reduce((sum,item)=>sum+Number(item.capacityAmount||0),0),total=Math.max(0,Number(account.collateralTotal||0)+capacityAdjustment);
  if(!allowOverLimit&&total>0&&exposure>total+1e-8)throw new Error('team_collateral_limit_exceeded');
  const threshold=total*Number(account.collateralPausePercent??80)/100,pauseLimit=account.collateralAutoPause?threshold:total;
  const shouldPause=total>0&&!!account.collateralAutoPause&&exposure>=threshold-1e-8;
  const wasPaused=!!account.collateralPaused;
  const shouldResume=wasPaused&&!shouldPause&&total>0&&exposure<pauseLimit-1e-8;
  if(client){
    await client.query('UPDATE team_accounts SET collateral_paused=$1,updated_at=$2 WHERE id=$3',[shouldPause,at,teamId]);
  }else{
    account.collateralPaused=shouldPause;
    account.updatedAt=at;
  }
  return {autoPausedTeamAccountId:shouldPause?teamId:null,autoResumedTeamAccountId:shouldResume?teamId:null};
}
async function applyTransactionDecision({tx,decision,approvedAmount,actor,decisionAt,payoutTxHash=null,rejectionReason=null,client=null,dbState=null,teamAccountId=null,payoutWalletId=null,payoutReceiptData=null,payoutReceiptMime=null,payoutReceiptName=null,secondaryApprovalUpdate=null,ownerThirdApproval=false}){
  const requestedAmount=Number(tx.requestedAmount??tx.amount);
  const amountChanged=Math.abs(Number(approvedAmount)-requestedAmount)>1e-8;
  let autoPausedTeamAccountId=null,autoResumedTeamAccountId=null,approvedDepositTeamId=null,teamCommissionPercent=null;
  if(decision==='approved'&&tx.type==='deposit'&&(tx.walletId||tx.teamAccountId)){
    let depositTeamId=tx.teamAccountId||null;
    if(!depositTeamId&&client){const wallet=await client.query('SELECT team_id AS "teamId" FROM wallet_addresses WHERE id=$1',[tx.walletId]);depositTeamId=wallet.rows[0]?.teamId||null;}
    else if(!depositTeamId)depositTeamId=(dbState?.walletAddresses||[]).find(wallet=>wallet.id===tx.walletId)?.teamId||null;
    if(depositTeamId){
      approvedDepositTeamId=depositTeamId;
      if(client){const lockedTeam=await client.query('SELECT collateral_total AS "collateralTotal",currency,commission_percent AS "commissionPercent" FROM team_accounts WHERE id=$1 FOR UPDATE',[depositTeamId]);if(lockedTeam.rows[0]){teamCommissionPercent=Number(lockedTeam.rows[0].commissionPercent??3);if(!ownerThirdApproval){const capacity=await getTeamInvestmentCapacity(client,depositTeamId,tx.id,lockedTeam.rows[0].currency);if(Number(approvedAmount)>capacity.available+1e-8)throw new Error('team_investment_capacity_exceeded');}}}
      else{const team=(dbState?.teamAccounts||[]).find(item=>item.id===depositTeamId);if(team){teamCommissionPercent=Number(team.commissionPercent??3);if(!ownerThirdApproval){const metrics=teamCollateralMetrics(depositTeamId,dbState?.transactions||[],dbState?.walletAddresses||[],dbState?.depositIntents||[],dbState?.teamCapacityAdjustments||[],financeDateKey(),teamCommissionPercent),currency=team.currency==='TRY'?'TRY':'USDT',capacityAdjustment=(dbState?.teamCashAdjustments||[]).filter(item=>item.teamAccountId===depositTeamId&&item.currency===currency).reduce((sum,item)=>sum+Number(item.capacityAmount||0),0),available=metrics.investmentCapacityAvailableRaw+capacityAdjustment+Number(tx.amount||0);if(Number(approvedAmount)>available+1e-8)throw new Error('team_investment_capacity_exceeded');}}}
      const currentExposure=client?await getTeamCollateralExposure(client,depositTeamId):teamCollateralMetrics(depositTeamId,dbState?.transactions||[],dbState?.walletAddresses||[],dbState?.depositIntents||[]).collateralExposure;
      const nextExposure=Math.max(0,currentExposure-requestedAmount+Number(approvedAmount));
      const synced=await syncTeamCollateral({teamId:depositTeamId,exposure:nextExposure,client,dbState,at:decisionAt,allowOverLimit:ownerThirdApproval});
      autoPausedTeamAccountId=synced.autoPausedTeamAccountId;autoResumedTeamAccountId=synced.autoResumedTeamAccountId;
    }
  }
  if(decision==='approved'&&tx.type==='withdrawal'&&teamAccountId&&!tx.isSynthetic){
    if(client){const lockedTeam=await client.query('SELECT currency,commission_percent AS "commissionPercent" FROM team_accounts WHERE id=$1 FOR UPDATE',[teamAccountId]);if(!lockedTeam.rows[0])throw new Error('team_account_not_found');const cashBalance=await getTeamCashBalance(client,teamAccountId,lockedTeam.rows[0].currency,lockedTeam.rows[0].commissionPercent);if(Number(approvedAmount)>cashBalance+1e-8)throw new Error('team_cash_payout_exceeded');}
    else{const team=(dbState?.teamAccounts||[]).find(item=>item.id===teamAccountId);if(!team)throw new Error('team_account_not_found');const cashBalance=teamCashBalanceFromState(dbState,teamAccountId,team.currency,team.commissionPercent);if(Number(approvedAmount)>cashBalance+1e-8)throw new Error('team_cash_payout_exceeded');}
    const currentExposure=client?await getTeamCollateralExposure(client,teamAccountId):teamCollateralMetrics(teamAccountId,dbState?.transactions||[],dbState?.walletAddresses||[],dbState?.depositIntents||[]).collateralExposure;
    const nextExposure=Math.max(0,currentExposure-Number(approvedAmount));
    const synced=await syncTeamCollateral({teamId:teamAccountId,exposure:nextExposure,client,dbState,at:decisionAt});
    autoPausedTeamAccountId=synced.autoPausedTeamAccountId;autoResumedTeamAccountId=synced.autoResumedTeamAccountId;
  }
  if(client){
      const result=await client.query("UPDATE transactions SET status=$1,amount=$2,requested_amount=COALESCE(requested_amount,$3),received_amount=$4,decision_by=$5,decision_at=$6,rejection_reason=$7,locked_by=NULL,locked_at=NULL,tx_hash=COALESCE($8,tx_hash),team_account_id=COALESCE($9,team_account_id),claimed_by_team_id=CASE WHEN $1='approved' AND $9 IS NOT NULL THEN $9 ELSE claimed_by_team_id END,payout_wallet_id=$10,payout_receipt_data=$11,payout_receipt_mime=$12,payout_receipt_name=$13,secondary_approval=COALESCE($14::jsonb,secondary_approval),team_commission_percent=CASE WHEN $1='approved' AND $17='deposit' THEN $15 ELSE team_commission_percent END WHERE id=$16 AND status='pending'",[decision,approvedAmount,requestedAmount,approvedAmount,actor,decisionAt,decision==='rejected'?rejectionReason:null,payoutTxHash,tx.type==='withdrawal'?teamAccountId:null,decision==='approved'?payoutWalletId:null,decision==='approved'?payoutReceiptData:null,decision==='approved'?payoutReceiptMime:null,decision==='approved'?payoutReceiptName:null,secondaryApprovalUpdate?JSON.stringify(secondaryApprovalUpdate):null,tx.isSynthetic?null:teamCommissionPercent,tx.id,tx.type]);
    if(!result.rowCount)throw new Error('transaction_not_pending');
  }else if(dbState){
    const row=(dbState.transactions||[]).find(x=>String(x.id)===String(tx.id));
    if(!row||row.status!=='pending')throw new Error('transaction_not_pending');
     row.requestedAmount=Number(row.requestedAmount??row.amount);row.receivedAmount=approvedAmount;row.amount=approvedAmount;row.status=decision;row.decisionBy=actor;row.decisionAt=decisionAt;row.rejectionReason=decision==='rejected'?rejectionReason:null;row.lockedBy=null;row.lockedAt=null;if(payoutTxHash)row.txHash=payoutTxHash;if(tx.type==='withdrawal'&&teamAccountId){row.teamAccountId=teamAccountId;if(decision==='approved')row.claimedByTeamId=teamAccountId;}if(decision==='approved'&&tx.type==='deposit')row.teamCommissionPercent=tx.isSynthetic?null:teamCommissionPercent;row.payoutWalletId=decision==='approved'?payoutWalletId||null:null;row.payoutReceiptData=decision==='approved'?payoutReceiptData||null:null;row.payoutReceiptMime=decision==='approved'?payoutReceiptMime||null:null;row.payoutReceiptName=decision==='approved'?payoutReceiptName||null:null;if(secondaryApprovalUpdate)row.secondaryApproval=secondaryApprovalUpdate;
  }else throw new Error('decision_storage_context_required');

  if(decision==='approved'){
    await addLedgerEntry({
      userId:tx.userId,transactionId:tx.id,direction:tx.type==='deposit'?'credit':'debit',amount:approvedAmount,
      currency:tx.currency||'USDT',reason:tx.type==='deposit'?'deposit_approved':'withdrawal_approved',
      metadata:{network:tx.network,admin:actor,requestedAmount,approvedAmount,amountChanged,payoutTxHash,testRunId:tx.testRunId||null},
      isSynthetic:!!tx.isSynthetic,testRunId:tx.testRunId||null,createdAt:decisionAt
    },client,dbState);
  }
  return {requestedAmount,approvedAmount,amountChanged,payoutTxHash,autoPausedTeamAccountId,autoResumedTeamAccountId};
}
function financeDateKey(value){const date=value?new Date(value):new Date();if(Number.isNaN(date.getTime()))return '';const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Istanbul',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);const part=type=>parts.find(item=>item.type===type)?.value||'';return `${part('year')}-${part('month')}-${part('day')}`;}
function utcDateKey(value){const date=value?new Date(value):new Date();return Number.isNaN(date.getTime())?'':date.toISOString().slice(0,10);}
function validDateKey(value){return /^\d{4}-\d{2}-\d{2}$/.test(String(value||''))&&utcDateKey(`${value}T00:00:00.000Z`)===value;}
function defaultFinanceRange(){const endKey=financeDateKey(),end=new Date(`${endKey}T00:00:00.000Z`),start=new Date(end.getTime()-89*86400000);return {startDate:utcDateKey(start),endDate:endKey};}
async function getSyntheticFinanceRun(runId){
  if(pool){const result=await pool.query('SELECT id,target_user_id AS "targetUserId",team_account_id AS "teamAccountId",created_at AS "createdAt",start_date AS "startDate",end_date AS "endDate",member_count AS "memberCount",transaction_count AS "transactionCount",commission_rate AS "commissionRate" FROM synthetic_finance_runs WHERE id=$1',[runId]);return result.rows[0]||null;}
  return (readDb().syntheticFinanceRuns||[]).find(run=>run.id===runId)||null;
}
function commissionPercentFor(tx,fallbackPercent=0){const snapshot=tx?.teamCommissionPercent;return snapshot!==null&&snapshot!==undefined&&Number.isFinite(Number(snapshot))?Number(snapshot):Number(fallbackPercent||0);}
function calculateSettlement(transactions,{commissionRate=0,commissionByTeam=null,teamForTransaction=()=>null,manualCashAdjustment=0,manualCommissionAdjustment=0}={}){
  let deposit=0,withdrawal=0,commission=0;
  for(const tx of transactions){
    if(tx.isSynthetic||tx.status!=='approved')continue;
    const amount=Number(tx.amount||0);
    if(tx.type==='deposit'){
      deposit+=amount;
      const fallbackPercent=commissionByTeam?Number(commissionByTeam.get(teamForTransaction(tx))||0):Number(commissionRate||0)*100;
      commission+=amount*commissionPercentFor(tx,fallbackPercent)/100;
    }else if(tx.type==='withdrawal')withdrawal+=amount;
  }
  commission+=Number(manualCommissionAdjustment||0);
  const cash=deposit-withdrawal+Number(manualCashAdjustment||0),receivable=cash-commission;
  return {deposit,withdrawal,commission,cash,receivable,manualCashAdjustment:Number(manualCashAdjustment||0),manualCommissionAdjustment:Number(manualCommissionAdjustment||0),commissionPercent:deposit?commission/deposit*100:0};
}
function buildFinanceReconciliation(transactions,{startDate,endDate,runId=null,commissionRate=0,commissionEnabled=!!runId,commissionPercent=Number(commissionRate||0)*100,commissionByTeam=null,teamForTransaction=()=>null,cashAdjustments=[]}){
  const start=new Date(`${startDate}T00:00:00.000Z`).getTime();
  const end=new Date(`${endDate}T00:00:00.000Z`).getTime();
  const dayCount=Math.round((end-start)/86400000)+1;
  const days=Array.from({length:dayCount},(_,index)=>({date:utcDateKey(start+index*86400000),deposit:0,withdrawal:0,commission:0,manualCashAdjustment:0,manualCommissionAdjustment:0,cash:0,receivable:0,count:0,approvedCount:0,pendingCount:0,rejectedCount:0,depositCount:0}));
  const byDate=new Map(days.map(day=>[day.date,day]));
  const inScope=tx=>runId?tx.isSynthetic===true&&tx.testRunId===runId:!tx.isSynthetic;
  for(const tx of transactions){
    if(!inScope(tx))continue;
    const day=byDate.get(financeDateKey(tx.decisionAt||tx.createdAt));if(!day)continue;
    day.count++;
    if(tx.status==='pending')day.pendingCount++;
    if(tx.status==='rejected'||tx.status==='auto-rejected')day.rejectedCount++;
    if(tx.status!=='approved')continue;
    day.approvedCount++;
    const amount=Number(tx.amount||0);
    if(tx.type==='deposit'){day.deposit+=amount;day.depositCount++;const fallbackPercent=commissionByTeam?Number(commissionByTeam.get(teamForTransaction(tx))||0):Number(commissionRate||0)*100;day.commission+=amount*commissionPercentFor(tx,fallbackPercent)/100;}
    else if(tx.type==='withdrawal')day.withdrawal+=amount;
  }
  if(!runId)for(const adjustment of cashAdjustments){const day=byDate.get(financeDateKey(adjustment.createdAt));if(day){day.manualCashAdjustment+=Number(adjustment.amount||0);day.manualCommissionAdjustment+=Number(adjustment.commissionAmount||0);}}
  for(const day of days){day.commission+=day.manualCommissionAdjustment;day.cash=day.deposit-day.withdrawal+day.manualCashAdjustment;day.receivable=day.cash-day.commission;}
  const totals=days.reduce((sum,day)=>({
    deposit:sum.deposit+day.deposit,withdrawal:sum.withdrawal+day.withdrawal,commission:sum.commission+day.commission,
    cash:sum.cash+day.cash,receivable:sum.receivable+day.receivable,manualCashAdjustment:sum.manualCashAdjustment+day.manualCashAdjustment,count:sum.count+day.count,
    approvedCount:sum.approvedCount+day.approvedCount,pendingCount:sum.pendingCount+day.pendingCount,
    rejectedCount:sum.rejectedCount+day.rejectedCount,depositCount:sum.depositCount+day.depositCount,
    manualCommissionAdjustment:sum.manualCommissionAdjustment+day.manualCommissionAdjustment
  }),{deposit:0,withdrawal:0,commission:0,cash:0,receivable:0,manualCashAdjustment:0,manualCommissionAdjustment:0,count:0,approvedCount:0,pendingCount:0,rejectedCount:0,depositCount:0});
  totals.averageDeposit=totals.depositCount?totals.deposit/totals.depositCount:0;
  return {startDate,endDate,testRunId:runId,commissionRate,commissionPercent,commissionEnabled,days,totals};
}
function isProductionUser(user){return !user?.isSynthetic&&!user?.isTestAccount;}
function isProductionTransaction(tx){return !tx?.isSynthetic;}
let publicStatsCache={at:0,value:null,expiresAt:0};
async function getPublicStats(){
  const now=Date.now();
  if(publicStatsCache.value&&now<publicStatsCache.expiresAt)return publicStatsCache.value;
  let stats;
  if(pool){
    const [members,transactions]=await Promise.all([
      pool.query("SELECT COUNT(*)::int AS count FROM users WHERE role='member' AND is_synthetic=FALSE AND is_test_account=FALSE"),
      pool.query("SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE status='approved')::int AS approved,COUNT(DISTINCT user_id) FILTER (WHERE created_at>=NOW()-INTERVAL '30 days')::int AS active_30_days FROM transactions WHERE is_synthetic=FALSE")
    ]);
    stats={members:members.rows[0].count,transactions:transactions.rows[0].total,approvedTransactions:transactions.rows[0].approved,activeUsers30Days:transactions.rows[0].active_30_days};
  }else{
    const [users,transactions]=await Promise.all([getUsers(),getTransactions()]);
    const productionUsers=users.filter(user=>user.role==='member'&&isProductionUser(user));
    const productionTransactions=transactions.filter(isProductionTransaction);
    const cutoff=now-30*86400000;
    stats={members:productionUsers.length,transactions:productionTransactions.length,approvedTransactions:productionTransactions.filter(tx=>tx.status==='approved').length,activeUsers30Days:new Set(productionTransactions.filter(tx=>new Date(tx.createdAt).getTime()>=cutoff).map(tx=>String(tx.userId))).size};
  }
  const display=await getPublicStatsDisplay();
  const result=display.enabled?{
    members:display.membersMin+Math.floor(Math.random()*(display.membersMax-display.membersMin+1)),
    activeUsers30Days:display.activeUsersMin+Math.floor(Math.random()*(display.activeUsersMax-display.activeUsersMin+1)),
    transactions:display.transactionsMin+Math.floor(Math.random()*(display.transactionsMax-display.transactionsMin+1)),
    approvedTransactions:display.approvedMin+Math.floor(Math.random()*(display.approvedMax-display.approvedMin+1)),
    simulation:true,nextRefreshSeconds:display.intervalSeconds,updatedAt:new Date(now).toISOString()
  }:{...stats,simulation:false,nextRefreshSeconds:30,updatedAt:new Date(now).toISOString()};
  publicStatsCache={at:now,value:result,expiresAt:now+(display.enabled?display.intervalSeconds:30)*1000};
  return result;
}
async function getWalletAddresses({activeOnly=false}={}){
  if(!pool){const db=readDb(),rows=db.walletAddresses||[],teams=new Map((db.teamAccounts||[]).map(account=>[account.id,account]));return rows.filter(wallet=>{if(!activeOnly)return true;if(!wallet.active)return false;if(!wallet.teamId)return true;const team=teams.get(wallet.teamId);return !!team&&team.active!==false&&!team.depositsPaused&&!team.collateralPaused;});}
  const r=await pool.query(`SELECT w.id,w.network,w.address,w.label,w.active,w.approval_pending AS "approvalPending",w.revision,w.team_id AS "teamId",w.bank_name AS "bankName",w.account_holder AS "accountHolder",w.created_by AS "createdBy",w.created_at AS "createdAt",w.updated_at AS "updatedAt",w.use_count AS "useCount",w.last_used_at AS "lastUsedAt",w.min_deposit_amount AS "minDepositAmount",w.max_deposit_amount AS "maxDepositAmount",w.min_deposit_owner_set AS "minDepositOwnerSet",w.max_deposit_owner_set AS "maxDepositOwnerSet" FROM wallet_addresses w LEFT JOIN team_accounts t ON t.id=w.team_id ${activeOnly?'WHERE w.active=TRUE AND (w.team_id IS NULL OR (t.active=TRUE AND t.deposits_paused=FALSE AND t.collateral_paused=FALSE))':''} ORDER BY w.created_at DESC`);
  return r.rows;
}
async function walletTeamAllowed(teamId,currentWalletId=null){
  if(!teamId)return true;
  const accounts=await getTeamAccounts(),team=accounts.find(account=>account.id===teamId);if(!team)return false;
  const limit=Number(team.walletLimit||0);if(!limit)return true;
  const wallets=await getWalletAddresses();return wallets.filter(wallet=>wallet.teamId===teamId&&wallet.id!==currentWalletId).length<limit;
}
function transactionTeamId(transaction,allTransactions,walletById){
  const findDepositWallet=deposit=>{
    const byId=deposit?.walletId?walletById.get(String(deposit.walletId)):null;
    if(byId)return byId;
    const address=String(deposit?.address||'').trim().toLowerCase(),network=String(deposit?.network||'').toUpperCase();
    if(!address)return null;
    return [...walletById.values()].find(wallet=>String(wallet.network||'').toUpperCase()===network&&String(wallet.address||'').trim().toLowerCase()===address)||null;
  };
  if(transaction.type==='deposit')return transaction.teamAccountId||findDepositWallet(transaction)?.teamId||null;
  if(transaction.type!=='withdrawal')return null;
  if(awaitingSupport(transaction)||String(transaction.claimedByTeamId||'').startsWith('OWNER:'))return null;
  if(transaction.claimedByTeamId)return transaction.claimedByTeamId;
  if(transaction.teamAccountId)return transaction.teamAccountId;
  const timestamp=new Date(transaction.createdAt||0).getTime();
    const latestDeposit=allTransactions.filter(item=>String(item.userId)===String(transaction.userId)&&!item.isSynthetic&&item.type==='deposit'&&item.status==='approved'&&new Date(item.createdAt||0).getTime()<=timestamp).sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt))[0];
  return latestDeposit?.teamAccountId||findDepositWallet(latestDeposit)?.teamId||null;
}
function inWithdrawalPool(tx) {
  return tx.type==='withdrawal' && tx.status==='pending' && !tx.claimedByTeamId && !tx.teamAccountId && !tx.supportRoutingId;
}
function awaitingSupport(tx) {
  return tx.type==='withdrawal' && !!tx.supportRoutingId && !tx.claimedByTeamId && !tx.teamAccountId;
}
async function withdrawalRule(currency,client,db) {
  if (!pool) return (db||readDb()).withdrawalRouting?.[currency]||null;
  const result=await (client||pool).query('SELECT content FROM site_content WHERE id=$1',['withdrawal-routing-'+currency]);
  return result.rows[0]?.content||null;
}
async function reserveNewWithdrawal(tx,client=null,db=null) {
  if (tx.isSynthetic || !inWithdrawalPool(tx)) return;
  const rule=await withdrawalRule(tx.currency,client,db);
  if (rule && Number(tx.amount)>=rule.minimum) tx.supportRoutingId=rule.supportId;
}
function withdrawalRecipients(accounts,currency) {
  const teams=new Set(accounts.filter(a=>a.active!==false && !a.deletedAt && cleanTeamRole(a.accessRole)==='team_admin' && (a.currency||'USDT')===currency).map(a=>a.id));
  return accounts.filter(a=>a.active!==false && !a.deletedAt && a.accessRole==='support_staff' && a.permissions?.supportTeamIds?.some(id=>teams.has(id)));
}
function withdrawalOriginTeamId(transaction,allTransactions,walletById){
  if(transaction?.type!=='withdrawal')return transactionTeamId(transaction,allTransactions,walletById);
  return transactionTeamId({...transaction,claimedByTeamId:null,teamAccountId:null},allTransactions,walletById);
}
async function teamOwnsTransaction(teamId,transaction,allTransactions){
  if(!teamId||!transaction)return false;
  if(transaction.type==='withdrawal'&&transaction.status==='pending')return String(transaction.claimedByTeamId||transaction.teamAccountId||'')===String(teamId);
  const wallets=await getWalletAddresses();
  return transactionTeamId(transaction,allTransactions,new Map(wallets.map(wallet=>[wallet.id,wallet])))===teamId;
}
// Only wallet management writes change the revision. Usage counters can advance independently.
async function saveWalletAddress(wallet, expectedRevision = null) {
  const creating = expectedRevision === null;
  if (wallet.approvalPending && wallet.active) throw new Error('wallet_approval_required');
  if (!pool) {
    const db = readDb();
    const rows = db.walletAddresses ||= [];
    const index = rows.findIndex(row => row.id === wallet.id);
    if (creating ? index !== -1 : index === -1 || (rows[index].revision ?? 0) !== expectedRevision) return false;
    if (creating) rows.unshift({...wallet, revision: 0});
    else rows[index] = {...rows[index], ...wallet, useCount: rows[index].useCount,
      lastUsedAt: rows[index].lastUsedAt, revision: expectedRevision + 1};
    writeDb(db);
    return true;
  }
  const values = [wallet.id, wallet.network, wallet.address, wallet.label, wallet.active,
    wallet.teamId || null, wallet.bankName || null, wallet.accountHolder || null, wallet.updatedAt,
    wallet.minDepositAmount ?? null, wallet.maxDepositAmount ?? null, !!wallet.minDepositOwnerSet,
    !!wallet.maxDepositOwnerSet, !!wallet.approvalPending];
  if (creating) {
    await pool.query(`INSERT INTO wallet_addresses
      (id,network,address,label,active,team_id,bank_name,account_holder,updated_at,min_deposit_amount,
       max_deposit_amount,min_deposit_owner_set,max_deposit_owner_set,approval_pending,created_by,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [...values, wallet.createdBy, wallet.createdAt]);
    return true;
  }
  const result = await pool.query(`UPDATE wallet_addresses SET network=$2,address=$3,label=$4,active=$5,
    team_id=$6,bank_name=$7,account_holder=$8,updated_at=$9,min_deposit_amount=$10,max_deposit_amount=$11,
    min_deposit_owner_set=$12,max_deposit_owner_set=$13,approval_pending=$14,revision=revision+1
    WHERE id=$1 AND revision=$15`, [...values, expectedRevision]);
  return result.rowCount === 1;
}
function walletChanged(res) {
  return json(res,409,{error:'wallet_changed',message:'Hesap bilgileri değişti. Listeyi yenileyip tekrar kontrol edin.'});
}
function walletNeedsApproval(res) {
  return json(res,403,{error:'wallet_approval_required',message:'Bu hesap için yönetici onayı bekleniyor.'});
}
async function getDepositIntent(id,userId){
  if(!pool)return (readDb().depositIntents||[]).find(x=>x.id===id&&x.userId===userId)||null;
  const r=await pool.query('SELECT id,user_id AS "userId",wallet_id AS "walletId",amount,network,currency,company_name AS "companyName",transfer_amount_try AS "transferAmountTry",payment_amount_usdt AS "paymentAmountUsdt",exchange_rate AS "exchangeRate",created_at AS "createdAt",expires_at AS "expiresAt",used_at AS "usedAt" FROM deposit_intents WHERE id=$1 AND user_id=$2',[id,userId]);return r.rows[0]||null;
}
async function getDepositIntents(client=null){
  if(!pool){const db=readDb();return [...(db.depositIntents||[]),...(db.partnerPaymentSessions||[]).filter(x=>['created','pending','approved'].includes(x.status)&&x.teamAccountId).map(x=>({id:`partner:${x.id}`,userId:null,walletId:x.walletId,teamAccountId:x.teamAccountId,amount:Number(x.amount||0),teamCommissionPercent:x.teamCommissionPercent??null,network:x.network,currency:x.currency,createdAt:x.createdAt,decidedAt:x.decidedAt,expiresAt:['pending','approved'].includes(x.status)?new Date(Date.now()+365*86400000).toISOString():x.expiresAt,usedAt:null,partnerPayment:true,partnerPaymentStatus:x.status}))];}
  const q=client||pool,r=await q.query('SELECT id,user_id AS "userId",wallet_id AS "walletId",amount,network,currency,created_at AS "createdAt",expires_at AS "expiresAt",used_at AS "usedAt" FROM deposit_intents'),p=await q.query("SELECT 'partner:'||id AS id,NULL::text AS \"userId\",wallet_id AS \"walletId\",team_account_id AS \"teamAccountId\",amount,team_commission_percent AS \"teamCommissionPercent\",network,currency,created_at AS \"createdAt\",decided_at AS \"decidedAt\",CASE WHEN status IN ('pending','approved') THEN NOW()+INTERVAL '365 days' ELSE expires_at END AS \"expiresAt\",NULL::timestamptz AS \"usedAt\",TRUE AS \"partnerPayment\",status AS \"partnerPaymentStatus\" FROM partner_payment_sessions WHERE status IN ('created','pending','approved') AND team_account_id IS NOT NULL AND (status<>'created' OR expires_at>NOW())");return [...r.rows,...p.rows];
}
async function getPartnerPaymentSessions(client=null){
  const fields='id,integration_id AS "integrationId",partner_reference AS "partnerReference",customer_first_name AS "customerFirstName",customer_last_name AS "customerLastName",amount,currency,network,wallet_id AS "walletId",team_account_id AS "teamAccountId",team_commission_percent AS "teamCommissionPercent",status,tx_hash AS "txHash",created_at AS "createdAt",expires_at AS "expiresAt",submitted_at AS "submittedAt",decided_at AS "decidedAt",decided_by AS "decidedBy",rejection_reason AS "rejectionReason"';
  if(!pool)return (readDb().partnerPaymentSessions||[]).map(x=>({...x,amount:Number(x.amount||0)}));
  const r=await (client||pool).query(`SELECT ${fields} FROM partner_payment_sessions ORDER BY created_at DESC`);return r.rows.map(x=>({...x,amount:Number(x.amount||0)}));
}
async function savePartnerPaymentSession(item,client=null){
  if(!pool){const db=readDb();db.partnerPaymentSessions=db.partnerPaymentSessions||[];const index=db.partnerPaymentSessions.findIndex(x=>x.id===item.id);if(index>=0)db.partnerPaymentSessions[index]={...db.partnerPaymentSessions[index],...item};else db.partnerPaymentSessions.unshift(item);writeDb(db);return item;}
  await (client||pool).query(`INSERT INTO partner_payment_sessions (id,token_hash,integration_id,partner_reference,customer_first_name,customer_last_name,amount,currency,network,wallet_id,team_account_id,status,tx_hash,created_at,expires_at,submitted_at,decided_at,decided_by,rejection_reason,team_commission_percent) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) ON CONFLICT (id) DO UPDATE SET amount=EXCLUDED.amount,wallet_id=EXCLUDED.wallet_id,team_account_id=EXCLUDED.team_account_id,status=EXCLUDED.status,tx_hash=EXCLUDED.tx_hash,submitted_at=EXCLUDED.submitted_at,decided_at=EXCLUDED.decided_at,decided_by=EXCLUDED.decided_by,rejection_reason=EXCLUDED.rejection_reason,team_commission_percent=COALESCE(EXCLUDED.team_commission_percent,partner_payment_sessions.team_commission_percent)`,[item.id,item.tokenHash,item.integrationId,item.partnerReference,item.customerFirstName,item.customerLastName,item.amount,item.currency,item.network,item.walletId||null,item.teamAccountId||null,item.status,item.txHash||null,item.createdAt,item.expiresAt,item.submittedAt||null,item.decidedAt||null,item.decidedBy||null,item.rejectionReason||null,item.teamCommissionPercent??null]);return item;
}
function publicPartnerPayment(item,wallet,integration=null){
  if (wallet?.approvalPending) wallet = null;
  return {id:item.id,partnerReference:item.partnerReference,customerName:`${item.customerFirstName} ${item.customerLastName}`,amount:Number(item.amount),minAmount:Number(integration?.minAmount||item.amount),maxAmount:Number(integration?.maxAmount||0),amountSelected:!!item.walletId,currency:item.currency,network:item.network,address:wallet?.address||'',walletLabel:wallet?.label||'',bankName:wallet?.bankName||null,accountHolder:wallet?.accountHolder||null,status:item.status,txHash:item.txHash||null,createdAt:item.createdAt,expiresAt:item.expiresAt,submittedAt:item.submittedAt||null,decidedAt:item.decidedAt||null,rejectionReason:item.rejectionReason||null};}
function teamCollateralMetrics(teamId,transactions,wallets,intents=[],capacityAdjustments=[],today=financeDateKey(),commissionPercent=0){
  const walletById=new Map(wallets.map(wallet=>[wallet.id,wallet]));
  const belongs=tx=>transactionTeamId(tx,transactions,walletById)===teamId;
  const partnerApproved=intents.filter(item=>item.partnerPaymentStatus==='approved'&&item.teamAccountId===teamId).reduce((sum,item)=>sum+Number(item.amount||0),0);
  const partnerCommission=intents.filter(item=>item.partnerPaymentStatus==='approved'&&item.teamAccountId===teamId).reduce((sum,item)=>sum+Number(item.amount||0)*commissionPercentFor(item,commissionPercent)/100,0);
  const exposureDeposits=transactions.filter(tx=>!tx.isSynthetic&&tx.type==='deposit'&&['approved','pending'].includes(tx.status)&&belongs(tx)).reduce((sum,tx)=>sum+Number(tx.amount||0),0)+partnerApproved;
  const paidWithdrawals=transactions.filter(tx=>!tx.isSynthetic&&tx.type==='withdrawal'&&tx.status==='approved'&&belongs(tx)).reduce((sum,tx)=>sum+Number(tx.amount||0),0);
  const activeReservations=intents.filter(intent=>!intent.partnerPaymentStatus&&!intent.usedAt&&new Date(intent.expiresAt).getTime()>Date.now()&&walletById.get(intent.walletId)?.teamId===teamId).reduce((sum,intent)=>sum+Number(intent.amount||0),0)+intents.filter(intent=>['created','pending'].includes(intent.partnerPaymentStatus)&&intent.teamAccountId===teamId&&(intent.partnerPaymentStatus==='pending'||new Date(intent.expiresAt).getTime()>Date.now())).reduce((sum,intent)=>sum+Number(intent.amount||0),0);
  const approved=transactions.filter(tx=>!tx.isSynthetic&&tx.type==='deposit'&&tx.status==='approved'&&belongs(tx));
  const approvedDeposits=approved.reduce((sum,tx)=>sum+Number(tx.amount||0),0)+partnerApproved;
  const approvedDepositsToday=approved.filter(tx=>financeDateKey(tx.decisionAt||tx.createdAt)===today).reduce((sum,tx)=>sum+Number(tx.amount||0),0)+intents.filter(item=>item.partnerPaymentStatus==='approved'&&item.teamAccountId===teamId&&financeDateKey(item.decidedAt||item.createdAt)===today).reduce((sum,item)=>sum+Number(item.amount||0),0);
  const commissionEarned=approved.reduce((sum,tx)=>sum+Number(tx.amount||0)*commissionPercentFor(tx,commissionPercent)/100,0)+partnerCommission;
  const commissionEarnedToday=approved.filter(tx=>financeDateKey(tx.decisionAt||tx.createdAt)===today).reduce((sum,tx)=>sum+Number(tx.amount||0)*commissionPercentFor(tx,commissionPercent)/100,0)+intents.filter(item=>item.partnerPaymentStatus==='approved'&&item.teamAccountId===teamId&&financeDateKey(item.decidedAt||item.createdAt)===today).reduce((sum,item)=>sum+Number(item.amount||0)*commissionPercentFor(item,commissionPercent)/100,0);
  const pendingDeposits=transactions.filter(tx=>!tx.isSynthetic&&tx.type==='deposit'&&tx.status==='pending'&&belongs(tx)).reduce((sum,tx)=>sum+Number(tx.amount||0),0);
  const repayments=capacityAdjustments.filter(item=>item.teamAccountId===teamId).reduce((sum,item)=>sum+Number(item.amount||0),0);
  // Pending requests remain in collateral exposure, but use no investment
  // capacity until an admin approves them.
  const investmentCapacityAvailableRaw=paidWithdrawals-approvedDeposits;
  return {collateralExposure:Math.max(0,exposureDeposits-paidWithdrawals+activeReservations),commissionEarned,commissionEarnedToday,paidChecks:paidWithdrawals,investmentsReceived:approvedDeposits,pendingInvestments:pendingDeposits,repayments,investmentCapacityAvailableRaw,investmentCapacityAvailable:Math.max(0,investmentCapacityAvailableRaw)};
}
async function getTeamCapacityAdjustments(){
  if(!pool)return readDb().teamCapacityAdjustments||[];
  const result=await pool.query('SELECT id,team_account_id AS "teamAccountId",amount,reason,created_by AS "createdBy",created_at AS "createdAt" FROM team_capacity_adjustments ORDER BY created_at');return result.rows.map(item=>({...item,amount:Number(item.amount||0)}));
}
async function getTeamCashAdjustments(){
  if(!pool)return (readDb().teamCashAdjustments||[]).map(item=>({...item,amount:Number(item.amount||0),commissionAmount:Number(item.commissionAmount||0),commissionPercent:Number(item.commissionPercent||0),capacityAmount:Number(item.capacityAmount||0)}));
  const result=await pool.query('SELECT id,team_account_id AS "teamAccountId",amount,commission_amount AS "commissionAmount",commission_percent AS "commissionPercent",capacity_amount AS "capacityAmount",currency,reason,created_by AS "createdBy",created_at AS "createdAt" FROM team_cash_adjustments ORDER BY created_at');return result.rows.map(item=>({...item,amount:Number(item.amount||0),commissionAmount:Number(item.commissionAmount||0),commissionPercent:Number(item.commissionPercent||0),capacityAmount:Number(item.capacityAmount||0)}));
}
function teamCashAdjustmentTotal(adjustments,teamId,currency){return adjustments.filter(item=>item.teamAccountId===teamId&&item.currency===currency).reduce((sum,item)=>sum+Number(item.amount||0)-Number(item.commissionAmount||0),0);}
function teamCashAdjustmentFromState(state,teamId,currency){return teamCashAdjustmentTotal(state?.teamCashAdjustments||[],teamId,currency);}
function teamCashBalanceFromState(state,teamId,currency,commissionPercent=3){
  const normalizedCurrency=currency==='TRY'?'TRY':'USDT',transactions=state?.transactions||[],wallets=state?.walletAddresses||[],walletById=new Map(wallets.map(wallet=>[String(wallet.id),wallet])),teamTransactions=transactions.filter(tx=>!tx.isSynthetic&&(!tx.currency||tx.currency===normalizedCurrency)&&transactionTeamId(tx,transactions,walletById)===teamId),teamDeposits=teamTransactions.filter(tx=>tx.type==='deposit'&&tx.status==='approved'),partnerDeposits=(state?.partnerPaymentSessions||[]).filter(item=>item.teamAccountId===teamId&&item.currency===normalizedCurrency&&item.status==='approved'),deposits=teamDeposits.reduce((sum,tx)=>sum+Number(tx.amount||0),0)+partnerDeposits.reduce((sum,item)=>sum+Number(item.amount||0),0),commission=teamDeposits.reduce((sum,tx)=>sum+Number(tx.amount||0)*commissionPercentFor(tx,commissionPercent)/100,0)+partnerDeposits.reduce((sum,item)=>sum+Number(item.amount||0)*commissionPercentFor(item,commissionPercent)/100,0),withdrawals=teamTransactions.filter(tx=>tx.type==='withdrawal'&&tx.status==='approved').reduce((sum,tx)=>sum+Number(tx.amount||0),0);
  return deposits-withdrawals-commission+teamCashAdjustmentFromState(state,teamId,currency==='TRY'?'TRY':'USDT');
}
async function getTeamCashBalance(client,teamId,currency,commissionPercent=3){
  const normalizedCurrency=currency==='TRY'?'TRY':'USDT';
  const result=await client.query(`WITH assigned AS (
    SELECT t.type,t.status,t.amount,t.currency,t.team_commission_percent AS team_commission_percent,
      CASE WHEN t.type='deposit' THEN COALESCE(t.team_account_id,w.team_id)
           WHEN t.type='withdrawal' THEN COALESCE(t.claimed_by_team_id,t.team_account_id,(
             SELECT wd.team_id FROM transactions d JOIN wallet_addresses wd ON wd.id=d.wallet_id
             WHERE d.user_id=t.user_id AND d.type='deposit' AND d.status='approved' AND d.is_synthetic=FALSE AND d.created_at<=t.created_at
             ORDER BY d.created_at DESC LIMIT 1))
           ELSE NULL END AS team_id
    FROM transactions t LEFT JOIN wallet_addresses w ON w.id=t.wallet_id
    WHERE t.is_synthetic=FALSE
  )
   SELECT COALESCE(SUM(amount) FILTER (WHERE type='deposit' AND status='approved'),0) AS deposits,
          COALESCE(SUM(amount*COALESCE(team_commission_percent,$3)/100) FILTER (WHERE type='deposit' AND status='approved'),0) AS commission,
         COALESCE(SUM(amount) FILTER (WHERE type='withdrawal' AND status='approved'),0) AS withdrawals,
         COALESCE((SELECT SUM(amount-commission_amount) FROM team_cash_adjustments WHERE team_account_id=$1 AND currency=$2),0) AS adjustments,
          COALESCE((SELECT SUM(amount) FROM partner_payment_sessions WHERE team_account_id=$1 AND currency=$2 AND status='approved'),0) AS partner_deposits,
          COALESCE((SELECT SUM(amount*COALESCE(team_commission_percent,$3)/100) FROM partner_payment_sessions WHERE team_account_id=$1 AND currency=$2 AND status='approved'),0) AS partner_commission
   FROM assigned WHERE team_id=$1 AND currency=$2`,[teamId,normalizedCurrency,Number(commissionPercent??3)]);
  const row=result.rows[0]||{},deposits=Number(row.deposits||0)+Number(row.partner_deposits||0),commission=Number(row.commission||0)+Number(row.partner_commission||0),withdrawals=Number(row.withdrawals||0),adjustments=Number(row.adjustments||0);
  return deposits-withdrawals-commission+adjustments;
}
async function getTeamMetrics(accounts){
  const [transactions,wallets,intents,adjustments,cashAdjustments]=await Promise.all([getTransactions(),getWalletAddresses(),getDepositIntents(),getTeamCapacityAdjustments(),getTeamCashAdjustments()]);
  return new Map(accounts.map(account=>{const commissionPercent=Number(account.commissionPercent??3),metrics=teamCollateralMetrics(account.id,transactions,wallets,intents,adjustments,financeDateKey(),commissionPercent),currency=account.currency==='TRY'?'TRY':'USDT',teamAdjustments=cashAdjustments.filter(item=>item.teamAccountId===account.id&&item.currency===currency),manualCashAdjustment=teamAdjustments.reduce((sum,item)=>sum+Number(item.amount||0),0),manualCommissionAdjustment=teamAdjustments.reduce((sum,item)=>sum+Number(item.commissionAmount||0),0),commission=Number(metrics.commissionEarned||0)+manualCommissionAdjustment,capacityAdjustment=teamAdjustments.reduce((sum,item)=>sum+Number(item.capacityAmount||0),0),investmentCapacityAvailableRaw=Number(metrics.investmentCapacityAvailableRaw||0)+capacityAdjustment,configuredCollateral=Number(account.collateralTotal||0),collateralTotal=configuredCollateral>0?Math.max(0,configuredCollateral+capacityAdjustment):0;return [account.id,{...metrics,manualCashAdjustment,manualCommissionAdjustment,capacityAdjustment,collateralTotal,investmentCapacityAvailableRaw,investmentCapacityAvailable:Math.max(0,investmentCapacityAvailableRaw),cashBalance:Number(metrics.investmentsReceived||0)-Number(metrics.paidChecks||0)-commission+manualCashAdjustment}];}));
}
async function getTeamInvestmentCapacity(client,teamId,excludeTransactionId=null,currency='USDT'){
  const result=await client.query(`SELECT COALESCE(SUM(t.amount) FILTER (WHERE t.type='withdrawal' AND t.status='approved'),0) AS paid, COALESCE(SUM(t.amount) FILTER (WHERE t.type='deposit' AND t.status='approved' AND t.id<>$2),0)+COALESCE((SELECT SUM(ps.amount) FROM partner_payment_sessions ps WHERE ps.team_account_id=$1 AND ps.currency=$3 AND ps.status='approved'),0) AS allocated, COALESCE((SELECT SUM(amount) FROM team_capacity_adjustments WHERE team_account_id=$1),0) AS repayments, COALESCE((SELECT SUM(capacity_amount) FROM team_cash_adjustments WHERE team_account_id=$1 AND currency=$3),0) AS owner_capacity FROM transactions t LEFT JOIN wallet_addresses w ON w.id=t.wallet_id WHERE t.is_synthetic=FALSE AND t.currency=$3 AND (CASE WHEN t.type='deposit' THEN COALESCE(t.team_account_id,w.team_id) WHEN t.type='withdrawal' THEN COALESCE(t.claimed_by_team_id,t.team_account_id,(SELECT wd.team_id FROM transactions d JOIN wallet_addresses wd ON wd.id=d.wallet_id WHERE d.user_id=t.user_id AND d.type='deposit' AND d.status='approved' AND d.is_synthetic=FALSE AND d.created_at<=t.created_at ORDER BY d.created_at DESC LIMIT 1)) ELSE NULL END)=$1`,[teamId,excludeTransactionId||'',currency]);
  const row=result.rows[0]||{};const paid=Number(row.paid||0),allocated=Number(row.allocated||0),repayments=Number(row.repayments||0),ownerCapacity=Number(row.owner_capacity||0);return {paidChecks:paid,investmentsAllocated:allocated,repayments,ownerCapacity,collateralTotal:Math.max(0,paid+ownerCapacity),available:Math.max(0,paid+ownerCapacity-allocated)};
}
function investmentDistributionUsage(transactions,wallets,intents,excludeTransactionId=null){
  const today=financeDateKey(),walletById=new Map(wallets.map(wallet=>[String(wallet.id),wallet])),global={dailyCount:0,dailyByCurrency:{USDT:0,TRY:0},pendingCount:0},teams=new Map();
  const teamUse=id=>{if(!teams.has(String(id)))teams.set(String(id),{dailyCount:0,dailyAmount:0,pendingCount:0});return teams.get(String(id));};
  for(const tx of transactions){if(tx.isSynthetic||tx.type!=='deposit'||String(tx.id)===String(excludeTransactionId)||!['approved','pending'].includes(tx.status))continue;const currency=tx.currency==='TRY'?'TRY':'USDT',teamId=transactionTeamId(tx,transactions,walletById),createdToday=financeDateKey(tx.createdAt)===today;
    if(createdToday){global.dailyCount++;global.dailyByCurrency[currency]+=Number(tx.amount||0);if(teamId){const item=teamUse(teamId);item.dailyCount++;item.dailyAmount+=Number(tx.amount||0);}}
    if(tx.status==='pending'){global.pendingCount++;if(teamId)teamUse(teamId).pendingCount++;}
  }
  const now=Date.now();for(const intent of intents){if(intent.usedAt||new Date(intent.expiresAt||0).getTime()<=now)continue;const wallet=walletById.get(String(intent.walletId)),teamId=intent.teamAccountId||wallet?.teamId||null,currency=intent.currency==='TRY'?'TRY':'USDT',createdToday=financeDateKey(intent.createdAt)===today,approved=intent.partnerPaymentStatus==='approved';
    if(createdToday){global.dailyCount++;global.dailyByCurrency[currency]+=Number(intent.amount||0);if(teamId){const item=teamUse(teamId);item.dailyCount++;item.dailyAmount+=Number(intent.amount||0);}}
    if(!approved){global.pendingCount++;if(teamId)teamUse(teamId).pendingCount++;}
  }
  return {global,teams};
}
function investmentLimitError(settings,usage,teamId,amount,currency,{preparing=false}={}){
  const normalizedCurrency=currency==='TRY'?'TRY':'USDT',global=usage.global,team=usage.teams.get(String(teamId))||{dailyCount:0,dailyAmount:0,pendingCount:0},limits=settings.teamLimits?.[String(teamId)]||{};
  const fail=(scope,kind)=>({error:'investment_distribution_limit',scope,kind});
  const globalTxn=Number(settings.maxPerTransaction?.[normalizedCurrency]||0),teamTxn=Number(limits.perTransactionLimit||0),txnCap=teamTxn||globalTxn;
  if(txnCap>0&&amount>txnCap+1e-8)return fail('team','per_transaction');
  if(settings.maxDailyCount>0&&global.dailyCount+1>settings.maxDailyCount)return fail('global','daily_count');
  if(settings.maxDailyAmount?.[normalizedCurrency]>0&&global.dailyByCurrency[normalizedCurrency]+amount>settings.maxDailyAmount[normalizedCurrency]+1e-8)return fail('global','daily_amount');
  if(limits.dailyTransactionLimit>0&&team.dailyCount+1>limits.dailyTransactionLimit)return fail('team','daily_count');
  if(limits.dailyAmountLimit>0&&team.dailyAmount+amount>limits.dailyAmountLimit+1e-8)return fail('team','daily_amount');
  if(preparing&&settings.maxPendingCount>0&&global.pendingCount+1>settings.maxPendingCount)return fail('global','pending_count');
  if(preparing&&limits.pendingCountLimit>0&&team.pendingCount+1>limits.pendingCountLimit)return fail('team','pending_count');
  return null;
}
function pendingOverflowPriority(settings,usage){
  const threshold=Number(settings?.pendingOverflowThreshold||0),teamId=String(settings?.pendingOverflowTeamId||'');
  if(threshold<=0||!teamId)return '';
  return [...usage.teams.values()].some(team=>Number(team.pendingCount||0)>threshold)?teamId:'';
}
function applyPendingOverflowPriority(settings,usage){if(!settings._routingBase)settings._routingBase={routingMode:settings.routingMode,preferredTeamId:settings.preferredTeamId};settings.routingMode=settings._routingBase.routingMode;settings.preferredTeamId=settings._routingBase.preferredTeamId;const teamId=pendingOverflowPriority(settings,usage);if(teamId){settings.routingMode='preferred';settings.preferredTeamId=teamId;}return teamId;}
function investmentLimitMessage(result,currency='USDT'){
  const label=result?.scope==='global'?'Genel yatırım dağıtım': 'Bu ekibin yatırım dağıtım';
  const detail={per_transaction:'işlem başı tutar sınırına',daily_count:'günlük işlem adedi sınırına',daily_amount:'günlük tutar sınırına',pending_count:'eşzamanlı bekleyen işlem sınırına'}[result?.kind]||'limitlere';
  return `${label} ${detail} ulaşıldı. ${currency==='TRY'?'TRY':'USDT'} limitlerini Owner panelindeki Yatırım Dağıtımı menüsünden kontrol edin.`;
}
async function getTeamCollateralExposure(client,teamId){
  const result=await client.query(`WITH assigned AS (
    SELECT t.type,t.status,t.amount,
      CASE WHEN t.type='deposit' THEN COALESCE(t.team_account_id,w.team_id)
           WHEN t.type='withdrawal' THEN COALESCE(t.claimed_by_team_id,t.team_account_id,(
             SELECT wd.team_id FROM transactions d JOIN wallet_addresses wd ON wd.id=d.wallet_id
             WHERE d.user_id=t.user_id AND d.type='deposit' AND d.status='approved' AND d.is_synthetic=FALSE AND d.created_at<=t.created_at
             ORDER BY d.created_at DESC LIMIT 1))
           ELSE NULL END AS team_id
    FROM transactions t LEFT JOIN wallet_addresses w ON w.id=t.wallet_id
    WHERE t.is_synthetic=FALSE
  )
  SELECT GREATEST(0,
    COALESCE(SUM(amount) FILTER (WHERE type='deposit' AND status IN ('approved','pending') AND team_id=$1),0)
    - COALESCE(SUM(amount) FILTER (WHERE type='withdrawal' AND status='approved' AND team_id=$1),0)
    + COALESCE((SELECT SUM(di.amount) FROM deposit_intents di JOIN wallet_addresses wi ON wi.id=di.wallet_id WHERE wi.team_id=$1 AND di.used_at IS NULL AND di.expires_at>NOW()),0)
    + COALESCE((SELECT SUM(ps.amount) FROM partner_payment_sessions ps WHERE ps.team_account_id=$1 AND (ps.status IN ('approved','pending') OR (ps.status='created' AND ps.expires_at>NOW()))),0)
  ) AS exposure FROM assigned`,[teamId]);
  return Number(result.rows[0]?.exposure||0);
}
function isValidNetwork(n){return n==='TRC20'||n==='ERC20';}
function isValidWalletNetwork(n){return isValidNetwork(n)||n==='BANK';}
function depositCurrencyForNetwork(network){return network==='BANK'?'TRY':isValidNetwork(network)?'USDT':null;}
function hasDepositAmountPrecision(amount,currency){return Number.isFinite(amount)&&Number(amount.toFixed(currency==='TRY'?2:8))===amount;}
function isValidAddress(n,a){
  const v=String(a||'').trim();
  if(n==='TRC20') return /^T[1-9A-HJ-NP-Za-km-z]{20,40}$/.test(v);
  if(n==='BANK')return TurkishBanks.isValidTurkishIban(v);
  return /^0x[a-fA-F0-9]{40}$/.test(v);
}
function makeUserId(existing=[]){ let id=''; do{id=String(crypto.randomInt(10000000,100000000));}while(existing.some(u=>String(u.id)===id)); return id; }
function makeTxId(){ const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'; return Array.from({length:10},()=>chars[crypto.randomInt(0,chars.length)]).join(''); }
function parseManagementDate(value){
  if(value instanceof Date&&!Number.isNaN(value.getTime()))return value.toISOString();
  const raw=String(value??'').trim();if(!raw)return null;
  let match=raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if(match){const [,day,month,year,hour='12',minute='00',second='00']=match;const date=new Date(Date.UTC(Number(year),Number(month)-1,Number(day),Number(hour),Number(minute),Number(second)));if(date.getUTCFullYear()!==Number(year)||date.getUTCMonth()!==Number(month)-1||date.getUTCDate()!==Number(day))return null;return date.toISOString();}
  const date=new Date(raw);return Number.isNaN(date.getTime())?null:date.toISOString();
}
function managementNumber(value){if(value===null||value===undefined||String(value).trim()==='')return null;let raw=String(value).trim().replace(/[\s\u00a0]/g,'');const suffix=raw.match(/([kKmM])$/);if(suffix)raw=raw.slice(0,-1);if(raw.includes(',')&&raw.includes('.'))raw=raw.lastIndexOf(',')>raw.lastIndexOf('.')?raw.replace(/\./g,'').replace(',','.'):raw.replace(/,/g,'');else if(raw.includes(',')){const parts=raw.split(',');raw=parts.length>1&&parts.at(-1).length===3?parts.join(''):raw.replace(',','.');}else if(/^[+-]?\d{1,3}(?:\.\d{3})+$/.test(raw))raw=raw.replace(/\./g,'');const n=Number(raw)*(suffix?(suffix[1].toLowerCase()==='k'?1000:1000000):1);return Number.isFinite(n)?n:null;}
function walletLimitNumber(value){if(value===null||value===undefined||String(value).trim()==='')return null;const parsed=managementNumber(value);return parsed===null?NaN:parsed;}
function generatedMemberPassword(){return crypto.randomBytes(18).toString('base64url');}
function managementTransaction(row,userId,actor,now,currency=row.currency||'USDT'){
  const rawType=String(row.transactionType||'').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  const type=['deposit','yatirim','yatirim islemi'].includes(rawType)?'deposit':['withdrawal','cekim','cekim islemi'].includes(rawType)?'withdrawal':rawType;
  const amount=managementNumber(row.transactionAmount);
  if(!type&&! (amount>0))return null;
  if(!['deposit','withdrawal'].includes(type)||!Number.isFinite(amount)||amount<=0)throw new Error('invalid_import_transaction');
  const rawStatus=String(row.transactionStatus||'approved').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  const status=['onayli','onaylandi','approved'].includes(rawStatus)?'approved':['bekliyor','pending'].includes(rawStatus)?'pending':['reddedildi','rejected'].includes(rawStatus)?'rejected':rawStatus;
  if(!['pending','approved','rejected'].includes(status))throw new Error('invalid_import_transaction_status');
  const createdAt=parseManagementDate(row.transactionDate)||now;
  return {id:makeTxId(),userId,type,amount,currency:currency==='TRY'?'TRY':'USDT',network:String(row.network||'').trim().slice(0,30)||null,status,createdAt,txHash:null,requestedAmount:amount,receivedAmount:null,decisionBy:status==='approved'?actor:null,decisionAt:status==='approved'?createdAt:null,isSynthetic:false,testRunId:null};
}
function currentBalance(u){return Number(u.balance||0);}
async function requestCooldownRemaining(userId,type,knownTxs=null){
  const limits=await getRequestLimits(),duration=Number(limits[type==='deposit'?'depositCooldownSeconds':'withdrawalCooldownSeconds']||0)*1000;
  if(!duration)return 0;
  const key=String(userId)+':'+type,mem=Number(requestCooldowns.get(key)||0);
  const now=Date.now();
  if(mem>now)return mem-now;
  const txs=knownTxs||await getTransactionsByUser(userId);
  const latest=txs.filter(x=>x.userId===userId && !x.isSynthetic && x.type===type && x.createdAt).sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt))[0];
  if(!latest)return 0;
  return Math.max(0,duration-(now-new Date(latest.createdAt).getTime()));
}
async function startRequestCooldown(userId,type){const limits=await getRequestLimits(),duration=Number(limits[type==='deposit'?'depositCooldownSeconds':'withdrawalCooldownSeconds']||0)*1000;if(duration)requestCooldowns.set(String(userId)+':'+type,Date.now()+duration);}

let expiryLastRun=0,expiryRunning=null;
async function refreshTransactionExpiry(){
  if(!pool)return refreshTransactionExpiryLegacy();
  const r=await pool.query("UPDATE transactions SET status='auto-rejected', decision_by=$1, decision_at=NOW() WHERE status='pending' AND expires_at IS NOT NULL AND expires_at<=NOW() RETURNING id",['system:auto-expiry']);
  for(const row of r.rows)addAudit('transaction_auto_rejected','system',{transactionId:row.id,reason:'30_minute_expiry'});
}
function refreshTransactionExpiryThrottled(){
  const now=Date.now();
  if(expiryRunning)return expiryRunning;
  if(now-expiryLastRun<1000)return Promise.resolve();
  expiryLastRun=now;
  expiryRunning=refreshTransactionExpiry().catch(e=>console.error('expiry_failed',e&&e.message)).finally(()=>{expiryRunning=null;});
  return expiryRunning;
}
async function refreshTransactionExpiryLegacy(){
  const now=Date.now();
  const txs=await getTransactions();
  for(const tx of txs){
    if(tx.status==='pending' && tx.expiresAt && new Date(tx.expiresAt).getTime()<=now){
      if(pool){
        await pool.query("UPDATE transactions SET status='auto-rejected', decision_by=$1, decision_at=NOW() WHERE id=$2 AND status='pending'",['system:auto-expiry',tx.id]);
      } else {
        const db=readDb(); const row=db.transactions.find(x=>x.id===tx.id);
        if(row && row.status==='pending'){row.status='auto-rejected';row.decisionBy='system:auto-expiry';row.decisionAt=new Date().toISOString();writeDb(db);}
      }
      addAudit('transaction_auto_rejected','system',{transactionId:tx.id,reason:'30_minute_expiry'});
    }
  }
}
function getRequestKey(req,b){return String(req.headers['idempotency-key']||b.requestKey||'').trim().slice(0,128)||null;}
function lockKey(id){return `tx:${id}`;}
function isLocked(tx){return tx.lockedBy && tx.lockedAt && (Date.now()-new Date(tx.lockedAt).getTime()) < TX_CONTROL.lockMinutes*60000;}
function clearExpiredLock(tx){return tx.lockedBy && tx.lockedAt && (Date.now()-new Date(tx.lockedAt).getTime()) >= TX_CONTROL.lockMinutes*60000;}

async function route(req,res){
  applySecurityHeaders(res);
  if(String(req.url||'').startsWith('/api/')&&req.url!=='/api/health'&&rateLimited(req,res,'api',1200,60000))return;
  if(req.method==='OPTIONS') return json(res,204,{});
  if(req.url==='/api/health' && req.method==='GET') return json(res,200,{ok:true,service:'ecpay-api',version:PACKAGE_VERSION});
  if(req.url==='/api/public/stats' && req.method==='GET')return json(res,200,await getPublicStats(),{'Cache-Control':'public, max-age=30'});
  if(new URL(req.url,'http://localhost').pathname==='/api/telegram/webhook'&&req.method==='POST'){
    const config=await getSupportTelegramConfig();
    if(!config.botToken||!config.webhookSecret||!constantTimeStringEqual(req.headers['x-telegram-bot-api-secret-token'],config.webhookSecret))return json(res,404,{ok:false});
    const update=await body(req,1e6),message=update.message||update.edited_message;
    const allowedChatIds=(config.chatIds||[]).map(String);
    if(!message?.chat?.id||!allowedChatIds.includes(String(message.chat.id)))return json(res,404,{ok:false});
    const text=String(message.text||'').trim();
    const reply=text.match(/^\/reply(?:@\w+)?\s+(SUP-[A-Z0-9]+)\s+([\s\S]{1,4000})$/i);
    if(reply){
      const ticketId=reply[1].toUpperCase(),answer=reply[2].trim();let ticket=null;
      if(pool){const t=await pool.query("SELECT id,user_id AS \"userId\",subject,status FROM support_tickets WHERE id=$1 AND status<>'closed'",[ticketId]);ticket=t.rows[0]||null;}
      else ticket=(readDb().supportTickets||[]).find(item=>item.id===ticketId&&item.status!=='closed')||null;
      if(!ticket){await telegramCall(config.botToken,'sendMessage',{chat_id:message.chat.id,text:`${ticketId} bulunamadı veya kapatılmış.`});return json(res,200,{ok:true});}
      const sender=message.from?.username?`Telegram · @${message.from.username}`:`Telegram · ${message.from?.first_name||'Destek ekibi'}`;
      const item={id:`MSG-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,ticketId,senderRole:'admin',senderId:sender,message:answer,attachments:[],createdAt:new Date().toISOString()};
      if(pool){await pool.query('INSERT INTO support_messages (id,ticket_id,sender_role,sender_id,message,attachments,created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)',[item.id,ticketId,item.senderRole,item.senderId,item.message,'[]',item.createdAt]);await pool.query("UPDATE support_tickets SET status='open',updated_at=$1 WHERE id=$2",[item.createdAt,ticketId]);}
      else{const db=readDb();db.supportMessages=db.supportMessages||[];db.supportMessages.push(item);const row=(db.supportTickets||[]).find(x=>x.id===ticketId);if(row){row.status='open';row.updatedAt=item.createdAt;}writeDb(db);}
      await telegramCall(config.botToken,'sendMessage',{chat_id:message.chat.id,text:`Yanıt ${ticketId} konuşmasına eklendi.`});
    }
    return json(res,200,{ok:true});
  }
  if(String(req.url||'').startsWith('/api/'))await refreshTransactionExpiryThrottled();
  const requestPath=new URL(req.url,'http://localhost').pathname;
  const isStaffApi=requestPath==='/api/owner'||requestPath.startsWith('/api/owner/')||requestPath==='/api/admin'||requestPath.startsWith('/api/admin/');
  if(requestPath.startsWith('/api/')&&!isStaffApi&&!['/api/system/maintenance','/api/telegram/webhook'].includes(requestPath)&&!requestPath.startsWith('/api/partner/v1/')&&!requestPath.startsWith('/api/partner/sandbox/v1/')&&!(await getMemberPagesAccess()).enabled)return emptyNotFound(res);
  if(requestPath.startsWith('/api/partner/sandbox/v1/') || requestPath.startsWith('/api/owner/sandbox/partners')){
    const sandboxState=async()=>{if(pool){const r=await pool.query('SELECT content FROM site_content WHERE id=$1',['partner-sandbox-state']);return r.rows[0]?.content||{keys:[],transactions:[]};}return readDb().partnerSandboxState||{keys:[],transactions:[]};};
    const saveSandboxState=async state=>{if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['partner-sandbox-state',JSON.stringify(state)]);else{const db=readDb();db.partnerSandboxState=state;writeDb(db);}};
    const hashSandboxKey=value=>crypto.createHash('sha256').update(String(value||'')).digest('hex');
    if(requestPath==='/api/owner/sandbox/partners'&&req.method==='POST'){
      const owner=await ownerAuth(req);if(!owner)return json(res,401,{error:'unauthorized'});
      const b=await body(req);if(!(await verifyOwnerActionTotp(String(b.ownerTotpCode||''))))return json(res,401,{error:'invalid_2fa_code',message:'Sandbox anahtarı oluşturmak için Owner doğrulaması gerekli.'});const name=String(b.name||'').trim().slice(0,80);if(name.length<2)return json(res,400,{error:'partner_name_required'});
      const state=await sandboxState(),id='SBX-'+crypto.randomBytes(8).toString('hex').toUpperCase(),apiKey='ecpay_test_'+crypto.randomBytes(32).toString('hex');
      state.keys.push({id,name,keyHash:hashSandboxKey(apiKey),createdAt:new Date().toISOString(),active:true});
      await saveSandboxState(state);addAudit('sandbox_partner_key_created',name,{integrationId:id});
      return json(res,201,{ok:true,partner:{id,name,createdAt:state.keys[state.keys.length-1].createdAt},apiKey,message:'Anahtarı şimdi kopyalayın; tekrar gösterilmez.'});
    }
    if(requestPath==='/api/owner/sandbox/partners'&&req.method==='GET'){
      const owner=await ownerAuth(req);if(!owner)return json(res,401,{error:'unauthorized'});
      const state=await sandboxState();return json(res,200,{partners:state.keys.map(({keyHash,...x})=>x),transactions:state.transactions.length});
    }
    const revoke=requestPath.match(/^\/api\/owner\/sandbox\/partners\/([^/]+)\/revoke$/);
    if(revoke&&req.method==='POST'){
      const owner=await ownerAuth(req);if(!owner)return json(res,401,{error:'unauthorized'});const b=await body(req);if(!(await verifyOwnerActionTotp(String(b.ownerTotpCode||''))))return json(res,401,{error:'invalid_2fa_code',message:'Sandbox anahtarını iptal etmek için Owner doğrulaması gerekli.'});
      const state=await sandboxState(),key=state.keys.find(x=>x.id===revoke[1]);if(!key)return json(res,404,{error:'partner_not_found'});key.active=false;await saveSandboxState(state);return json(res,200,{ok:true});
    }
    if(requestPath.startsWith('/api/partner/sandbox/v1/')){
      const bearer=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'').trim(),state=await sandboxState(),partner=state.keys.find(x=>x.active&&constantTimeStringEqual(x.keyHash,hashSandboxKey(bearer)));
      if(!partner)return json(res,401,{error:'invalid_sandbox_credentials'});
      const createMatch=requestPath.match(/^\/api\/partner\/sandbox\/v1\/(deposits|withdrawals)$/);
      if(createMatch&&req.method==='POST'){
        const b=await body(req),reference=String(b.reference||'').trim().slice(0,120),amount=Number(b.amount),currency=String(b.currency||'TRY').toUpperCase();
        if(!reference||!Number.isFinite(amount)||amount<=0||amount>100000000||!['TRY','USDT'].includes(currency))return json(res,400,{error:'invalid_test_transaction'});
        if(state.transactions.some(x=>x.partnerId===partner.id&&x.reference===reference))return json(res,409,{error:'duplicate_reference'});
        if(state.transactions.filter(x=>x.partnerId===partner.id).length>=1000)return json(res,429,{error:'sandbox_partner_limit_reached',message:'Bu test partneri için sandbox kayıt sınırına ulaşıldı.'});
        const item={id:'TEST-'+crypto.randomBytes(8).toString('hex').toUpperCase(),partnerId:partner.id,reference,type:createMatch[1]==='deposits'?'deposit':'withdrawal',amount,currency,status:'pending',isSynthetic:true,createdAt:new Date().toISOString()};
        state.transactions.push(item);await saveSandboxState(state);
        return json(res,201,{ok:true,test:true,reference,status:item.status,type:item.type,amount,currency});
      }
      const statusMatch=requestPath.match(/^\/api\/partner\/sandbox\/v1\/transactions\/([^/]+)$/);
      if(statusMatch&&req.method==='GET'){
        const item=state.transactions.find(x=>x.partnerId===partner.id&&x.reference===decodeURIComponent(statusMatch[1]));
        if(!item)return json(res,404,{error:'test_transaction_not_found'});
        return json(res,200,{test:true,reference:item.reference,type:item.type,amount:item.amount,currency:item.currency,status:item.status,createdAt:item.createdAt});
      }
      return json(res,404,{error:'sandbox_route_not_found'});
    }
    return json(res,404,{error:'sandbox_route_not_found'});
  }
  if(requestPath.startsWith('/api/partner/v1/')){
    const integrations=async()=>{if(pool){const result=await pool.query('SELECT content FROM site_content WHERE id=$1',['partner-integrations']);return Array.isArray(result.rows[0]?.content)?result.rows[0].content:[];}return Array.isArray(readDb().partnerIntegrations)?readDb().partnerIntegrations:[];};
    const saveIntegrations=async items=>{if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['partner-integrations',JSON.stringify(items)]);else{const db=readDb();db.partnerIntegrations=items;writeDb(db);}};
    const tokenHash=value=>crypto.createHash('sha256').update(String(value||'')).digest('hex');
    const bearer=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'').trim(),allIntegrations=await integrations(),partner=allIntegrations.find(item=>item.status==='active'&&item.secretHash&&constantTimeStringEqual(item.secretHash,tokenHash(bearer)));
    if(requestPath==='/api/partner/v1/payment-sessions'&&req.method==='POST'){
      if(!partner)return json(res,401,{error:'invalid_partner_credentials'});
      const b=await body(req),reference=String(b.reference||'').trim().slice(0,120),firstName=String(b.firstName||'').trim().slice(0,80),lastName=String(b.lastName||'').trim().slice(0,80),network=String(partner.network||'').toUpperCase(),accounts=await getTeamAccounts(),configuredTeam=accounts.find(item=>item.id===partner.teamAccountId&&item.active!==false);
      if(!reference||firstName.length<2||lastName.length<2)return json(res,400,{error:'invalid_customer_or_reference',message:'Tekil referans, ad ve soyad zorunludur.'});
      if(!configuredTeam)return json(res,409,{error:'partner_team_unavailable',message:'Bu partnerin yönlendirileceği etkin ekip hesabı bulunamadı.'});
      const currency=configuredTeam.currency==='TRY'?'TRY':'USDT',min=Number(partner.minAmount||10),max=Number(partner.maxAmount||0);
      if(!isValidWalletNetwork(network)||(currency==='TRY'&&network!=='BANK')||(currency!=='TRY'&&network==='BANK'))return json(res,400,{error:'unsupported_payment_method',message:'Bu partner hesabı için seçilen ağ veya ödeme yöntemi desteklenmiyor.'});
      const existed=(await getPartnerPaymentSessions()).find(item=>item.integrationId===partner.id&&item.partnerReference===reference);if(existed)return json(res,409,{error:'duplicate_partner_reference',message:'Bu partner referansı daha önce kullanılmış. Mevcut ödeme oturumunun bağlantısını tekrar kullanın.',status:existed.status,reference});
      const amount=Number(b.amount??min);if(!Number.isFinite(amount)||amount<min||(max>0&&amount>max))return json(res,400,{error:'amount_out_of_range',message:`İlk tutar ${min} ${currency} alt sınırı${max>0?` ve ${max} ${currency} üst sınırı`:''} içinde olmalı.`});
      const now=new Date(),expiresAt=new Date(now.getTime()+30*60000).toISOString(),plainToken=crypto.randomBytes(32).toString('base64url'),session={id:`PPS-${crypto.randomBytes(10).toString('hex').toUpperCase()}`,tokenHash:tokenHash(plainToken),publicToken:plainToken,integrationId:partner.id,partnerReference:reference,customerFirstName:firstName,customerLastName:lastName,amount,currency,network,status:'created',createdAt:now.toISOString(),expiresAt};
      try{await savePartnerPaymentSession(session);}catch(error){if(error.code==='23505')return json(res,409,{error:'duplicate_partner_reference',message:'Bu partner referansı daha önce kullanılmış.'});throw error;}
      addAudit('partner_payment_session_created',partner.name,{integrationId:partner.id,reference,sessionId:session.id,amount,currency});const base=String(process.env.PUBLIC_BASE_URL||`https://${req.headers.host}`).replace(/\/+$/,'');return json(res,201,{ok:true,reference,checkoutUrl:`${base}/pay.html?session=${encodeURIComponent(plainToken)}`,expiresAt:session.expiresAt});
    }
    const checkoutMatch=requestPath.match(/^\/api\/partner\/v1\/checkout\/([A-Za-z0-9_-]{30,})$/);
    const amountMatch=requestPath.match(/^\/api\/partner\/v1\/checkout\/([A-Za-z0-9_-]{30,})\/amount$/);
    if(amountMatch&&req.method==='POST'){
      const hash=tokenHash(amountMatch[1]),b=await body(req),amount=Number(b.amount);let session=null,assignedWallet=null,team=null,blockedByCollateral=false,blockedByLimit=null;
      if(pool){const client=await pool.connect();try{await client.query('BEGIN');await client.query('SELECT pg_advisory_xact_lock($1)',[3912048]);const selected=await client.query('SELECT id,token_hash AS "tokenHash",integration_id AS "integrationId",partner_reference AS "partnerReference",customer_first_name AS "customerFirstName",customer_last_name AS "customerLastName",amount,currency,network,wallet_id AS "walletId",team_account_id AS "teamAccountId",status,created_at AS "createdAt",expires_at AS "expiresAt" FROM partner_payment_sessions WHERE token_hash=$1 FOR UPDATE',[hash]);session=selected.rows[0];if(!session||session.status!=='created'||new Date(session.expiresAt).getTime()<=Date.now()){await client.query('ROLLBACK');return json(res,409,{error:'payment_session_not_available',message:'Ödeme bağlantısının süresi dolmuş veya kullanılmış.'});}if(session.walletId){await client.query('ROLLBACK');return json(res,409,{error:'payment_amount_already_selected',message:'Ödeme tutarı ve cüzdan daha önce seçilmiş.'});}
        const integrationsResult=await client.query('SELECT content FROM site_content WHERE id=$1',['partner-integrations']),integration=(integrationsResult.rows[0]?.content||[]).find(x=>x.id===session.integrationId),min=Number(integration?.minAmount||10),max=Number(integration?.maxAmount||0);if(!integration||!Number.isFinite(amount)||amount<min||(max>0&&amount>max)){await client.query('ROLLBACK');return json(res,400,{error:'amount_out_of_range',message:`Tutar ${min} ${session.currency} alt sınırı${max>0?` ve ${max} ${session.currency} üst sınırı`:''} içinde olmalı.`});}
        const distribution=await getInvestmentDistributionSettings(client);if(!distribution.enabled){await client.query('ROLLBACK');return json(res,409,{error:'investment_distribution_disabled',message:'Şu anda yatırım talebi alınmıyor.'});}const accounts=await getTeamAccounts(),wallets=await getWalletAddresses({activeOnly:true}),transactions=await getTransactions(client),intents=await getDepositIntents(client),usage=investmentDistributionUsage(transactions,wallets,intents),globalLimit=investmentLimitError(distribution,usage,null,amount,session.currency,{preparing:true});if(globalLimit?.scope==='global'){await client.query('ROLLBACK');return json(res,409,{...globalLimit,message:investmentLimitMessage(globalLimit,session.currency)});}
        const choices=wallets.filter(w=>w.teamId&&w.network===session.network&&w.active!==false&&accounts.some(a=>a.id===w.teamId&&a.active!==false&&a.currency===session.currency&&!a.depositsPaused));const capacityByTeam=new Map();for(const w of choices){if(!capacityByTeam.has(w.teamId)){const cap=await getTeamInvestmentCapacity(client,w.teamId,null,session.currency);capacityByTeam.set(w.teamId,cap.available);}}
        applyPendingOverflowPriority(distribution,usage);const preferred=distribution.routingMode==='preferred'&&distribution.preferredTeamId?distribution.preferredTeamId:null;choices.sort((a,b)=>{if(preferred){const ap=a.teamId===preferred,bp=b.teamId===preferred;if(ap!==bp)return ap?-1:1;return Number(capacityByTeam.get(b.teamId)||0)-Number(capacityByTeam.get(a.teamId)||0);}const wa=Number(distribution.teamLimits?.[a.teamId]?.weight||1),wb=Number(distribution.teamLimits?.[b.teamId]?.weight||1),ua=usage.teams.get(String(a.teamId))?.dailyCount||0,ub=usage.teams.get(String(b.teamId))?.dailyCount||0,order=ua/wa-ub/wb;if(Math.abs(order)>1e-9)return order;return Number(b.useCount||0)-Number(a.useCount||0);});const locked=await client.query('SELECT id FROM wallet_addresses WHERE id=ANY($1::text[]) AND active AND NOT approval_pending FOR UPDATE SKIP LOCKED',[choices.map(w=>w.id)]),lockedIds=new Set(locked.rows.map(w=>w.id));
        for(const candidate of choices){if(!lockedIds.has(candidate.id))continue;const candidateTeam=accounts.find(x=>x.id===candidate.teamId);if(!candidateTeam)continue;const limit=investmentLimitError(distribution,usage,candidateTeam.id,amount,session.currency,{preparing:true});if(limit){blockedByLimit=blockedByLimit||limit;continue;}const exposure=await getTeamCollateralExposure(client,candidateTeam.id),total=Number(candidateTeam.collateralTotal||0),capacity=capacityByTeam.get(candidateTeam.id)||0,threshold=total*Number(candidateTeam.collateralPausePercent??80)/100;if(total<=0||exposure+amount>total+1e-8||amount>capacity+1e-8||candidateTeam.collateralPaused||candidateTeam.collateralAutoPause&&exposure>=threshold-1e-8){blockedByCollateral=true;continue;}if((candidate.minDepositAmount!=null&&amount<Number(candidate.minDepositAmount))||(candidate.maxDepositAmount!=null&&amount>Number(candidate.maxDepositAmount)))continue;assignedWallet=candidate;team=candidateTeam;break;}
        if(!assignedWallet){await client.query('ROLLBACK');return json(res,409,blockedByLimit?{...blockedByLimit,message:investmentLimitMessage(blockedByLimit,session.currency)}:{error:blockedByCollateral?'team_collateral_limit_exceeded':'wallet_unavailable',message:blockedByCollateral?'Bu tutarı güvenle karşılayacak teminatı ve kullanılabilir kapasitesi olan ekip yok. Hiçbir ekibin sınırı aşılmadı.':'Bu ödeme yöntemi için uygun aktif ekip cüzdanı bulunamadı.'});}
        session.amount=amount;session.walletId=assignedWallet.id;session.teamAccountId=assignedWallet.teamId;await client.query('UPDATE partner_payment_sessions SET amount=$2,wallet_id=$3,team_account_id=$4 WHERE id=$1',[session.id,amount,assignedWallet.id,assignedWallet.teamId]);await client.query('UPDATE wallet_addresses SET use_count=use_count+1,last_used_at=NOW(),updated_at=NOW() WHERE id=$1',[assignedWallet.id]);await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
      }else{const db=readDb();session=(db.partnerPaymentSessions||[]).find(x=>x.tokenHash===hash);if(!session||session.status!=='created'||new Date(session.expiresAt).getTime()<=Date.now())return json(res,409,{error:'payment_session_not_available',message:'Ödeme bağlantısının süresi dolmuş veya kullanılmış.'});if(session.walletId)return json(res,409,{error:'payment_amount_already_selected',message:'Ödeme tutarı ve cüzdan daha önce seçilmiş.'});const integration=(db.partnerIntegrations||[]).find(x=>x.id===session.integrationId),min=Number(integration?.minAmount||10),max=Number(integration?.maxAmount||0);if(!Number.isFinite(amount)||amount<min||(max>0&&amount>max))return json(res,400,{error:'amount_out_of_range',message:`Tutar ${min} ${session.currency} alt sınırı${max>0?` ve ${max} ${session.currency} üst sınırı`:''} içinde olmalı.`});const distribution=await getInvestmentDistributionSettings();if(!distribution.enabled)return json(res,409,{error:'investment_distribution_disabled',message:'Şu anda yatırım talebi alınmıyor.'});const accounts=await getTeamAccounts(),wallets=db.walletAddresses||[],transactions=db.transactions||[],intents=await getDepositIntents(),usage=investmentDistributionUsage(transactions,wallets,intents),globalLimit=investmentLimitError(distribution,usage,null,amount,session.currency,{preparing:true});if(globalLimit?.scope==='global')return json(res,409,{...globalLimit,message:investmentLimitMessage(globalLimit,session.currency)});const teamMap=new Map(accounts.map(x=>[x.id,x])),choices=wallets.filter(w=>w.teamId&&w.network===session.network&&w.active!==false&&teamMap.get(w.teamId)?.active!==false&&teamMap.get(w.teamId)?.currency===session.currency&&!teamMap.get(w.teamId)?.depositsPaused),remaining=new Map();for(const w of choices){if(remaining.has(w.teamId))continue;const metrics=teamCollateralMetrics(w.teamId,transactions,wallets,intents,db.teamCapacityAdjustments||[]);remaining.set(w.teamId,Math.max(0,Math.min(Number(teamMap.get(w.teamId)?.collateralTotal||0)-metrics.collateralExposure,metrics.investmentCapacityAvailableRaw)));}applyPendingOverflowPriority(distribution,usage);const preferred=distribution.routingMode==='preferred'&&distribution.preferredTeamId?distribution.preferredTeamId:null;choices.sort((a,b)=>{if(preferred){const ap=a.teamId===preferred,bp=b.teamId===preferred;if(ap!==bp)return ap?-1:1;return (remaining.get(b.teamId)||0)-(remaining.get(a.teamId)||0);}const wa=Number(distribution.teamLimits?.[a.teamId]?.weight||1),wb=Number(distribution.teamLimits?.[b.teamId]?.weight||1),ua=usage.teams.get(String(a.teamId))?.dailyCount||0,ub=usage.teams.get(String(b.teamId))?.dailyCount||0,order=ua/wa-ub/wb;if(Math.abs(order)>1e-9)return order;return (remaining.get(b.teamId)||0)-(remaining.get(a.teamId)||0);});for(const candidate of choices){const candidateTeam=teamMap.get(candidate.teamId),limit=investmentLimitError(distribution,usage,candidateTeam.id,amount,session.currency,{preparing:true});if(limit){blockedByLimit=blockedByLimit||limit;continue;}const metrics=teamCollateralMetrics(candidateTeam.id,transactions,wallets,intents,db.teamCapacityAdjustments||[]),total=Number(candidateTeam.collateralTotal||0),threshold=total*Number(candidateTeam.collateralPausePercent??80)/100;if(total<=0||metrics.collateralExposure+amount>total+1e-8||amount>metrics.investmentCapacityAvailableRaw+1e-8||candidateTeam.collateralPaused||candidateTeam.collateralAutoPause&&metrics.collateralExposure>=threshold-1e-8){blockedByCollateral=true;continue;}if((candidate.minDepositAmount!=null&&amount<Number(candidate.minDepositAmount))||(candidate.maxDepositAmount!=null&&amount>Number(candidate.maxDepositAmount)))continue;assignedWallet=candidate;team=candidateTeam;break;}if(!assignedWallet)return json(res,409,blockedByLimit?{...blockedByLimit,message:investmentLimitMessage(blockedByLimit,session.currency)}:{error:blockedByCollateral?'team_collateral_limit_exceeded':'wallet_unavailable',message:blockedByCollateral?'Bu tutarı güvenle karşılayacak teminatı ve kullanılabilir kapasitesi olan ekip yok. Hiçbir ekibin sınırı aşılmadı.':'Bu ödeme yöntemi için uygun aktif ekip cüzdanı bulunamadı.'});session.amount=amount;session.walletId=assignedWallet.id;session.teamAccountId=assignedWallet.teamId;assignedWallet.useCount=Number(assignedWallet.useCount||0)+1;assignedWallet.lastUsedAt=new Date().toISOString();writeDb(db);}
      const wallet=assignedWallet|| (await getWalletAddresses()).find(w=>w.id===session.walletId),integration=allIntegrations.find(x=>x.id===session.integrationId);return json(res,200,{ok:true,payment:publicPartnerPayment(session,wallet,integration)});
    }
    if(checkoutMatch&&req.method==='GET'){
      const hash=tokenHash(checkoutMatch[1]);let session;
      if(pool){const q=await pool.query('SELECT id,token_hash AS "tokenHash",integration_id AS "integrationId",partner_reference AS "partnerReference",customer_first_name AS "customerFirstName",customer_last_name AS "customerLastName",amount,currency,network,wallet_id AS "walletId",team_account_id AS "teamAccountId",status,tx_hash AS "txHash",created_at AS "createdAt",expires_at AS "expiresAt",submitted_at AS "submittedAt" FROM partner_payment_sessions WHERE token_hash=$1',[hash]);session=q.rows[0];}else session=(readDb().partnerPaymentSessions||[]).find(x=>x.tokenHash===hash);
      if(!session)return json(res,404,{error:'payment_session_not_found'});const wallet=session.walletId?(await getWalletAddresses()).find(x=>x.id===session.walletId):null,integration=allIntegrations.find(x=>x.id===session.integrationId);
      if (session.status==='created' && wallet?.approvalPending) return json(res,409,{error:'wallet_unavailable',message:'Ödeme hesabı incelemede. Yeni bir ödeme bağlantısı isteyin.'});
      return json(res,200,{payment:publicPartnerPayment(session,wallet,integration)});
    }
    if(checkoutMatch&&req.method==='POST'){
      const hash=tokenHash(checkoutMatch[1]),b=await body(req),txHash=String(b.txHash||'').trim();let known;
      if(pool){const q=await pool.query('SELECT network,wallet_id AS "walletId" FROM partner_payment_sessions WHERE token_hash=$1',[hash]);known=q.rows[0];}else known=(readDb().partnerPaymentSessions||[]).find(x=>x.tokenHash===hash);
      if(!known)return json(res,404,{error:'payment_session_not_found'});if(!known.walletId)return json(res,409,{error:'payment_amount_not_selected',message:'Önce ödeme sayfasında tutarınızı seçip size atanan cüzdanı görüntüleyin.'});if(known.network!=='BANK'&&txHash.length<16)return json(res,400,{error:'transaction_id_required',message:'Zincir işlem kimliği zorunludur.'});let session;
      if(pool){const result=await pool.query("UPDATE partner_payment_sessions SET status='pending',tx_hash=$2,submitted_at=NOW() WHERE token_hash=$1 AND status='created' AND EXISTS (SELECT 1 FROM wallet_addresses w WHERE w.id=partner_payment_sessions.wallet_id AND NOT w.approval_pending) AND expires_at>NOW() RETURNING id,token_hash AS \"tokenHash\",integration_id AS \"integrationId\",partner_reference AS \"partnerReference\",customer_first_name AS \"customerFirstName\",customer_last_name AS \"customerLastName\",amount,currency,network,wallet_id AS \"walletId\",team_account_id AS \"teamAccountId\",status,tx_hash AS \"txHash\",created_at AS \"createdAt\",expires_at AS \"expiresAt\",submitted_at AS \"submittedAt\"",[hash,txHash||null]);session=result.rows[0];}else{const db=readDb();session=(db.partnerPaymentSessions||[]).find(x=>x.tokenHash===hash&&x.status==='created'&&x.walletId&&(db.walletAddresses||[]).some(w=>w.id===x.walletId&&!w.approvalPending));if(session&&new Date(session.expiresAt).getTime()>Date.now()){session.txHash=txHash||null;session.status='pending';session.submittedAt=new Date().toISOString();writeDb(db);}else session=null;}
      if(!session)return json(res,409,{error:'payment_session_not_available',message:'Ödeme oturumu süresi dolmuş veya daha önce gönderilmiş.'});
      addAudit('partner_payment_submitted',session.integrationId,{sessionId:session.id,reference:session.partnerReference});return json(res,200,{ok:true,status:'pending',message:'Ödeme bilgisi incelemeye gönderildi.'});
    }
    const statusMatch=requestPath.match(/^\/api\/partner\/v1\/payment-sessions\/([^/]+)$/);
    if(statusMatch&&req.method==='GET'){
      if(!partner)return json(res,401,{error:'invalid_partner_credentials'});const reference=decodeURIComponent(statusMatch[1]),item=(await getPartnerPaymentSessions()).find(x=>x.integrationId===partner.id&&x.partnerReference===reference);if(!item)return json(res,404,{error:'payment_session_not_found'});const expired=item.status==='created'&&new Date(item.expiresAt).getTime()<=Date.now();return json(res,200,{reference:item.partnerReference,status:expired?'expired':item.status,amountSelected:!!item.walletId,decidedAt:item.decidedAt||null,rejectionReason:item.rejectionReason||null});
    }
    return json(res,404,{error:'partner_api_route_not_found'});
  }
  if(req.url==='/api/system/maintenance' && req.method==='GET') return json(res,200,{maintenance:await getMaintenance()});
  if(req.url==='/api/content' && req.method==='GET')return json(res,200,{items:(await getPublishedContent()).filter(x=>x.published)});

  if(req.url==='/api/owner/login' && req.method==='POST'){
    const b=await body(req),email=String(b.email||'').trim().toLowerCase(),password=String(b.password||''),code=String(b.code||'').trim();
    if(!ADMIN_EMAIL||!ADMIN_PASSWORD||!ADMIN_TOTP_SECRET)return json(res,503,{error:'owner_login_not_configured'});
    const throttleKeys=loginThrottleKeys(req,'owner',email),blocked=await rejectThrottledLogin(req,res,'owner',email);if(blocked)return blocked;
    if(!constantTimeStringEqual(email,ADMIN_EMAIL)||!constantTimeStringEqual(password,ADMIN_PASSWORD)){await recordLoginFailure(throttleKeys);addAudit('owner_login_failed',email||'unknown',{...requestAuditMeta(req),reason:'invalid_credentials'});return json(res,401,{error:'invalid_owner_credentials'});}
    if(!await consumeLoginTotp(ADMIN_TOTP_SECRET,'owner',code)){await recordLoginFailure(throttleKeys);addAudit('owner_login_failed',email,{...requestAuditMeta(req),reason:'invalid_2fa'});return json(res,401,{error:'invalid_2fa_code'});}
    await clearAccountLoginFailures(throttleKeys);
    await clearOwnerSessions();
    const t=token(),session={ownerId:'OWNER-001',email:ADMIN_EMAIL,role:'owner',expires:Date.now()+STAFF_TTL};await saveStaffSession(t,'owner',session);
    addAudit('owner_login',ADMIN_EMAIL,requestAuditMeta(req));
    return json(res,200,{ok:true,owner:{id:'OWNER-001',email:ADMIN_EMAIL,role:'owner'},expiresIn:STAFF_SESSION_TTL_SECONDS},{'Set-Cookie':sessionCookie(OWNER_COOKIE,t,STAFF_TTL)});
  }
  if((req.url==='/api/admin/login'||req.url==='/api/admin/support-login') && req.method==='POST'){
    const supportLogin=req.url==='/api/admin/support-login';
    const b=await body(req),email=String(b.email||'').trim().toLowerCase(),password=String(b.password||''),code=String(b.code||'').trim();
    const throttleKeys=loginThrottleKeys(req,'team',email),blocked=await rejectThrottledLogin(req,res,'team',email);if(blocked)return blocked;
    const account=(await getTeamAccounts()).find(item=>item.email.toLowerCase()===email);
    if(!account){await recordLoginFailure(throttleKeys);addAudit('team_login_failed',email||'unknown',{...requestAuditMeta(req),reason:'invalid_credentials'});return json(res,401,{error:'invalid_team_credentials'});}
    if(!(await verifyPasswordAsync(password,account.passwordHash))){await recordLoginFailure(throttleKeys);addAudit('team_login_failed',email||'unknown',{...requestAuditMeta(req),reason:'invalid_credentials'});return json(res,401,{error:'invalid_team_credentials'});}
    const accountRole=cleanTeamRole(account.accessRole);
    if(supportLogin&&accountRole!=='support_staff')return json(res,403,{error:'support_role_required'});
    if(!supportLogin&&accountRole==='support_staff')return json(res,403,{error:'support_login_required'});
    const credentialsOverlap=account.email.toLowerCase()===ADMIN_EMAIL.toLowerCase()||(ADMIN_PASSWORD&&verifyPassword(ADMIN_PASSWORD,account.passwordHash))||(account.totpSecret&&account.totpSecret===ADMIN_TOTP_SECRET);
    if(credentialsOverlap)return json(res,503,{error:'team_credentials_not_separate'});
    if(account.totpSecret&&!account.twoFactorEnabled)return json(res,403,{error:'team_2fa_setup_pending',message:'Ekip hesabının 2FA kurulumu tamamlanmamış. Yöneticinizle iletişime geçin.'});
    if(account.twoFactorEnabled&&(!account.totpSecret||!await consumeLoginTotp(account.totpSecret,`team:${account.id}`,code))){await recordLoginFailure(throttleKeys);addAudit('team_login_failed',email,{...requestAuditMeta(req),reason:'invalid_2fa'});return json(res,401,{error:'invalid_2fa_code'});}
    await clearAccountLoginFailures(throttleKeys);
    await clearTeamSessions(account.id);
    const accessRole=accountRole,role=accessRole==='support_staff'?'support_staff':'team_admin';
    const t=token(),session={adminId:account.id,email:account.email,role,active:account.active!==false,permissions:permissionsForTeamRole(accessRole,account.permissions),expires:Date.now()+STAFF_TTL};await saveStaffSession(t,'admin',session);
    addAudit('team_admin_login',account.email,requestAuditMeta(req));
    const loginCookie=supportLogin?SUPPORT_COOKIE:ADMIN_COOKIE;
    return json(res,200,{ok:true,admin:{id:account.id,email:account.email,role,accessRole,permissions:permissionsForTeamRole(accessRole,account.permissions)},expiresIn:STAFF_SESSION_TTL_SECONDS},{'Set-Cookie':sessionCookie(loginCookie,t,STAFF_TTL)});
  }
  if(req.url==='/api/admin/logout' && req.method==='POST'){
    const cookieName=adminSessionCookieName(req),c=parseCookies(req)[cookieName]||'';if(c)await deleteStaffSession(c,'admin');return json(res,200,{ok:true},{'Set-Cookie':clearCookie(cookieName)});
  }
  if(req.url==='/api/owner/logout' && req.method==='POST'){
    const c=parseCookies(req)[OWNER_COOKIE]||'';if(c)await deleteStaffSession(c,'owner');return json(res,200,{ok:true},{'Set-Cookie':clearCookie(OWNER_COOKIE)});
  }
  let owner=await ownerAuth(req);const teamAdmin=await adminAuth(req);
  const requestUrl=new URL(req.url,'http://localhost');
  if(requestUrl.pathname==='/api/owner/support/telegram'&&['GET','POST'].includes(req.method)){
    if(!owner)return json(res,teamAdmin?403:401,{error:teamAdmin?'owner_only':'unauthorized'});
    if(req.method==='GET'){const config=await getSupportTelegramConfig();return json(res,200,{telegram:publicSupportTelegramConfig(config)});}
    const b=await body(req),current=await getSupportTelegramConfig(),candidate=String(b.botToken||'').trim()||current.botToken||'';
    const chatIds=[...new Set(String(b.chatIds||'').split(/[\\s,;]+/).map(x=>x.trim()).filter(x=>/^-?\d{4,20}$/.test(x)))];
    if(candidate&&!/^\d{5,15}:[A-Za-z0-9_-]{20,}$/.test(candidate))return json(res,400,{error:'invalid_telegram_bot_token',message:'Telegram bot token biçimi geçersiz.'});
    if(candidate&&chatIds.length===0)return json(res,400,{error:'telegram_chat_id_required',message:'En az bir Telegram grup veya hesap Chat ID’si girin.'});
    const config={botToken:candidate,chatIds,webhookSecret:candidate?(current.webhookSecret||crypto.randomBytes(24).toString('hex')):'',updatedAt:new Date().toISOString()};
    await saveSupportTelegramConfig(config);let webhook={configured:false};
    if(candidate){
      try{const origin=process.env.PUBLIC_BASE_URL||`${req.headers['x-forwarded-proto']||'https'}://${req.headers['x-forwarded-host']||req.headers.host}`;await telegramCall(candidate,'setWebhook',{url:`${origin.replace(/\/$/,'')}/api/telegram/webhook`,secret_token:config.webhookSecret,allowed_updates:['message']});webhook={configured:true};}
      catch(error){console.error('Telegram webhook setup failed:',error.message);webhook={configured:false,error:'Telegram webhook kurulamadı. PUBLIC_BASE_URL ve bot erişimini kontrol edin.'};}
    }
    addAudit('support_telegram_updated',owner.email,{configured:!!candidate,chatCount:chatIds.length,webhookConfigured:webhook.configured});
    return json(res,200,{ok:true,telegram:publicSupportTelegramConfig(config),webhook});
  }
  const requestedPage=requestUrl.pathname;
  const supportHome=requestedPage==='/support/login.html';
  if (requestedPage==='/admin/support-login.html') return emptyNotFound(res);
  if ((req.method==='GET'||req.method==='HEAD') &&
      ['/support','/support/','/admin/support-teams.html'].includes(requestedPage)) {
    return redirect(res,'/support/login.html'+requestUrl.search);
  }
  if (supportHome && req.method!=='GET' && req.method!=='HEAD') return json(res,405,{error:'method_not_allowed'},{Allow:'GET, HEAD'});
  const pageRead=req.method==='GET'||(supportHome&&req.method==='HEAD');
  const showSupportDashboard=supportHome && teamAdmin?.role==='support_staff' && !requestUrl.searchParams.has('denied');
  const staticPath=showSupportDashboard?'/admin/support-teams.html':requestedPage;
  if(pageRead&&(supportHome||staticPath.startsWith('/admin/'))&&!owner){
    const panelMaintenance=(await getMaintenance()).panel||{};
    const maintenanceUntil=panelMaintenance.until?new Date(panelMaintenance.until).getTime():null;
    const maintenanceActive=!!panelMaintenance.enabled&&(maintenanceUntil===null||!Number.isFinite(maintenanceUntil)||maintenanceUntil>Date.now());
    if(maintenanceActive){const returnTo=req.url.startsWith('/')&&!req.url.startsWith('//')?req.url:staticPath;return redirect(res,`/maintenance.html?scope=panel&return=${encodeURIComponent(returnTo)}`);}
  }
  // Shared frontend assets are public, including when several staff sessions are open.
  if ((req.method==='GET'||req.method==='HEAD') && /^\/(?:admin|assets)\/[\w.-]+\.(?:js|css|svg|png|jpe?g|webp|woff2?)$/i.test(requestedPage)) {
    return sendFile(req,res);
  }
  if(req.method==='GET'&&!supportHome&&(staticPath==='/'||/\.html?$/i.test(staticPath))&&!staticPath.startsWith('/owner/')&&!staticPath.startsWith('/admin/')&&staticPath!=='/pay.html'&&!(await getMemberPagesAccess()).enabled)return emptyNotFound(res);
  if(pageRead&&staticPath.endsWith('.html')){
    if(staticPath.startsWith('/owner/')){
      if(owner&&staticPath==='/owner/login.html')return redirect(res,'/owner/dashboard.html');
      if(!owner&&staticPath!=='/owner/login.html')return redirect(res,'/owner/login.html?session=owner');
      if(owner&&staticPath==='/owner/withdrawal-pool.html'){
        const runId=new URL(req.url,'http://localhost').searchParams.get('testRunId');
        const params=new URLSearchParams({type:'withdrawal'});
        if(runId)params.set('testRunId',runId);
        return redirect(res,`/owner/requests.html?${params.toString()}`);
      }
    }
    if(staticPath.startsWith('/admin/')){
      if(teamAdmin?.role==='support_staff'&&['/admin/dashboard.html','/admin/login.html','/admin/team-dashboard.html'].includes(staticPath))return redirect(res,'/support/login.html');
      if(teamAdmin&&staticPath==='/admin/dashboard.html')return redirect(res,'/admin/team-dashboard.html');
      if(teamAdmin&&staticPath==='/admin/login.html')return redirect(res,'/admin/team-dashboard.html');
      if(teamAdmin&&staticPath==='/admin/settings.html')return redirect(res,'/admin/profile.html#security');
      if(!teamAdmin&&staticPath!=='/admin/login.html')return redirect(res,['/admin/support.html','/admin/support-history.html'].includes(staticPath)?'/support/login.html?denied=1':'/admin/login.html?session=team');
      if(teamAdmin&&/^\/admin\/(?:users?|members?|user-center|user-detail|audit)\.html$/.test(staticPath))return redirect(res,'/admin/team-dashboard.html?access=denied');
      if(teamAdmin){
      if(teamAdmin&&staticPath==='/admin/support.html'&&teamAdmin.role!=='support_staff')return redirect(res,'/admin/team-dashboard.html?access=denied');
      if(teamAdmin&&staticPath==='/admin/support-teams.html'&&teamAdmin.role!=='support_staff')return redirect(res,'/admin/team-dashboard.html?access=denied');
        const pagePermission={
        '/admin/requests.html':'transactions','/admin/withdrawal-pool.html':'transactions','/admin/history.html':'transactions','/admin/support-teams.html':'support','/admin/support-history.html':'support',
          '/admin/reports.html':'reports','/admin/reconciliation.html':'reports','/admin/wallet-addresses.html':'wallets','/admin/support.html':'support'
        }[staticPath];
        if(pagePermission&&!teamAdmin.permissions?.[pagePermission])return redirect(res,'/admin/team-dashboard.html?access=denied');
      if(!pagePermission&&!['/admin/login.html','/admin/team-dashboard.html','/admin/dashboard.html','/admin/profile.html','/admin/settings.html'].includes(staticPath))return redirect(res,teamAdmin.role==='support_staff'?'/support/login.html?access=denied':'/admin/team-dashboard.html?access=denied');
      }
      if(teamAdmin&&staticPath==='/admin/withdrawal-pool.html'){
        return redirect(res,'/admin/requests.html?type=withdrawal');
      }
    }
    return sendFile(req,res,supportHome?staticPath:undefined);
  }
  if(req.url==='/api/owner/me' && req.method==='GET'){
    if(!owner)return json(res,teamAdmin?403:401,{error:teamAdmin?'owner_only':'unauthorized'});return json(res,200,{owner:{id:owner.ownerId,email:owner.email,role:owner.role},securitySettings:await getOwnerSecuritySettings()},{'Set-Cookie':sessionCookie(OWNER_COOKIE,parseCookies(req)[OWNER_COOKIE],STAFF_TTL)});
  }
  if(new URL(req.url,'http://localhost').pathname==='/api/owner/integrations'&&['GET','POST'].includes(req.method)){
    if(!owner)return json(res,teamAdmin?403:401,{error:teamAdmin?'owner_only':'unauthorized'});
    const readIntegrations=async()=>{
      if(pool){const result=await pool.query('SELECT content FROM site_content WHERE id=$1',['partner-integrations']);return Array.isArray(result.rows[0]?.content)?result.rows[0].content:[];}
      return Array.isArray(readDb().partnerIntegrations)?readDb().partnerIntegrations:[];
    };
    const saveIntegrations=async items=>{
      if(pool)await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['partner-integrations',JSON.stringify(items)]);
      else{const db=readDb();db.partnerIntegrations=items;writeDb(db);}
    };
    const publicIntegration=item=>({id:item.id,name:item.name,website:item.website,webhookUrl:item.webhookUrl,teamAccountId:item.teamAccountId,teamName:item.teamName,minAmount:Number(item.minAmount||10),maxAmount:Number(item.maxAmount||0),network:item.network||null,keyPrefix:item.keyPrefix,status:item.status||'pending',createdAt:item.createdAt,updatedAt:item.updatedAt,lastRotatedAt:item.lastRotatedAt});
    if(req.method==='GET'){
      const [items,sessions,accounts]=await Promise.all([readIntegrations(),getPartnerPaymentSessions(),getTeamAccounts()]),teamById=new Map(accounts.map(account=>[String(account.id),account])),globalApprovedByCurrency=new Map();
      for(const session of sessions)if(session.status==='approved'){const currency=session.currency==='TRY'?'TRY':'USDT';globalApprovedByCurrency.set(currency,(globalApprovedByCurrency.get(currency)||0)+Number(session.amount||0));}
      const integrations=items.map(item=>{const currency=item.network==='BANK'?'TRY':'USDT',partnerSessions=sessions.filter(session=>String(session.integrationId||'')===String(item.id)),approved=partnerSessions.filter(session=>session.status==='approved'),open=partnerSessions.filter(session=>['created','pending'].includes(session.status)),approvedAmount=approved.reduce((sum,session)=>sum+Number(session.amount||0),0),openAmount=open.reduce((sum,session)=>sum+Number(session.amount||0),0),totalForCurrency=globalApprovedByCurrency.get(currency)||0,team=teamById.get(String(item.teamAccountId));return {...publicIntegration(item),currency,approvedInvestmentAmount:approvedAmount,openInvestmentAmount:openAmount,approvedInvestmentCount:approved.length,openInvestmentCount:open.length,approvedVolumeSharePercent:totalForCurrency?approvedAmount/totalForCurrency*100:0,teamCommissionPercent:Number(team?.commissionPercent??0)};});
      return json(res,200,{integrations});
    }
    const b=await body(req),code=String(b.ownerTotpCode||'').trim();
    if(!(await verifyOwnerActionTotp(code)))return json(res,401,{error:'invalid_2fa_code',message:'Bu güvenlik işlemi için geçerli Owner 2FA kodu gerekli.'});
    const items=await readIntegrations(),action=String(b.action||'create');
    if(action==='create'){
      const name=String(b.name||'').trim().slice(0,100),website=String(b.website||'').trim(),webhookUrl=String(b.webhookUrl||'').trim(),teamAccountId=String(b.teamAccountId||'').trim(),minAmount=Number(b.minAmount??10),maxAmount=Number(b.maxAmount??0),network=String(b.network||'').toUpperCase();
      if(name.length<2)return json(res,400,{error:'integration_name_required',message:'Entegrasyon adı en az 2 karakter olmalı.'});
      let parsedWebsite,parsedWebhook;
      try{parsedWebsite=new URL(website);if(parsedWebsite.protocol!=='https:')throw new Error();}catch(_){return json(res,400,{error:'invalid_integration_website',message:'Web sitesi https:// adresiyle başlamalı.'});}
      if(webhookUrl){try{parsedWebhook=new URL(webhookUrl);if(parsedWebhook.protocol!=='https:')throw new Error();}catch(_){return json(res,400,{error:'invalid_integration_webhook',message:'Webhook adresi https:// adresiyle başlamalı.'});}}
      const accounts=await getTeamAccounts(),team=teamAccountId?accounts.find(item=>item.id===teamAccountId&&item.active!==false):null;
      if(!team)return json(res,400,{error:'integration_team_required',message:'Etkin bir ekip hesabı seçin.'});
      if(!Number.isFinite(minAmount)||minAmount<=0||!Number.isFinite(maxAmount)||maxAmount<0||(maxAmount>0&&maxAmount<minAmount)||!isValidWalletNetwork(network)||(team.currency==='TRY'&&network!=='BANK')||(team.currency!=='TRY'&&network==='BANK'))return json(res,400,{error:'invalid_partner_payment_limits',message:'Alt/üst tutar sınırlarını, ekip para birimini ve ödeme ağını kontrol edin.'});
      if(items.length>=50)return json(res,400,{error:'integration_limit_reached',message:'En fazla 50 API entegrasyonu tanımlanabilir.'});
      const secret=`sp_live_${crypto.randomBytes(32).toString('base64url')}`,now=new Date().toISOString(),integration={id:`INT-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,name,website:parsedWebsite.origin,webhookUrl:parsedWebhook?.toString()||'',teamAccountId:team.id,teamName:team.displayName||team.id,minAmount,maxAmount,network,keyPrefix:secret.slice(0,18),secretHash:crypto.createHash('sha256').update(secret).digest('hex'),status:'active',createdAt:now,updatedAt:now,lastRotatedAt:now};
      items.unshift(integration);await saveIntegrations(items);addAudit('partner_integration_created',owner.email,{integrationId:integration.id,teamAccountId:team.id,website:integration.website});
      return json(res,201,{ok:true,integration:publicIntegration(integration),apiKey:secret,warning:'API anahtarı yalnızca bu kez gösterilir. Güvenli bir parola kasasına kaydedin.'});
    }
    const id=String(b.id||''),integration=items.find(item=>item.id===id);if(!integration)return json(res,404,{error:'integration_not_found'});
    if(action==='revoke'){integration.status='revoked';integration.updatedAt=new Date().toISOString();await saveIntegrations(items);addAudit('partner_integration_revoked',owner.email,{integrationId:id});return json(res,200,{ok:true,integration:publicIntegration(integration)});}
    if(action==='rotate'){
      if(!integration.network||!integration.teamAccountId||!Number(integration.minAmount))return json(res,409,{error:'integration_recreation_required',message:'Bu eski entegrasyonda ödeme ağı ve tutar aralığı tanımlı değil. Yeni ayarlarla yeni bir partner kaydı oluşturun.'});
      const secret=`sp_live_${crypto.randomBytes(32).toString('base64url')}`,now=new Date().toISOString();integration.secretHash=crypto.createHash('sha256').update(secret).digest('hex');integration.keyPrefix=secret.slice(0,18);integration.lastRotatedAt=now;integration.updatedAt=now;integration.status='active';await saveIntegrations(items);addAudit('partner_integration_key_rotated',owner.email,{integrationId:id});return json(res,200,{ok:true,integration:publicIntegration(integration),apiKey:secret,warning:'Yeni canlı anahtar yalnızca bu kez gösterilir.'});
    }
    return json(res,400,{error:'invalid_integration_action'});
  }
  if(new URL(req.url,'http://localhost').pathname==='/api/owner/partner-payment-sessions'&&['GET','POST'].includes(req.method)){
    if(!owner)return json(res,teamAdmin?403:401,{error:teamAdmin?'owner_only':'unauthorized'});
    if(req.method==='GET'){const [sessions,wallets,teams,integrations]=await Promise.all([getPartnerPaymentSessions(),getWalletAddresses(),getTeamAccounts(),pool?pool.query('SELECT content FROM site_content WHERE id=$1',['partner-integrations']).then(r=>Array.isArray(r.rows[0]?.content)?r.rows[0].content:[]):Promise.resolve(readDb().partnerIntegrations||[])]),walletMap=new Map(wallets.map(item=>[item.id,item])),teamMap=new Map(teams.map(item=>[item.id,item])),integrationMap=new Map(integrations.map(item=>[item.id,item]));return json(res,200,{payments:sessions.map(item=>({...publicPartnerPayment(item,walletMap.get(item.walletId)),integrationName:integrationMap.get(item.integrationId)?.name||item.integrationId,teamName:teamMap.get(item.teamAccountId)?.displayName||item.teamAccountId})).slice(0,300)});}
    const b=await body(req),id=String(b.id||''),action=String(b.action||''),session=(await getPartnerPaymentSessions()).find(item=>item.id===id);if(!session)return json(res,404,{error:'partner_payment_not_found'});if(!['approved','rejected'].includes(action))return json(res,400,{error:'invalid_partner_payment_action'});if(session.status!=='pending')return json(res,409,{error:'partner_payment_not_pending',message:'Yalnızca incelemedeki ödemeler sonuçlandırılabilir.'});if(!(await verifyOwnerActionTotp(String(b.ownerTotpCode||''))))return json(res,401,{error:'invalid_2fa_code',message:'Ödeme incelemesi için geçerli Owner doğrulaması gerekli.'});
    if(action==='approved'){
      if(session.network==='BANK'&&b.bankTransferVerified!==true)return json(res,400,{error:'bank_transfer_confirmation_required',message:'Banka hesabına gelen transferi kontrol edip onay kutusunu işaretleyin.'});
      if(session.network!=='BANK'){const wallet=(await getWalletAddresses()).find(item=>item.id===session.walletId),verification=await verifyUsdtTransfer({network:session.network,txHash:session.txHash,recipient:wallet?.address,amount:session.amount});if(verification.status!=='verified')return json(res,409,{error:'payment_transfer_not_verified',message:`Transfer doğrulanamadı (${verification.reason||verification.status}). Ödeme onaylanmadı.`});}
    }
    if(action==='approved'){const team=(await getTeamAccounts()).find(item=>String(item.id)===String(session.teamAccountId||''));session.teamCommissionPercent=team?Number(team.commissionPercent??3):0;}
    session.status=action;session.decidedAt=new Date().toISOString();session.decidedBy=owner.email;session.rejectionReason=action==='rejected'?String(b.reason||'').trim().slice(0,500)||null:null;await savePartnerPaymentSession(session);addAudit('partner_payment_'+action,owner.email,{sessionId:id,integrationId:session.integrationId,reference:session.partnerReference,amount:session.amount,currency:session.currency,teamCommissionPercent:session.teamCommissionPercent??null});return json(res,200,{ok:true,payment:publicPartnerPayment(session,(await getWalletAddresses()).find(item=>item.id===session.walletId))});
  }
  if(req.url==='/api/owner/security-settings'&&['GET','POST'].includes(req.method)){
    if(!owner)return json(res,teamAdmin?403:401,{error:teamAdmin?'owner_only':'unauthorized'});
    if(req.method==='GET')return json(res,200,{settings:await getOwnerSecuritySettings()});
    const b=await body(req);if(typeof b.requireActionTotp!=='boolean')return json(res,400,{error:'invalid_owner_security_settings'});
    const settings=await saveOwnerSecuritySettings(b);addAudit('owner_action_2fa_policy_updated',owner.email,{requireActionTotp:settings.requireActionTotp});
    return json(res,200,{ok:true,settings});
  }
  if(req.url==='/api/owner/team-company-visibility'&&['GET','POST'].includes(req.method)){
    if(!owner)return json(res,teamAdmin?403:401,{error:teamAdmin?'owner_only':'unauthorized'});
    if(req.method==='GET')return json(res,200,{settings:await getTeamCompanyVisibility()});
    const b=await body(req);if(typeof b.enabled!=='boolean')return json(res,400,{error:'invalid_team_company_visibility'});
    const settings=await saveTeamCompanyVisibility(b);addAudit('team_company_visibility_updated',owner.email,{enabled:settings.enabled});
    return json(res,200,{ok:true,settings});
  }
  if(new URL(req.url,'http://localhost').pathname==='/api/owner/member-pages-access'&&['GET','POST'].includes(req.method)){
    if(!owner)return json(res,teamAdmin?403:401,{error:teamAdmin?'owner_only':'unauthorized'});
    if(req.method==='GET')return json(res,200,{access:await getMemberPagesAccess()});
    const b=await body(req);if(typeof b.enabled!=='boolean')return json(res,400,{error:'invalid_member_pages_access',message:'Üye sayfaları erişim durumunu seçin.'});
    const access=await saveMemberPagesAccess(b.enabled);addAudit('member_pages_access_updated',owner.email,{enabled:access.enabled});
    return json(res,200,{ok:true,access});
  }
  if(req.url==='/api/owner/team-accounts' && req.method==='GET'){
    if(!owner)return json(res,teamAdmin?403:401,{error:teamAdmin?'owner_only':'unauthorized'});
    const accounts=await getTeamAccounts();
    const metrics=await getTeamMetrics(accounts);
    return json(res,200,{accounts:accounts.map(account=>publicTeamAccount(account,metrics.get(account.id))),configured:accounts.length>0});
  }
  if (requestUrl.pathname==='/api/owner/withdrawal-routing') {
    if (!owner) return json(res,teamAdmin?403:401,{error:'owner_only'});
    const currency=requestUrl.searchParams.get('currency');
    if (!['TRY','USDT'].includes(currency)) return json(res,400,{error:'invalid_currency'});
    const recipients=withdrawalRecipients(await getTeamAccounts(),currency);
    if (req.method==='GET') return json(res,200,{rule:await withdrawalRule(currency),recipients:recipients.map(a=>({id:a.id,name:a.displayName||a.email||a.id}))});
    if (req.method!=='POST') return json(res,405,{error:'method_not_allowed'},{Allow:'GET, POST'});
    const b=await body(req);
    if (!await verifyOwnerActionTotp(b.ownerTotpCode)) return json(res,401,{error:'invalid_2fa_code',message:'Yönetici doğrulama kodunu kontrol edin.'});
    let rule=null;
    if (b.enabled===true) {
      if (typeof b.minimum!=='number' || !Number.isFinite(b.minimum) || b.minimum<=0 || b.minimum>Number.MAX_SAFE_INTEGER) return json(res,400,{error:'invalid_threshold',message:'Sıfırdan büyük bir alt sınır girin.'});
      if (!recipients.some(a=>a.id===b.supportId)) return json(res,400,{error:'invalid_recipient',message:'Bu para biriminde etkin bir ödeme ekibi atanmış destek hesabı seçin.'});
      rule={minimum:b.minimum,supportId:b.supportId};
    } else if (b.enabled!==false) return json(res,400,{error:'invalid_rule'});
    if (pool) {
      await pool.query('INSERT INTO site_content (id,content,updated_at) VALUES ($1,$2::jsonb,NOW()) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content,updated_at=NOW()',['withdrawal-routing-'+currency,JSON.stringify(rule)]);
    } else {
      const db=readDb();
      db.withdrawalRouting={...db.withdrawalRouting,[currency]:rule};
      writeDb(db);
    }
    addAudit('withdrawal_routing_updated',owner.email,{currency,rule});
    return json(res,200,{ok:true,rule});
  }
  if(new URL(req.url,'http://localhost').pathname==='/api/owner/investment-distribution'&&['GET','POST'].includes(req.method)){
    if(!owner)return json(res,teamAdmin?403:401,{error:teamAdmin?'owner_only':'unauthorized'});
    if(req.method==='GET')return json(res,200,{settings:await getInvestmentDistributionSettings(),accounts:(await getTeamAccounts()).map(account=>({id:account.id,displayName:account.displayName||account.id,email:account.email,currency:account.currency,active:account.active!==false,depositsPaused:!!account.depositsPaused}))});
    const b=await body(req);if(!(await verifyOwnerActionTotp(String(b.ownerTotpCode||''))))return json(res,401,{error:'invalid_2fa_code',message:'Yatırım dağıtım kurallarını değiştirmek için Owner doğrulaması gerekli.'});
    try{const accounts=await getTeamAccounts(),settings=await saveInvestmentDistributionSettings(b,accounts.map(account=>account.id));addAudit('investment_distribution_settings_updated',owner.email,{enabled:settings.enabled,maxPerTransaction:settings.maxPerTransaction,maxDailyAmount:settings.maxDailyAmount,maxDailyCount:settings.maxDailyCount,maxPendingCount:settings.maxPendingCount,teamCount:Object.keys(settings.teamLimits).length});return json(res,200,{ok:true,settings});}
    catch(error){return json(res,400,{error:'invalid_investment_distribution',message:error.message||'Dağıtım ayarlarını kontrol edin.'});}
  }
  if(req.url==='/api/admin/team/self-disable'&&req.method==='POST'){
    if(!teamAdmin)return json(res,owner?403:401,{error:owner?'team_admin_only':'unauthorized'});
    const accounts=await getTeamAccounts(),account=accounts.find(item=>item.id===teamAdmin.adminId);
    if(!account)return json(res,404,{error:'team_account_not_found'});
    if(!account.allowSelfDisable)return json(res,403,{error:'self_disable_not_allowed'});
    const b=await body(req),requestedPause=typeof b.depositsPaused==='boolean'?b.depositsPaused:!account.depositsPaused;
    if(!requestedPause){
      if(account.active===false)return json(res,403,{error:'team_deposit_activation_owner_required',message:'Yönetici hesabı pasife aldı. Yatırım alımını yeniden açmak için lütfen yöneticinizle iletişime geçin.'});
      const metrics=(await getTeamMetrics([account])).get(account.id)||{},currency=account.currency==='TRY'?'TRY':'USDT',format=value=>Number(value||0).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:2}),remaining=Number(metrics.investmentCapacityAvailable||0),total=Number(account.collateralTotal||0),exposure=Number(metrics.collateralExposure||0),pauseLimit=total>0?total*(account.collateralAutoPause?Number(account.collateralPausePercent??80):100)/100:Infinity;
      if(remaining<=1e-8)return json(res,409,{error:'team_investment_capacity_insufficient',message:`Yatırım alımı açılamadı. Ödenmiş çek teminatından kalan kapasite ${format(remaining)} ${currency}; ödenmiş çek toplamı ${format(metrics.paidChecks)} ${currency}, onaylı yatırımlar ${format(metrics.investmentsReceived)} ${currency}, bekleyen yatırımlar ${format(metrics.pendingInvestments)} ${currency}. Aktif talepler de kapasiteyi kullanıyor olabilir. Yeni kapasite oluşturmak için çekim ödeyin veya mevcut talepleri kontrol edin.`,investmentCapacityAvailable:remaining,currency,paidChecks:Number(metrics.paidChecks||0),investmentsReceived:Number(metrics.investmentsReceived||0),pendingInvestments:Number(metrics.pendingInvestments||0)});
      if(total>0&&(account.collateralPaused||exposure>=pauseLimit-1e-8))return json(res,409,{error:'team_collateral_insufficient',message:`Yatırım alımı açılamadı: Teminatınızın kullanılabilir kısmı ${format(Math.max(0,total-exposure))} ${currency}. Teminat sınırını aşan talepleri sonuçlandırın veya yöneticinizden teminat tutarını artırmasını isteyin.`,collateralTotal:total,collateralExposure:exposure,currency});
    }
    const now=new Date().toISOString();
    if(pool){
      const updated=await pool.query('UPDATE team_accounts SET deposits_paused=$1,updated_at=$2 WHERE id=$3 AND allow_self_disable=TRUE AND ($1=TRUE OR active=TRUE) RETURNING active,deposits_paused AS "depositsPaused"',[requestedPause,now,account.id]);
      if(!updated.rows[0]){
        const current=await pool.query('SELECT active,allow_self_disable AS "allowSelfDisable" FROM team_accounts WHERE id=$1',[account.id]);
        if(!current.rows[0])return json(res,404,{error:'team_account_not_found'});
        if(!current.rows[0].allowSelfDisable)return json(res,403,{error:'self_disable_not_allowed',message:'Yatırım alımını değiştirme izniniz kapalı. Lütfen yöneticinizle iletişime geçin.'});
        return json(res,403,{error:'team_deposit_activation_owner_required',message:'Yönetici hesabı pasife aldı. Yatırım alımını yeniden açmak için lütfen yöneticinizle iletişime geçin.'});
      }
      account.active=updated.rows[0].active;account.depositsPaused=updated.rows[0].depositsPaused;account.updatedAt=now;
    }else{
      if(!requestedPause&&account.active===false)return json(res,403,{error:'team_deposit_activation_owner_required',message:'Yönetici hesabı pasife aldı. Yatırım alımını yeniden açmak için lütfen yöneticinizle iletişime geçin.'});
      account.depositsPaused=requestedPause;account.updatedAt=now;await saveTeamAccount(account);
    }
    addAudit(account.depositsPaused?'team_deposit_routing_paused':'team_deposit_routing_resumed',account.email,{teamAccountId:account.id});
    return json(res,200,{ok:true,depositsPaused:!!account.depositsPaused,active:account.active!==false,acceptingDeposits:account.active!==false&&!account.depositsPaused});
  }
  if(new URL(req.url,'http://localhost').pathname==='/api/admin/team/cash-adjustments'&&req.method==='GET'){
    if(!teamAdmin)return json(res,owner?403:401,{error:owner?'team_admin_only':'unauthorized'});
    const account=(await getTeamAccounts()).find(item=>item.id===teamAdmin.adminId);if(!account)return json(res,404,{error:'team_account_not_found'});
    const currency=account.currency==='TRY'?'TRY':'USDT',adjustments=(await getTeamCashAdjustments()).filter(item=>item.teamAccountId===account.id&&item.currency===currency).sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0)).slice(0,30);
    return json(res,200,{adjustments});
  }
  if(req.url==='/api/admin/me' && req.method==='GET'){
    if(!teamAdmin)return json(res,owner?403:401,{error:owner?'team_admin_only':'unauthorized'});const settings=(await getTeamAccounts()).find(account=>account.id===teamAdmin.adminId);if(!settings)return json(res,401,{error:'team_account_unavailable'});
     if(cleanTeamRole(settings.accessRole)==='support_staff'){const cookieName=adminSessionCookieName(req);return json(res,200,{admin:{id:settings.id,displayName:String(settings.displayName||'').trim()||'Destek Ekibi',email:settings.email,role:'support_staff',accessRole:'support_staff',permissions:permissionsForTeamRole('support_staff',settings.permissions)}},{'Set-Cookie':sessionCookie(cookieName,parseCookies(req)[cookieName],STAFF_TTL)});}
    const metrics=await getTeamMetrics([settings]),teamMetrics=metrics.get(teamAdmin.adminId)||{},companyVisibility=await getTeamCompanyVisibility(),exposure=Number(teamMetrics.collateralExposure||0),collateralTotal=Number(teamMetrics.collateralTotal??settings.collateralTotal??0),commissionPercent=Number(settings.commissionPercent??3),currency=settings.currency==='TRY'?'TRY':'USDT',collateralAutoPause=!!settings.collateralAutoPause,collateralPausePercent=Number(settings.collateralPausePercent??80),atPauseThreshold=collateralTotal>0&&exposure>=collateralTotal*(collateralAutoPause?collateralPausePercent:100)/100,collateralPaused=!!settings.collateralPaused||atPauseThreshold,depositsPaused=!!settings.depositsPaused,active=settings.active!==false,investmentCapacityPaused=Number(teamMetrics.investmentCapacityAvailable||0)<=0;return json(res,200,{admin:{id:teamAdmin.adminId,displayName:String(settings.displayName||'').trim()||teamAdmin.adminId,email:teamAdmin.email,role:'team_admin',accessRole:cleanTeamRole(settings.accessRole),currency,active,depositsPaused,acceptingDeposits:active&&!depositsPaused&&!collateralPaused&&!investmentCapacityPaused,investmentCapacityPaused,permissions:permissionsForTeamRole(settings.accessRole,teamAdmin.permissions),companyNameVisible:companyVisibility.enabled,showDepositCompanyName:true,showWithdrawalCompanyName:true,allowSelfDisable:!!settings.allowSelfDisable,allowTeamWalletLimitChanges:settings.allowTeamWalletLimitChanges!==false,collateralBalance:Number(settings.collateralBalance||0),collateralTotal,collateralExposure:exposure,collateralAvailable:Math.max(0,collateralTotal-exposure),paidChecks:Number(teamMetrics.paidChecks||0),investmentsReceived:Number(teamMetrics.investmentsReceived||0),pendingInvestments:Number(teamMetrics.pendingInvestments||0),repayments:Number(teamMetrics.repayments||0),investmentCapacityAvailable:Number(teamMetrics.investmentCapacityAvailable||0),cashBalance:Number(teamMetrics.cashBalance||0),manualCashAdjustment:Number(teamMetrics.manualCashAdjustment||0),commissionPercent,commissionEarned:Number(teamMetrics.commissionEarnedToday||0),commissionEarnedLifetime:Number(teamMetrics.commissionEarned||0),financeDate:financeDateKey(),collateralAutoPause,collateralPausePercent,collateralPaused}},{'Set-Cookie':sessionCookie(ADMIN_COOKIE,parseCookies(req)[ADMIN_COOKIE],STAFF_TTL)});
  }
  if(new URL(req.url,'http://localhost').pathname==='/api/admin/team/change-password'&&req.method==='POST'){
    if(!teamAdmin)return json(res,owner?403:401,{error:owner?'team_admin_only':'unauthorized'});
    const account=(await getTeamAccounts()).find(item=>item.id===teamAdmin.adminId);if(!account)return json(res,404,{error:'team_account_not_found'});
    const b=await body(req),currentPassword=String(b.currentPassword||''),newPassword=String(b.newPassword||'');
    if(!(await verifyPasswordAsync(currentPassword,account.passwordHash)))return json(res,401,{error:'current_password_invalid',message:'Mevcut şifre doğru değil.'});
    if(newPassword.length<12||newPassword.length>256)return json(res,400,{error:'invalid_team_password',message:'Yeni şifre 12–256 karakter arasında olmalı.'});
    if(newPassword===currentPassword||newPassword===ADMIN_PASSWORD)return json(res,400,{error:'weak_team_password',message:'Yeni şifre mevcut şifreden ve yönetici şifresinden farklı olmalı.'});
    const passwordHash=hashPassword(newPassword),now=new Date().toISOString();
    if(pool)await pool.query('UPDATE team_accounts SET password_hash=$1,updated_at=$2 WHERE id=$3',[passwordHash,now,account.id]);else{const db=readDb(),saved=(db.teamAccounts||[]).find(item=>item.id===account.id);if(!saved)return json(res,404,{error:'team_account_not_found'});saved.passwordHash=passwordHash;saved.updatedAt=now;writeDb(db);}
    await clearTeamSessions(account.id);addAudit('team_password_changed_by_team',account.email,{teamAccountId:account.id});
    return json(res,200,{ok:true,reauthenticationRequired:true,message:'Şifre değişti. Güvenlik için yeniden giriş yapın.'});
  }
  if(new URL(req.url,'http://localhost').pathname==='/api/admin/team/issues'&&req.method==='GET'){
    if(!teamAdmin)return json(res,owner?403:401,{error:owner?'team_admin_only':'unauthorized'});
    if(teamAdmin.role==='support_staff')return json(res,403,{error:'support_role_read_only'});
    const reports=pool?(await pool.query('SELECT id,subject,description,status,reply,replied_by AS "repliedBy",created_at AS "createdAt",updated_at AS "updatedAt" FROM team_issue_reports WHERE team_account_id=$1 ORDER BY created_at DESC LIMIT 30',[teamAdmin.adminId])).rows:(readDb().teamIssueReports||[]).filter(item=>item.teamAccountId===teamAdmin.adminId).sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt)).slice(0,30);
    return json(res,200,{reports:reports.map(item=>({...item,repliedBy:item.reply?'Yönetici':null}))});
  }
  if(new URL(req.url,'http://localhost').pathname==='/api/admin/team/issues'&&req.method==='POST'){
    if(!teamAdmin)return json(res,owner?403:401,{error:owner?'team_admin_only':'unauthorized'});
    if(teamAdmin.role==='support_staff')return json(res,403,{error:'support_role_read_only'});
    const account=(await getTeamAccounts()).find(item=>item.id===teamAdmin.adminId);if(!account)return json(res,404,{error:'team_account_not_found'});
    const b=await body(req,1900000),category=String(b.category||'Sorun bildirimi').trim().slice(0,100),description=String(b.description||'').trim().slice(0,12000),image=String(b.imageData||'');
    if(description.length<8)return json(res,400,{error:'issue_description_required',message:'Sorunu en az 8 karakterle açıklayın.'});
    let imageMime=null,imageName=null;
    if(image){const match=image.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);if(!match||image.length>1600000)return json(res,400,{error:'invalid_issue_image',message:'Ekran görüntüsü PNG, JPG veya WebP olmalı ve 1,2 MB sınırını aşmamalı.'});imageMime=match[1];imageName=String(b.imageName||'ekran-goruntusu').replace(/[^\w.\- ]/g,'').slice(0,120)||'ekran-goruntusu';}
    const now=new Date().toISOString(),id=`TIR-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,issue={id,teamAccountId:account.id,teamName:account.displayName||account.id,teamEmail:account.email,subject:`${category} · ${account.displayName||account.id}`,description,imageData:image||null,imageMime,imageName,status:'open',reply:null,repliedBy:null,createdAt:now,updatedAt:now};
    if(pool)await pool.query('INSERT INTO team_issue_reports (id,team_account_id,team_name,team_email,subject,description,image_data,image_mime,image_name,status,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[issue.id,issue.teamAccountId,issue.teamName,issue.teamEmail,issue.subject,issue.description,issue.imageData,issue.imageMime,issue.imageName,issue.status,now,now]);else{const db=readDb();db.teamIssueReports=db.teamIssueReports||[];db.teamIssueReports.unshift(issue);writeDb(db);}
    addAudit('team_issue_report_created',account.email,{teamAccountId:account.id,reportId:id,category,hasScreenshot:!!image});
    return json(res,201,{ok:true,report:{id,subject:issue.subject,createdAt:now},message:'Sorun bildirimi yönetici paneline gönderildi.'});
  }
  const requestedApiPath=new URL(req.url,'http://localhost').pathname;
  const ownerApiRequest=requestedApiPath==='/api/owner'||requestedApiPath.startsWith('/api/owner/');
  const teamApiRequest=requestedApiPath==='/api/admin'||requestedApiPath.startsWith('/api/admin/');
  if(ownerApiRequest&&!owner)return json(res,teamAdmin?403:401,{error:teamAdmin?'owner_only':'owner_unauthorized'});
  if(teamApiRequest&&!teamAdmin)return json(res,owner?403:401,{error:owner?'team_admin_only':'team_admin_unauthorized'});
  // Owner and team cookies can coexist in one browser; the API namespace chooses the active authority.
  if(teamApiRequest)owner=null;
  if(ownerApiRequest)req.url=req.url.replace(/^\/api\/owner(?=\/|$)/,'/api/admin');
  const admin=ownerApiRequest?owner:teamAdmin;
  const ownerSupportAssignmentMatch=requestedApiPath.match(/^\/api\/owner\/support\/tickets\/([^/]+)\/assignment$/);
  if(ownerSupportAssignmentMatch&&req.method==='POST'){
    if(!owner)return json(res,teamAdmin?403:401,{error:teamAdmin?'owner_only':'unauthorized'});
    const ticketId=decodeURIComponent(ownerSupportAssignmentMatch[1]),b=await body(req),requestedSupportId=String(b.supportId||'').trim()||null;
    const accounts=await getTeamAccounts(),target=requestedSupportId?accounts.find(item=>String(item.id)===requestedSupportId&&item.active!==false&&!item.deletedAt&&cleanTeamRole(item.accessRole)==='support_staff'):null;
    if(requestedSupportId&&!target)return json(res,400,{error:'invalid_support_account',message:'Seçilen etkin destek hesabı bulunamadı.'});
    const assignedSupportName=target?.displayName||target?.email||null;
    if(pool){const updated=await pool.query('UPDATE support_tickets SET assigned_support_id=$1,updated_at=NOW() WHERE id=$2 RETURNING id,assigned_support_id AS "assignedSupportId"',[requestedSupportId,ticketId]);if(!updated.rows[0])return json(res,404,{error:'ticket_not_found'});}
    else{const db=readDb(),ticket=(db.supportTickets||[]).find(item=>item.id===ticketId);if(!ticket)return json(res,404,{error:'ticket_not_found'});ticket.assignedSupportId=requestedSupportId;ticket.assignedSupportName=assignedSupportName;ticket.updatedAt=new Date().toISOString();writeDb(db);}
    addAudit('support_ticket_assigned',owner.email,{ticketId,assignedSupportId:requestedSupportId});
    return json(res,200,{ok:true,ticketId,assignedSupportId:requestedSupportId,assignedSupportName});
  }
  if(new URL(req.url,'http://localhost').pathname==='/api/admin/public-stats-display'&&['GET','POST'].includes(req.method)){
    if(!owner)return json(res,teamAdmin?403:401,{error:teamAdmin?'owner_only':'unauthorized'});
    if(req.method==='GET')return json(res,200,{settings:await getPublicStatsDisplay()});
    try{const settings=await savePublicStatsDisplay(await body(req));addAudit('public_stats_display_updated',owner.email,{enabled:settings.enabled,intervalSeconds:settings.intervalSeconds});return json(res,200,{ok:true,settings});}
    catch(error){return json(res,400,{error:'invalid_public_stats_display',message:error.message});}
  }
  const adminPath=new URL(req.url,'http://localhost').pathname;
  if(teamAdmin?.role==='support_staff'){
    const safeRead=req.method==='GET'&&(adminPath==='/api/admin/support/tickets'||adminPath==='/api/admin/support-history'||adminPath==='/api/admin/support/teams');
    const safeWrite=req.method==='POST'&&(adminPath==='/api/admin/logout'||adminPath==='/api/admin/team/change-password'||adminPath==='/api/admin/verify-2fa'||/^\/api\/admin\/support\/(?:team-issues|tickets)\/[^/]+\/messages$/.test(adminPath)||/^\/api\/admin\/support\/transactions\/[^/]+\/(?:approve-deposit-increase|return-deposit-increase|route-withdrawal)$/.test(adminPath)||/^\/api\/admin\/support\/teams\/[^/]+\/deposits$/.test(adminPath)||/^\/api\/admin\/support\/teams\/[^/]+\/wallets\/[^/]+$/.test(adminPath));
    if(!safeRead&&!safeWrite)return json(res,403,{error:'support_role_forbidden',message:'Destek ekibi yalnızca atanan ekipleri izleyebilir, Owner’ın verdiği kapsamlı yetki içindeki işlemleri yapabilir.'});
  }
  const adminQuery=new URL(req.url,'http://localhost');
  const requestedTestRunId=String(adminQuery.searchParams.get('testRunId')||'').trim()||null;
  const requestedTestRun=requestedTestRunId?await getSyntheticFinanceRun(requestedTestRunId):null;
  if(requestedTestRunId&&!requestedTestRun)return json(res,404,{error:'synthetic_run_not_found'});
  if(requestedTestRunId&&!owner&&(!teamAdmin||String(requestedTestRun.teamAccountId||'')!==String(teamAdmin.adminId)))return json(res,403,{error:'test_run_team_scope_denied'});
  const ownerOnlyAdminRequest=adminPath==='/api/admin/content'||adminPath==='/api/admin/maintenance'||adminPath==='/api/admin/request-limits'||adminPath==='/api/admin/deposit-settings'||adminPath==='/api/admin/member-pages-access'||adminPath.startsWith('/api/admin/synthetic-finance')||adminPath.startsWith('/api/admin/team-accounts')||adminPath.startsWith('/api/admin/audit')||adminPath.startsWith('/api/admin/user-center')||adminPath.startsWith('/api/admin/user/')||adminPath.startsWith('/api/admin/kyc')||(adminPath==='/api/admin/rates'&&req.method==='POST');
  if(teamAdmin&&!owner&&ownerOnlyAdminRequest)return json(res,403,{error:'owner_only'});
  if(teamAdmin&&!owner){const permission=teamPermissionForPath(adminPath);if(!teamAdmin.permissions?.[permission])return json(res,403,{error:'team_permission_denied',permission});}
  if(req.url==='/api/admin/verify-2fa' && req.method==='POST'){if(!admin)return json(res,401,{error:'unauthorized'});const b=await body(req),code=String(b.code||'').trim(),teamAccount=teamAdmin? (await getTeamAccounts()).find(account=>account.id===teamAdmin.adminId):null,valid=owner?await verifyOwnerActionTotp(code):!!teamAccount?.totpSecret&&/^\d{6}$/.test(code)&&verifyTotp(teamAccount.totpSecret,code);if(!valid)return json(res,401,{error:'invalid_2fa_code'});addAudit('admin_sensitive_change_verified',admin.email,{role:admin.role,totpRequired:owner?(await getOwnerSecuritySettings()).requireActionTotp:true});return json(res,200,{ok:true})}
  if(req.url==='/api/admin/content' && req.method==='GET'){if(!admin)return json(res,401,{error:'unauthorized'});return json(res,200,{items:await getPublishedContent()});}
  if(req.url==='/api/admin/content' && req.method==='POST'){if(!admin)return json(res,401,{error:'unauthorized'});const clean=await savePublishedContent((await body(req)).items);addAudit('published_content_updated',admin.email,{items:clean.length});return json(res,200,{ok:true,items:clean});}

  if(req.url==='/api/admin/maintenance' && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    return json(res,200,{maintenance:await getMaintenance()});
  }
  if(req.url==='/api/admin/maintenance' && req.method==='POST'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    const b=await body(req);
    const clean=(x,fallback)=>({enabled:!!x?.enabled,until:x?.until?new Date(x.until).toISOString():null,message:String(x?.message||fallback).trim().slice(0,240)});
    const next={site:clean(b.site,DEFAULT_MAINTENANCE.site.message),panel:clean(b.panel,DEFAULT_MAINTENANCE.panel.message)};
    await saveMaintenance(next); addAudit('maintenance_update',admin.email,{maintenance:next});
    return json(res,200,{ok:true,maintenance:next});
  }
  if(req.url==='/api/admin/request-limits'&&req.method==='GET')return json(res,200,{limits:await getRequestLimits()});
  if(req.url==='/api/admin/request-limits'&&req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    try{const limits=await saveRequestLimits(await body(req));addAudit('request_limits_updated',admin.email,{limits});return json(res,200,{ok:true,limits});}
    catch(error){return json(res,400,{error:'invalid_request_limits',message:error.message});}
  }
  if(adminPath==='/api/admin/deposit-settings'&&req.method==='GET'){
    if(!owner)return json(res,403,{error:'owner_only'});
    return json(res,200,{settings:await getDepositSettings()});
  }
  if(adminPath==='/api/admin/deposit-settings'&&req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const settings=await saveDepositSettings(await body(req));
    addAudit('deposit_settings_updated',owner.email,{requireTxId:settings.requireTxId,requireWithdrawalTxHash:settings.requireWithdrawalTxHash});
    return json(res,200,{ok:true,settings});
  }
  if(adminPath==='/api/admin/support-history'&&req.method==='GET'){
    if(!teamAdmin||teamAdmin.role!=='support_staff')return json(res,403,{error:'support_role_required'});
    const query=new URL(req.url,'http://localhost'),statusFilter=query.searchParams.get('status'),typeFilter=query.searchParams.get('type'),limit=Math.min(200,Math.max(1,Number(query.searchParams.get('limit')||100))),offset=Math.max(0,Number(query.searchParams.get('offset')||0)),allowedStatuses=new Set(['approved','rejected','auto-rejected']);
    if(statusFilter&&!allowedStatuses.has(statusFilter))return json(res,400,{error:'invalid_history_status'});
    const [all,users,accounts,wallets]=await Promise.all([getTransactions(),getUsers(),getTeamAccounts(),getWalletAddresses()]),userMap=new Map(users.map(user=>[String(user.id),user])),teamMap=new Map(accounts.map(account=>[String(account.id),account])),walletById=new Map(wallets.map(wallet=>[String(wallet.id),wallet])),supportAccount=accounts.find(account=>account.id===teamAdmin.adminId),assignedIds=new Set(permissionsForTeamRole('support_staff',supportAccount?.permissions).supportTeamIds.map(String));
    const rows=all.filter(tx=>{const id=String(tx.claimedByTeamId||tx.teamAccountId||transactionTeamId(tx,all,walletById)||'');return !tx.isSynthetic&&allowedStatuses.has(tx.status)&&assignedIds.has(id)&&(!statusFilter||tx.status===statusFilter)&&(!typeFilter||(['deposit','withdrawal'].includes(typeFilter)&&tx.type===typeFilter));}).sort((a,b)=>new Date(b.decisionAt||b.createdAt||0)-new Date(a.decisionAt||a.createdAt||0));
    const items=rows.slice(offset,offset+limit).map(tx=>{const user=userMap.get(String(tx.userId))||{},team=teamMap.get(String(tx.claimedByTeamId||tx.teamAccountId));return {id:tx.id,type:tx.type,amount:Number(tx.receivedAmount??tx.amount??0),currency:tx.currency||'USDT',network:tx.network||'',status:tx.status,createdAt:tx.createdAt,decisionAt:tx.decisionAt||null,rejectionReason:tx.rejectionReason||null,userId:tx.userId,memberName:[user.firstName,user.lastName].filter(Boolean).join(' ').trim()||user.username||tx.userId,username:user.username||'',teamName:team?.displayName||team?.email||'—'};});
    return json(res,200,{items,total:rows.length,limit,offset,readOnly:true});
  }
  const adminUrl=new URL(req.url,'http://localhost');
  if(adminUrl.pathname==='/api/admin/team-accounts'&&req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const b=await body(req),email=String(b.email||'').trim().toLowerCase(),password=String(b.password||''),displayName=String(b.displayName||'').trim();
    if(!(await verifyOwnerActionTotp(b.ownerTotpCode)))return json(res,401,{error:'invalid_2fa_code'});
    if(!validEmail(email))return json(res,400,{error:'invalid_team_email',message:'Geçerli bir ekip e-posta adresi girin.'});
    if(!displayName||displayName.length>80)return json(res,400,{error:'invalid_team_display_name',message:'Ekip adı 1–80 karakter olmalı.'});
    if(email===ADMIN_EMAIL.toLowerCase())return json(res,400,{error:'team_email_matches_owner',message:'Ekip hesabı e-postası yönetici hesabından farklı olmalı.'});
    if(password.length<12)return json(res,400,{error:'invalid_team_password',message:'Ekip hesabı parolası en az 12 karakter olmalı.'});
    if(password===ADMIN_PASSWORD)return json(res,400,{error:'team_password_matches_owner',message:'Güvenlik için ekip hesabına yönetici parolasından farklı bir parola belirleyin.'});
    const accessRole=cleanTeamRole(b.accessRole),controls=accessRole==='support_staff'?{currency:'USDT',walletLimit:0,collateralTotal:0,collateralBalance:0,commissionPercent:0,allowSelfDisable:false,allowTeamWalletLimitChanges:false,collateralAutoPause:false,collateralPausePercent:0}:readTeamControls(b,{},true);if(!controls)return json(res,400,{error:'invalid_team_settings',message:'Cüzdan sınırı, teminat ve otomatik duraklatma değerlerini kontrol edin.'});
    const accounts=await getTeamAccounts();if(accounts.some(account=>account.email.toLowerCase()===email))return json(res,409,{error:'team_email_in_use'});
    const supportTeamIds=accessRole==='support_staff'?supportTeamIdsFrom(b.supportTeamIds,accounts):[];
    if(supportTeamIds===null)return json(res,400,{error:'invalid_support_team_assignment',message:'Yalnızca etkin normal admin ekipleri destek hesabına atanabilir.'});
    if(accessRole==='support_staff'&&b.supportCanApproveDepositIncreases===true&&!supportTeamIds.length)return json(res,400,{error:'support_approval_requires_team',message:'İkinci onay yetkisi için önce en az bir admin ekip atayın.'});
    const suppliedSecret=String(b.totpSecret||'').replace(/[\s-]/g,'').replace(/=+$/,'').toUpperCase();
    if(suppliedSecret&&!/^[A-Z2-7]{16,64}$/.test(suppliedSecret))return json(res,400,{error:'invalid_team_totp_secret',message:'2FA anahtarı 16–64 karakter uzunluğunda Base32 olmalı (A–Z ve 2–7).'});
    const now=new Date().toISOString(),secret=suppliedSecret||null,account={id:`TEAM-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,displayName,email,passwordHash:hashPassword(password),totpSecret:secret,twoFactorEnabled:false,active:true,depositsPaused:false,accessRole,permissions:permissionsForTeamRole(accessRole,{...(b.permissions||DEFAULT_TEAM_PERMISSIONS),supportTeamIds,supportCanApproveDepositIncreases:accessRole==='support_staff'&&b.supportCanApproveDepositIncreases===true}),...controls,collateralPaused:false,createdAt:now,updatedAt:now};
    await saveTeamAccount(account);addAudit('team_account_created',admin.email,{teamAccountId:account.id,email:account.email,commissionPercent:account.commissionPercent});
    const label=encodeURIComponent(`EC PAYS:${account.email}`),issuer=encodeURIComponent('EC PAYS');
    return json(res,201,{ok:true,account:publicTeamAccount(account),...(secret?{twoFactorSetup:{secret,otpauthUrl:`otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`}}:{})});
  }
  const teamRepaymentMatch=adminUrl.pathname.match(/^\/api\/admin\/team-accounts\/([^/]+)\/repayment$/);
  if(teamRepaymentMatch&&req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const teamId=decodeURIComponent(teamRepaymentMatch[1]),b=await body(req),amount=managementNumber(b.amount),reason=String(b.reason||'Merkez kasaya fiilen alınan geri ödeme').trim().slice(0,240),code=String(b.ownerTotpCode||'');
    if(!Number.isFinite(amount)||amount<=0||amount>1e15)return json(res,400,{error:'invalid_repayment_amount',message:'Geçerli ve sıfırdan büyük geri ödeme tutarı girin.'});
    if(!(await verifyOwnerActionTotp(code)))return json(res,401,{error:'invalid_2fa_code'});
    const now=new Date().toISOString(),id=`TCR-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    if(pool){const client=await pool.connect();try{await client.query('BEGIN');const locked=await client.query('SELECT id FROM team_accounts WHERE id=$1 FOR UPDATE',[teamId]);if(!locked.rows.length){await client.query('ROLLBACK');return json(res,404,{error:'team_account_not_found'});}await client.query('INSERT INTO team_capacity_adjustments (id,team_account_id,amount,reason,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6)',[id,teamId,amount,reason,owner.email,now]);await client.query('COMMIT');}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}}
    else{const db=readDb();if(!(db.teamAccounts||[]).some(item=>item.id===teamId))return json(res,404,{error:'team_account_not_found'});db.teamCapacityAdjustments=db.teamCapacityAdjustments||[];db.teamCapacityAdjustments.push({id,teamAccountId:teamId,amount,reason,createdBy:owner.email,createdAt:now});writeDb(db);}
    addAudit('team_capacity_repayment_recorded',owner.email,{teamAccountId:teamId,amount,reason,adjustmentId:id});return json(res,201,{ok:true,repayment:{id,teamAccountId:teamId,amount,reason,createdBy:owner.email,createdAt:now}});
  }
  const teamAccountMatch=adminUrl.pathname.match(/^\/api\/admin\/team-accounts\/([^/]+)$/);
  if(teamAccountMatch&&req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const id=decodeURIComponent(teamAccountMatch[1]),b=await body(req),ownerCode=String(b.ownerTotpCode||''),action=String(b.action||'update');
    if(!(await verifyOwnerActionTotp(ownerCode)))return json(res,401,{error:'invalid_2fa_code'});
    const accounts=await getTeamAccounts(),index=accounts.findIndex(account=>account.id===id);if(index<0)return json(res,404,{error:'team_account_not_found'});
    const account={...accounts[index]},now=new Date().toISOString();
    if(action==='restore'){
      if(!account.deletedAt)return json(res,400,{error:'team_account_not_archived',message:'Ekip hesabı arşivlenmiş değil.'});
      account.deletedAt=null;account.active=true;account.depositsPaused=true;account.updatedAt=now;
      if(pool)await pool.query('UPDATE team_accounts SET deleted_at=NULL,active=TRUE,deposits_paused=TRUE,updated_at=$2 WHERE id=$1',[id,now]);else await saveTeamAccount(account);
      addAudit('team_account_restored',admin.email,{teamAccountId:id,email:account.email,depositRoutingPaused:true});return json(res,200,{ok:true,restored:true,account:publicTeamAccount(account),message:'Ekip hesabı geri yüklendi. Yeni yatırım yönlendirmesi güvenlik için duraklatılmış durumda.'});
    }
    if(action==='adjust_cash'){
      const amount=managementNumber(b.amount),currency=account.currency==='TRY'?'TRY':'USDT',requestedCurrency=String(b.currency||'').toUpperCase(),reason=String(b.reason||'').trim().slice(0,240),applyCommission=b.applyCommission===true,applyToInvestmentCapacity=b.applyToInvestmentCapacity===true,commissionPercent=applyCommission?Number(account.commissionPercent??3):0,commissionAmount=applyCommission?Number((Math.abs(Number(amount||0))*commissionPercent/100).toFixed(currency==='TRY'?2:8)):0,capacityAmount=applyToInvestmentCapacity?Number((Number(amount||0)-commissionAmount).toFixed(currency==='TRY'?2:8)):0;
      if(!Number.isFinite(amount)||amount===0||Math.abs(amount)>1e15)return json(res,400,{error:'invalid_cash_adjustment',message:'Sıfırdan farklı, geçerli bir kasa tutarı girin. Pozitif tutar ekler, negatif tutar çıkarır.'});
      if(requestedCurrency!==currency)return json(res,400,{error:'team_currency_mismatch',message:`Bu ekip kasası ${currency} para birimini kullanıyor.`});
      if(reason.length<4)return json(res,400,{error:'cash_adjustment_reason_required',message:'Kasa hareketi için en az 4 karakterlik açıklama girin.'});
      const now=new Date().toISOString(),adjustmentId=`TCA-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
      if(pool){const client=await pool.connect();try{await client.query('BEGIN');const locked=await client.query('SELECT id,collateral_total AS "collateralTotal" FROM team_accounts WHERE id=$1 FOR UPDATE',[id]);if(!locked.rows.length){await client.query('ROLLBACK');return json(res,404,{error:'team_account_not_found'});}if(capacityAmount<0){const [credit,exposure]=await Promise.all([client.query('SELECT COALESCE(SUM(capacity_amount),0) AS amount FROM team_cash_adjustments WHERE team_account_id=$1 AND currency=$2',[id,currency]),getTeamCollateralExposure(client,id)]);const nextLimit=Math.max(0,Number(locked.rows[0].collateralTotal||0)+Number(credit.rows[0]?.amount||0)+capacityAmount);if(nextLimit+1e-8<exposure){await client.query('ROLLBACK');return json(res,409,{error:'capacity_adjustment_below_exposure',message:'Bu azaltma mevcut açık yatırım ve rezervasyonların altına düşüyor. Önce açık işlemleri azaltın.'});}}await client.query('INSERT INTO team_cash_adjustments (id,team_account_id,amount,commission_amount,commission_percent,capacity_amount,currency,reason,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[adjustmentId,id,amount,commissionAmount,commissionPercent,capacityAmount,currency,reason,admin.email,now]);await client.query('COMMIT');}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}}
      else{const db=readDb();if(!(db.teamAccounts||[]).some(item=>item.id===id))return json(res,404,{error:'team_account_not_found'});db.teamCashAdjustments=db.teamCashAdjustments||[];if(capacityAmount<0){const exposure=teamCollateralMetrics(id,db.transactions||[],db.walletAddresses||[],db.depositIntents||[]).collateralExposure,currentCredit=(db.teamCashAdjustments||[]).filter(item=>item.teamAccountId===id&&item.currency===currency).reduce((sum,item)=>sum+Number(item.capacityAmount||0),0),nextLimit=Math.max(0,Number((db.teamAccounts||[]).find(item=>item.id===id)?.collateralTotal||0)+currentCredit+capacityAmount);if(nextLimit+1e-8<exposure)return json(res,409,{error:'capacity_adjustment_below_exposure',message:'Bu azaltma mevcut açık yatırım ve rezervasyonların altına düşüyor. Önce açık işlemleri azaltın.'});}db.teamCashAdjustments.push({id:adjustmentId,teamAccountId:id,amount,commissionAmount,commissionPercent,capacityAmount,currency,reason,createdBy:admin.email,createdAt:now});writeDb(db);}
      addAudit('team_cash_balance_adjusted',admin.email,{teamAccountId:id,teamEmail:account.email,amount,commissionAmount,commissionPercent,applyCommission,capacityAmount,applyToInvestmentCapacity,currency,reason,adjustmentId});
      const updatedMetrics=(await getTeamMetrics([account])).get(id)||{};
      return json(res,200,{ok:true,adjustment:{id:adjustmentId,teamAccountId:id,amount,commissionAmount,commissionPercent,capacityAmount,currency,reason,createdBy:admin.email,createdAt:now},cashBalance:Number(updatedMetrics.cashBalance||0),investmentCapacityAvailable:Number(updatedMetrics.investmentCapacityAvailable||0)});
    }
    if(action==='delete'){
      const transactions=await getTransactions(),wallets=await getWalletAddresses(),history=transactions.some(item=>item.teamAccountId===id||item.claimedByTeamId===id)||wallets.some(item=>item.teamId===id);
      let linkedHistory=history;
      if(pool){const refs=await pool.query('SELECT (SELECT COUNT(*) FROM team_capacity_adjustments WHERE team_account_id=$1) AS adjustments,(SELECT COUNT(*) FROM team_cash_adjustments WHERE team_account_id=$1) AS cash_adjustments,(SELECT COUNT(*) FROM team_issue_reports WHERE team_account_id=$1) AS issue_reports,(SELECT COUNT(*) FROM synthetic_finance_runs WHERE team_account_id=$1) AS test_runs',[id]);linkedHistory=linkedHistory||Number(refs.rows[0]?.adjustments||0)>0||Number(refs.rows[0]?.cash_adjustments||0)>0||Number(refs.rows[0]?.issue_reports||0)>0||Number(refs.rows[0]?.test_runs||0)>0;}
      else{const db=readDb();linkedHistory=linkedHistory||(db.teamCapacityAdjustments||[]).some(item=>item.teamAccountId===id)||(db.teamCashAdjustments||[]).some(item=>item.teamAccountId===id)||(db.teamIssueReports||[]).some(item=>item.teamAccountId===id)||(db.syntheticFinanceRuns||[]).some(item=>item.teamAccountId===id);}
      await clearTeamSessions(id);
      if(linkedHistory){account.active=false;account.depositsPaused=true;account.deletedAt=now;account.updatedAt=now;if(pool)await pool.query('UPDATE team_accounts SET active=FALSE,deposits_paused=TRUE,deleted_at=$2,updated_at=$2 WHERE id=$1',[id,now]);else await saveTeamAccount(account);addAudit('team_account_archived',admin.email,{teamAccountId:id,email:account.email,historyPreserved:true});return json(res,200,{ok:true,deleted:true,archived:true,message:'Ekip hesabı listeden kaldırıldı; işlem geçmişi ve kasa hareketleri korundu.'});}
      if(pool)await pool.query('DELETE FROM team_accounts WHERE id=$1',[id]);else{const db=readDb();db.teamAccounts=(db.teamAccounts||[]).filter(item=>item.id!==id);writeDb(db);}
      addAudit('team_account_deleted',admin.email,{teamAccountId:id,email:account.email});return json(res,200,{ok:true,deleted:true,message:'Ekip hesabı silindi.'});
    }
    if(action==='set_wallet_limit_permission'){
      if(typeof b.enabled!=='boolean')return json(res,400,{error:'invalid_wallet_limit_permission'});
      const previous=account.allowTeamWalletLimitChanges!==false;account.allowTeamWalletLimitChanges=b.enabled;account.updatedAt=now;await saveTeamAccount(account);
      addAudit('team_wallet_limit_permission_updated',admin.email,{teamAccountId:id,teamEmail:account.email,previous,enabled:account.allowTeamWalletLimitChanges});
      return json(res,200,{ok:true,account:publicTeamAccount(account)});
    }
    if(action==='set_chain_verification'){
      if(typeof b.enabled!=='boolean')return json(res,400,{error:'invalid_chain_verification_setting'});
      const previousRequired=account.requireChainVerification!==false;account.requireChainVerification=b.enabled;account.updatedAt=now;await saveTeamAccount(account);
      addAudit('team_chain_verification_policy_updated',admin.email,{teamAccountId:id,teamEmail:account.email,previousRequired,required:account.requireChainVerification});
      return json(res,200,{ok:true,account:publicTeamAccount(account)});
    }
    if(action==='begin_2fa'){
      const wasEnabled=!!account.twoFactorEnabled;account.totpSecret=base32Encode(crypto.randomBytes(20));account.twoFactorEnabled=false;account.updatedAt=now;await saveTeamAccount(account);await clearTeamSessions(id);addAudit('team_account_2fa_reset_started',admin.email,{teamAccountId:id,teamEmail:account.email,previouslyEnabled:wasEnabled,sessionsCleared:true});
      const label=encodeURIComponent(`EC PAYS:${account.email}`),issuer=encodeURIComponent('EC PAYS');
      return json(res,200,{ok:true,account:publicTeamAccount(account),secret:account.totpSecret,otpauthUrl:`otpauth://totp/${label}?secret=${account.totpSecret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`});
    }
    if(action==='verify_2fa'){
      const code=String(b.teamTotpCode||'');if(!account.totpSecret||!/^\d{6}$/.test(code)||!verifyTotp(account.totpSecret,code))return json(res,400,{error:'invalid_team_2fa_code'});
      account.twoFactorEnabled=true;account.updatedAt=now;await saveTeamAccount(account);await clearTeamSessions(id);addAudit('team_account_2fa_enabled',admin.email,{teamAccountId:id});
      return json(res,200,{ok:true,account:publicTeamAccount(account)});
    }
    if(action==='disable_2fa'){
      account.twoFactorEnabled=false;account.totpSecret=null;account.updatedAt=now;await saveTeamAccount(account);await clearTeamSessions(id);addAudit('team_account_2fa_disabled',admin.email,{teamAccountId:id});
      return json(res,200,{ok:true,account:publicTeamAccount(account)});
    }
    if(action!=='update')return json(res,400,{error:'unknown_team_account_action'});
    if(b.email!==undefined){const email=String(b.email||'').trim().toLowerCase();if(!validEmail(email)||email===ADMIN_EMAIL.toLowerCase())return json(res,400,{error:'invalid_team_email'});if(accounts.some(item=>item.id!==id&&item.email.toLowerCase()===email))return json(res,409,{error:'team_email_in_use'});account.email=email;}
    if(b.displayName!==undefined){const displayName=String(b.displayName||'').trim();if(!displayName||displayName.length>80)return json(res,400,{error:'invalid_team_display_name',message:'Ekip adı 1–80 karakter olmalı.'});account.displayName=displayName;}
    if(b.password!==undefined&&String(b.password)){const password=String(b.password);if(password.length<12||password===ADMIN_PASSWORD)return json(res,400,{error:'invalid_team_password'});account.passwordHash=hashPassword(password);}
    if(b.currency!==undefined&&String(b.currency).toUpperCase()!==(account.currency==='TRY'?'TRY':'USDT')){
      const assignedWallets=await getWalletAddresses(),accountTransactions=await getTransactions();
      if(assignedWallets.some(wallet=>wallet.teamId===id)||accountTransactions.some(transaction=>transaction.teamAccountId===id||transaction.claimedByTeamId===id)||(await getTeamCashAdjustments()).some(item=>item.teamAccountId===id))return json(res,409,{error:'team_currency_in_use',message:'Bu ekipte işlem, atanmış cüzdan veya kasa hareketi bulunduğu için para birimi değiştirilemez.'});
    }
    let twoFactorSetup=null;
    if(b.totpSecret!==undefined&&String(b.totpSecret).trim()){
      const suppliedSecret=String(b.totpSecret).replace(/[\s-]/g,'').replace(/=+$/,'').toUpperCase();
      if(!/^[A-Z2-7]{16,64}$/.test(suppliedSecret))return json(res,400,{error:'invalid_team_totp_secret',message:'2FA anahtarı 16–64 karakter uzunluğunda Base32 olmalı (A–Z ve 2–7).'});
      account.totpSecret=suppliedSecret;account.twoFactorEnabled=false;twoFactorSetup=suppliedSecret;
    }
    const wasCollateralPaused=!!account.collateralPaused,previousCommissionPercent=Number(account.commissionPercent??3),controls=readTeamControls(b,account);if(!controls)return json(res,400,{error:'invalid_team_settings',message:'Cüzdan sınırı, komisyon, teminat ve otomatik duraklatma değerlerini kontrol edin.'});Object.assign(account,controls);
    if(b.active!==undefined){account.active=!!b.active;if(account.active)account.depositsPaused=false;}
    const teamMetrics=teamCollateralMetrics(id,await getTransactions(),await getWalletAddresses(),await getDepositIntents(),[],financeDateKey(),previousCommissionPercent),currentExposure=teamMetrics.collateralExposure,threshold=Number(account.collateralTotal||0)*Number(account.collateralPausePercent??80)/100;
    if(Number(account.collateralTotal||0)>0&&currentExposure>Number(account.collateralTotal)+1e-8)return json(res,409,{error:'team_collateral_below_exposure',message:'Teminat tutarı mevcut ekip kullanımından düşük olamaz.'});
    if(account.collateralAutoPause&&account.collateralTotal>0&&currentExposure>=threshold-1e-8)account.collateralPaused=true;
    else if(wasCollateralPaused)account.collateralPaused=false;
    let supportAccessChanged=false;
    if(cleanTeamRole(account.accessRole)==='support_staff'){
      const previousIds=permissionsForTeamRole('support_staff',account.permissions).supportTeamIds,ids=supportTeamIdsFrom(b.supportTeamIds===undefined?previousIds:b.supportTeamIds,accounts);
      if(ids===null)return json(res,400,{error:'invalid_support_team_assignment',message:'Yalnızca etkin normal admin ekipleri destek hesabına atanabilir.'});
      const requestedApproval=b.supportCanApproveDepositIncreases===undefined?permissionsForTeamRole('support_staff',account.permissions).supportCanApproveDepositIncreases:b.supportCanApproveDepositIncreases;
      if(typeof requestedApproval!=='boolean')return json(res,400,{error:'invalid_support_approval_permission'});
      if(requestedApproval&&!ids.length)return json(res,400,{error:'support_approval_requires_team',message:'İkinci onay yetkisi için önce en az bir admin ekip atayın.'});
      account.permissions=permissionsForTeamRole('support_staff',{supportTeamIds:ids,supportCanApproveDepositIncreases:requestedApproval});
      supportAccessChanged=JSON.stringify(previousIds)!==JSON.stringify(ids)||requestedApproval!==permissionsForTeamRole('support_staff',accounts[index].permissions).supportCanApproveDepositIncreases;
    }else if(b.permissions!==undefined)account.permissions=cleanTeamPermissions(b.permissions);
    if(previousCommissionPercent!==Number(account.commissionPercent??3)){
      if(pool){
        await pool.query(`UPDATE transactions t SET team_commission_percent=COALESCE((SELECT (a.meta->>'commissionPercent')::numeric FROM audit_logs a WHERE a.action IN ('team_account_updated','team_account_created') AND a.meta->>'teamAccountId'=$2 AND a.created_at<=COALESCE(t.decision_at,t.created_at) AND (a.meta->>'commissionPercent') ~ '^[0-9]+([.][0-9]+)?$' ORDER BY a.created_at DESC LIMIT 1),$1) WHERE t.type='deposit' AND t.status='approved' AND t.is_synthetic=FALSE AND COALESCE(t.team_account_id,(SELECT team_id FROM wallet_addresses WHERE id=t.wallet_id))=$2`,[previousCommissionPercent,id]);
        await pool.query(`UPDATE partner_payment_sessions p SET team_commission_percent=COALESCE((SELECT (a.meta->>'commissionPercent')::numeric FROM audit_logs a WHERE a.action IN ('team_account_updated','team_account_created') AND a.meta->>'teamAccountId'=$2 AND a.created_at<=COALESCE(p.decided_at,p.created_at) AND (a.meta->>'commissionPercent') ~ '^[0-9]+([.][0-9]+)?$' ORDER BY a.created_at DESC LIMIT 1),$1) WHERE p.team_account_id=$2 AND p.status='approved'`,[previousCommissionPercent,id]);
      }else{
        const db=readDb(),walletById=new Map((db.walletAddresses||[]).map(wallet=>[String(wallet.id),wallet]));
        const historicalRate=(at)=>{const cutoff=new Date(at||0).getTime(),entry=(db.auditLog||[]).filter(log=>['team_account_updated','team_account_created'].includes(log.action)&&String(log.meta?.teamAccountId||'')===String(id)&&Number.isFinite(Number(log.meta?.commissionPercent))&&new Date(log.createdAt||0).getTime()<=cutoff).sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0))[0];return entry?Number(entry.meta.commissionPercent):previousCommissionPercent;};
        for(const tx of db.transactions||[])if(tx.type==='deposit'&&tx.status==='approved'&&!tx.isSynthetic&&String(tx.teamAccountId||walletById.get(String(tx.walletId))?.teamId||'')===String(id))tx.teamCommissionPercent=historicalRate(tx.decisionAt||tx.createdAt);
        for(const item of db.partnerPaymentSessions||[])if(item.status==='approved'&&String(item.teamAccountId||'')===String(id))item.teamCommissionPercent=historicalRate(item.decidedAt||item.createdAt);
        writeDb(db);
      }
    }
    account.updatedAt=now;await saveTeamAccount(account);if(b.email!==undefined||!!b.password||b.permissions!==undefined||twoFactorSetup||supportAccessChanged)await clearTeamSessions(id);addAudit('team_account_updated',admin.email,{teamAccountId:id,emailChanged:b.email!==undefined,passwordChanged:!!b.password,twoFactorSecretChanged:!!twoFactorSetup,twoFactorEnabled:account.twoFactorEnabled,active:account.active,depositsPaused:account.depositsPaused,permissions:account.permissions,walletLimit:account.walletLimit,collateralExposure:currentExposure,commissionPercent:account.commissionPercent});
    const label=encodeURIComponent(`EC PAYS:${account.email}`),issuer=encodeURIComponent('EC PAYS');
    return json(res,200,{ok:true,account:publicTeamAccount(account,teamMetrics),...(twoFactorSetup?{twoFactorSetup:{secret:twoFactorSetup,otpauthUrl:`otpauth://totp/${label}?secret=${twoFactorSetup}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`}}:{})});
  }
  if(adminUrl.pathname==='/api/admin/synthetic-finance/status' && req.method==='GET'){
    if(!owner)return json(res,403,{error:'owner_only'});
    return json(res,200,{enabled:SYNTHETIC_FINANCE_SEED_ENABLED});
  }
  if(adminUrl.pathname==='/api/admin/synthetic-finance/eligible-users' && req.method==='GET'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const users=await getUsers(),transactions=await getTransactions(),ledger=await getLedger();
    const eligible=users.filter(user=>user.role==='user'&&!user.isSynthetic&&!user.testRunId&&Number(user.balance||0)===0&&Number(user.referralEarnings||0)===0&&!transactions.some(tx=>tx.userId===user.id)&&!ledger.some(entry=>entry.userId===user.id));
    return json(res,200,{enabled:SYNTHETIC_FINANCE_SEED_ENABLED,users:eligible.map(user=>({id:user.id,firstName:user.firstName,lastName:user.lastName,email:user.email,createdAt:user.createdAt,isTestAccount:!!user.isTestAccount}))});
  }
  if(adminUrl.pathname==='/api/admin/synthetic-finance/mark-test-user' && req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    if(!SYNTHETIC_FINANCE_SEED_ENABLED)return json(res,503,{error:'synthetic_seed_disabled',message:'Test hesabı işaretleme için SYNTHETIC_FINANCE_SEED_ENABLED=true ayarı açılmalı.'});
    const b=await body(req),targetUserId=String(b.targetUserId||'').trim(),confirmedEmail=String(b.confirmedEmail||'').trim().toLowerCase(),confirmText=String(b.confirmText||'').trim(),code=String(b.totpCode||'').trim();
    if(!targetUserId||confirmText!==`TEST ${targetUserId}`)return json(res,400,{error:'test_user_confirmation_required'});
    if(!(await verifyOwnerActionTotp(code)))return json(res,401,{error:'invalid_2fa_code'});
    if(pool){
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        const result=await client.query('SELECT id,email,role,balance,referral_earnings AS "referralEarnings",is_test_account AS "isTestAccount",is_synthetic AS "isSynthetic",test_run_id AS "testRunId" FROM users WHERE id=$1 FOR UPDATE',[targetUserId]);
        const user=result.rows[0];
        if(!user||user.email.toLowerCase()!==confirmedEmail||user.role!=='user'){await client.query('ROLLBACK');return json(res,404,{error:'test_user_not_found'});}
        if(user.isTestAccount){await client.query('ROLLBACK');return json(res,409,{error:'test_user_already_marked'});}
        if(user.isSynthetic||user.testRunId||Number(user.balance||0)!==0||Number(user.referralEarnings||0)!==0){await client.query('ROLLBACK');return json(res,409,{error:'test_user_not_empty'});}
        const existing=await client.query('SELECT 1 FROM transactions WHERE user_id=$1 LIMIT 1',[targetUserId]);
        if(existing.rows.length){await client.query('ROLLBACK');return json(res,409,{error:'test_user_not_empty'});}
        const existingLedger=await client.query('SELECT 1 FROM ledger_entries WHERE user_id=$1 LIMIT 1',[targetUserId]);
        if(existingLedger.rows.length){await client.query('ROLLBACK');return json(res,409,{error:'test_user_not_empty'});}
        await client.query('UPDATE users SET is_test_account=TRUE WHERE id=$1',[targetUserId]);
        await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    }else{
      const db=readDb(),user=(db.users||[]).find(item=>String(item.id)===targetUserId);
      if(!user||String(user.email||'').toLowerCase()!==confirmedEmail||user.role!=='user')return json(res,404,{error:'test_user_not_found'});
      if(user.isTestAccount)return json(res,409,{error:'test_user_already_marked'});
      if(user.isSynthetic||user.testRunId||Number(user.balance||0)!==0||Number(user.referralEarnings||0)!==0||(db.transactions||[]).some(tx=>String(tx.userId)===targetUserId)||(db.ledger||[]).some(entry=>String(entry.userId)===targetUserId))return json(res,409,{error:'test_user_not_empty'});
      user.isTestAccount=true;writeDb(db);
    }
    addAudit('synthetic_test_user_marked',admin.email,{targetUserId});
    return json(res,200,{ok:true,targetUserId,isTestAccount:true,productionExcluded:true});
  }
  if(adminUrl.pathname==='/api/admin/synthetic-finance/runs' && req.method==='GET'){
    if(!owner)return json(res,403,{error:'owner_only'});
    if(pool){const result=await pool.query('SELECT r.id,r.target_user_id AS "targetUserId",r.team_account_id AS "teamAccountId",ta.email AS "teamEmail",r.created_at AS "createdAt",r.start_date AS "startDate",r.end_date AS "endDate",r.member_count AS "memberCount",r.transaction_count AS "transactionCount",r.commission_rate AS "commissionRate",u.first_name AS "firstName",u.last_name AS "lastName",u.email FROM synthetic_finance_runs r JOIN users u ON u.id=r.target_user_id LEFT JOIN team_accounts ta ON ta.id=r.team_account_id ORDER BY r.created_at DESC');return json(res,200,{runs:result.rows});}
    const db=readDb(),runs=(db.syntheticFinanceRuns||[]).map(run=>{const user=(db.users||[]).find(x=>x.id===run.targetUserId)||{},team=(db.teamAccounts||[]).find(x=>x.id===run.teamAccountId)||{};return {...run,firstName:user.firstName,lastName:user.lastName,email:user.email,teamEmail:team.email||null};});
    return json(res,200,{runs:runs.sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt))});
  }
  if(adminUrl.pathname==='/api/admin/synthetic-finance/seed' && req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    if(!SYNTHETIC_FINANCE_SEED_ENABLED)return json(res,503,{error:'synthetic_seed_disabled',message:'Seed işlemi için SYNTHETIC_FINANCE_SEED_ENABLED=true ayarı açılmalı.'});
    const b=await body(req),teamAccountId=String(b.teamAccountId||'').trim(),confirmedEmail=String(b.confirmedEmail||'').trim().toLowerCase(),confirmText=String(b.confirmText||'').trim(),code=String(b.totpCode||'').trim();
    if(!teamAccountId||confirmText!==`TEST ${teamAccountId}`)return json(res,400,{error:'test_team_confirmation_required'});
    if(!(await verifyOwnerActionTotp(code)))return json(res,401,{error:'invalid_2fa_code'});
    const existingUsers=await getUsers(),teamAccount=(await getTeamAccounts()).find(account=>String(account.id)===teamAccountId);
    if(!teamAccount||String(teamAccount.email||'').toLowerCase()!==confirmedEmail)return json(res,404,{error:'test_team_not_found'});
    if(!/batman/i.test(String(teamAccount.email||'')))return json(res,400,{error:'batman_test_team_required',message:'Bu test çalıştırması yalnızca Batman ekip hesabına bağlanabilir.'});

    const today=new Date();today.setUTCHours(0,0,0,0);
    const start=new Date(today.getTime()-89*86400000),startDate=utcDateKey(start),endDate=utcDateKey(today);
    const runId=`SYN-${Date.now()}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    const shortRun=runId.replace(/[^a-z0-9]/gi,'').slice(-8).toLowerCase();
    const rootIdentity=makeSyntheticIdentity({runId,index:0,excludedNames:existingUsers.map(user=>`${user.firstName||''} ${user.lastName||''}`.trim())});
    const usedUsernames=new Set(existingUsers.map(user=>String(user.username||'').toLowerCase()).filter(Boolean));
    const rootUser={id:makeUserId(existingUsers),...rootIdentity,username:makeSyntheticUsername(rootIdentity.firstName,rootIdentity.lastName,usedUsernames),email:`test.${shortRun}@example.invalid`,phone:`+990000${crypto.randomInt(1000000000,9999999999)}`,passwordHash:hashPassword(crypto.randomBytes(32).toString('hex')),role:'user',balance:0,referralEarnings:0,referralCode:`SYN-${shortRun.toUpperCase()}-ROOT`,referredBy:null,twoFactorEnabled:false,phoneVerified:false,emailVerified:false,createdAt:new Date(start.getTime()-86400000).toISOString(),isTestAccount:true,isSynthetic:true,testRunId:runId};
    const members=makeSyntheticMembers({runId,targetUser:rootUser,startDate,existingUsers,existingUsernames:usedUsernames,count:149});
    const idUsers=[...existingUsers,rootUser];
    for(const member of members.slice(1)){member.id=makeUserId(idUsers);member.passwordHash=hashPassword(crypto.randomBytes(32).toString('hex'));idUsers.push(member);}
    const transactions=makeSyntheticTransactions({runId,users:members,startDate,days:90,teamAccountId});
    if(!transactions.length||transactions.some(item=>Number(item.transaction.amount)<=0||Number(item.transaction.amount)>2000||!['deposit','withdrawal'].includes(item.transaction.type)||item.transaction.teamAccountId!==teamAccountId))return json(res,500,{error:'synthetic_fixture_invalid'});
    const createdAt=new Date().toISOString();
    const run={id:runId,targetUserId:rootUser.id,teamAccountId,createdAt,startDate,endDate,memberCount:members.length,transactionCount:transactions.length,commissionRate:Number(teamAccount.commissionPercent??SYNTHETIC_TEST_COMMISSION_RATE*100)/100};
    const actor=`synthetic-fixture:${runId}`;
    if(pool){
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        const currentTeam=await client.query('SELECT email FROM team_accounts WHERE id=$1 FOR UPDATE',[teamAccountId]);
        if(!currentTeam.rows[0]||String(currentTeam.rows[0].email).toLowerCase()!==confirmedEmail||!/batman/i.test(String(currentTeam.rows[0].email||''))){await client.query('ROLLBACK');return json(res,409,{error:'test_team_changed'});}
        await insertUser(rootUser,client);
        for(const member of members.slice(1))await insertUser(member,client);
        await client.query('INSERT INTO synthetic_finance_runs (id,target_user_id,team_account_id,created_at,start_date,end_date,member_count,transaction_count,commission_rate) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',[run.id,run.targetUserId,run.teamAccountId,run.createdAt,run.startDate,run.endDate,run.memberCount,run.transactionCount,run.commissionRate]);
        for(const item of transactions){
          await insertTransaction(item.transaction,client);
          if(item.decision)await applyTransactionDecision({tx:item.transaction,decision:item.decision.status,approvedAmount:item.decision.approvedAmount,actor,decisionAt:item.decision.decisionAt,client});
        }
        await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    }else{
      const db=readDb(),currentTeam=(db.teamAccounts||[]).find(account=>String(account.id)===teamAccountId);
      if(!currentTeam||String(currentTeam.email||'').toLowerCase()!==confirmedEmail||!/batman/i.test(String(currentTeam.email||'')))return json(res,409,{error:'test_team_changed'});
      db.transactions=db.transactions||[];db.ledger=db.ledger||[];db.syntheticFinanceRuns=db.syntheticFinanceRuns||[];
      db.users.push(...members);db.syntheticFinanceRuns.push(run);
      for(const item of transactions){db.transactions.unshift(item.transaction);if(item.decision)await applyTransactionDecision({tx:item.transaction,decision:item.decision.status,approvedAmount:item.decision.approvedAmount,actor,decisionAt:item.decision.decisionAt,dbState:db});}
      writeDb(db);
    }
    addAudit('synthetic_finance_seed',admin.email,{runId,teamAccountId,memberCount:members.length,transactionCount:transactions.length,startDate,endDate});
    return json(res,201,{ok:true,run,reportUrl:`/owner/reports.html?testRunId=${encodeURIComponent(runId)}`,reconciliationUrl:`/owner/reconciliation.html?testRunId=${encodeURIComponent(runId)}`});
  }
  if(adminUrl.pathname==='/api/admin/synthetic-finance/runs/delete' && req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const b=await body(req),runId=String(b.runId||'').trim(),confirmText=String(b.confirmText||'').trim(),code=String(b.totpCode||'').trim();
    if(!runId||confirmText!==`SİL ${runId}`)return json(res,400,{error:'test_run_delete_confirmation_required'});
    if(!(await verifyOwnerActionTotp(code)))return json(res,401,{error:'invalid_2fa_code'});
    const run=await getSyntheticFinanceRun(runId);if(!run)return json(res,404,{error:'synthetic_run_not_found'});
    if(pool){const client=await pool.connect();try{await client.query('BEGIN');const locked=await client.query('SELECT id FROM synthetic_finance_runs WHERE id=$1 FOR UPDATE',[runId]);if(!locked.rows.length){await client.query('ROLLBACK');return json(res,404,{error:'synthetic_run_not_found'});}await client.query('DELETE FROM ledger_entries WHERE test_run_id=$1',[runId]);await client.query('DELETE FROM transactions WHERE test_run_id=$1',[runId]);await client.query('DELETE FROM synthetic_finance_runs WHERE id=$1',[runId]);await client.query('DELETE FROM users WHERE test_run_id=$1',[runId]);await client.query('COMMIT');}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}}
    else{const db=readDb();db.ledger=(db.ledger||[]).filter(entry=>entry.testRunId!==runId);db.transactions=(db.transactions||[]).filter(tx=>tx.testRunId!==runId);db.syntheticFinanceRuns=(db.syntheticFinanceRuns||[]).filter(item=>item.id!==runId);db.users=(db.users||[]).filter(user=>user.testRunId!==runId);writeDb(db);}
    addAudit('synthetic_finance_run_deleted',admin.email,{runId,teamAccountId:run.teamAccountId,memberCount:run.memberCount,transactionCount:run.transactionCount});
    return json(res,200,{ok:true,runId,deleted:true});
  }
  if(adminUrl.pathname==='/api/admin/finance/reconciliation' && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    const testRunId=String(adminUrl.searchParams.get('testRunId')||'').trim()||null;
    const defaults=defaultFinanceRange();
    const startDate=adminUrl.searchParams.get('startDate')||defaults.startDate,endDate=adminUrl.searchParams.get('endDate')||defaults.endDate;
    if(!validDateKey(startDate)||!validDateKey(endDate)||startDate>endDate)return json(res,400,{error:'invalid_date_range'});
    const span=(new Date(`${endDate}T00:00:00Z`)-new Date(`${startDate}T00:00:00Z`))/86400000+1;
    if(span>366)return json(res,400,{error:'date_range_too_large'});
    const run=testRunId?await getSyntheticFinanceRun(testRunId):null;
    if(testRunId&&!run)return json(res,404,{error:'synthetic_run_not_found'});
    const allFinanceTransactions=await getTransactions();let financeTransactions=allFinanceTransactions,commissionRate=run?Number(run.commissionRate):0,commissionEnabled=!!run,commissionPercent=commissionRate*100,lifetimeSettlement=null,commissionByTeam=null,teamForTransaction=()=>null,cashAdjustments=[];
    const requestedCurrency=adminUrl.searchParams.get('currency'),requestedTeamId=String(adminUrl.searchParams.get('teamId')||'').trim();
    if(requestedCurrency&&!['USDT','TRY'].includes(requestedCurrency))return json(res,400,{error:'invalid_currency',message:'Para birimi USDT veya TRY olmalı.'});
    if(requestedTeamId&&(!owner||testRunId))return json(res,403,{error:'owner_only',message:'Ekip filtresi yalnızca Owner raporlarında kullanılabilir.'});
    if(owner&&!testRunId&&requestedCurrency)financeTransactions=financeTransactions.filter(tx=>(tx.currency||'USDT')===requestedCurrency);
    if(teamAdmin&&!owner&&!testRunId){
      const accounts=await getTeamAccounts(),account=accounts.find(item=>item.id===teamAdmin.adminId),wallets=await getWalletAddresses(),walletById=new Map(wallets.map(wallet=>[wallet.id,wallet]));
      financeTransactions=financeTransactions.filter(tx=>transactionTeamId(tx,financeTransactions,walletById)===teamAdmin.adminId&&(tx.currency||'USDT')===(account?.currency==='TRY'?'TRY':'USDT'));
      cashAdjustments=(await getTeamCashAdjustments()).filter(item=>item.teamAccountId===teamAdmin.adminId&&item.currency===(account?.currency==='TRY'?'TRY':'USDT'));
      commissionPercent=Number(account?.commissionPercent??3);commissionRate=commissionPercent/100;commissionEnabled=!!account;
      const lifetimeCashAdjustment=cashAdjustments.reduce((sum,item)=>sum+Number(item.amount||0),0),manualCommissionAdjustment=cashAdjustments.reduce((sum,item)=>sum+Number(item.commissionAmount||0),0);
      lifetimeSettlement=calculateSettlement(financeTransactions,{commissionRate,manualCashAdjustment:lifetimeCashAdjustment,manualCommissionAdjustment});
    }else if(owner&&!testRunId){
      const accounts=await getTeamAccounts(),wallets=await getWalletAddresses(),walletById=new Map(wallets.map(wallet=>[wallet.id,wallet])),teamByTransaction=new Map(allFinanceTransactions.map(tx=>[tx.id,transactionTeamId(tx,allFinanceTransactions,walletById)]));
      cashAdjustments=(await getTeamCashAdjustments()).filter(item=>accounts.some(account=>account.id===item.teamAccountId&&(!requestedTeamId||account.id===requestedTeamId)&&(!requestedCurrency||item.currency===requestedCurrency)));
      if(requestedTeamId){
        const account=accounts.find(item=>String(item.id)===requestedTeamId);if(!account)return json(res,404,{error:'team_not_found',message:'Seçilen ekip hesabı bulunamadı.'});
        if(requestedCurrency&&requestedCurrency!==(account.currency==='TRY'?'TRY':'USDT'))return json(res,400,{error:'team_currency_mismatch',message:'Seçilen ekip hesabının para birimi farklı.'});
        financeTransactions=financeTransactions.filter(tx=>teamByTransaction.get(tx.id)===requestedTeamId);
        commissionPercent=Number(account.commissionPercent??3);commissionRate=commissionPercent/100;commissionEnabled=true;teamForTransaction=()=>requestedTeamId;
        const teamAdjustments=cashAdjustments.filter(item=>item.teamAccountId===requestedTeamId),lifetimeCashAdjustment=teamAdjustments.reduce((sum,item)=>sum+Number(item.amount||0),0),manualCommissionAdjustment=teamAdjustments.reduce((sum,item)=>sum+Number(item.commissionAmount||0),0);
        lifetimeSettlement=calculateSettlement(financeTransactions,{commissionRate,manualCashAdjustment:lifetimeCashAdjustment,manualCommissionAdjustment});
      }else{
        commissionByTeam=new Map(accounts.map(account=>[account.id,Number(account.commissionPercent??3)]));
        const teamTransactions=financeTransactions.filter(tx=>teamByTransaction.get(tx.id));
        teamForTransaction=tx=>teamByTransaction.get(tx.id)||null;
        const lifetimeCashAdjustment=cashAdjustments.reduce((sum,item)=>sum+Number(item.amount||0),0),manualCommissionAdjustment=cashAdjustments.reduce((sum,item)=>sum+Number(item.commissionAmount||0),0);
        lifetimeSettlement=calculateSettlement(teamTransactions,{commissionByTeam,teamForTransaction,manualCashAdjustment:lifetimeCashAdjustment,manualCommissionAdjustment});
        commissionEnabled=accounts.length>0;
      }
    }
    const finance=buildFinanceReconciliation(financeTransactions,{startDate,endDate,runId:testRunId,commissionRate,commissionEnabled,commissionPercent,commissionByTeam,teamForTransaction,cashAdjustments});
    if(commissionEnabled&&finance.totals.deposit)finance.commissionPercent=finance.totals.commission/finance.totals.deposit*100;
    return json(res,200,{...finance,lifetimeSettlement:lifetimeSettlement?{...lifetimeSettlement,scope:owner?'teams':'team'}:null,run:run?{id:run.id,targetUserId:run.targetUserId,teamAccountId:run.teamAccountId,createdAt:run.createdAt,memberCount:Number(run.memberCount),transactionCount:Number(run.transactionCount),testData:true}:null});
  }
  if(adminQuery.pathname==='/api/admin/data-tools/withdrawal-companies'&&req.method==='GET'){
    if(!owner)return json(res,403,{error:'owner_only'});
    return json(res,200,{companies:await getWithdrawalCompanies()});
  }
  if(adminQuery.pathname==='/api/admin/data-tools/withdrawal-companies'&&req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const b=await body(req),companies=await saveWithdrawalCompanies(b.companies);
    addAudit('withdrawal_companies_updated',owner.email,{count:companies.length});
    return json(res,200,{ok:true,companies});
  }
  if(adminQuery.pathname==='/api/admin/data-tools/investment-companies'&&req.method==='GET'){if(!owner)return json(res,403,{error:'owner_only'});return json(res,200,{companies:await getInvestmentCompanies()});}
  if(adminQuery.pathname==='/api/admin/data-tools/investment-companies'&&req.method==='POST'){if(!owner)return json(res,403,{error:'owner_only'});const b=await body(req),companies=await saveInvestmentCompanies(b.companies);addAudit('investment_companies_updated',owner.email,{count:companies.length});return json(res,200,{ok:true,companies});}
  if(adminQuery.pathname==='/api/admin/data-tools/parse'&&req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const b=await body(req,12e6),name=String(b.fileName||''),encoded=String(b.fileBase64||'').replace(/^data:[^,]*,/,'');
    if(!encoded||encoded.length>11e6||!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))return json(res,400,{error:'invalid_import_file'});
    const buffer=Buffer.from(encoded,'base64');if(!buffer.length||buffer.length>8*1024*1024)return json(res,413,{error:'import_file_too_large',message:'Dosya en fazla 8 MB olabilir.'});
    const ext=path.extname(name).toLowerCase();let rows=[];
    try{
      if(['.xlsx','.xls','.csv','.tsv'].includes(ext)){
        const workbook=XLSX.read(buffer,{type:'buffer',cellDates:true}),sheet=workbook.Sheets[workbook.SheetNames[0]];
        if(!sheet)return json(res,400,{error:'import_sheet_missing'});
        rows=XLSX.utils.sheet_to_json(sheet,{header:1,defval:'',raw:false,blankrows:false}).slice(0,1001);
      }else if(ext==='.docx'){
        const converted=await mammoth.convertToHtml({buffer},{convertImage:async()=>({src:''})}),$=cheerio.load(converted.value);
        $('table').first().find('tr').each((_,tr)=>{rows.push($(tr).find('th,td').map((__,cell)=>$(cell).text().trim()).get());});rows=rows.slice(0,1001);
      }else return json(res,400,{error:'unsupported_import_file',message:'Excel, CSV/TSV veya Word (.docx) dosyası seçin.'});
    }catch(_){return json(res,400,{error:'import_file_unreadable',message:'Dosya okunamadı. İlk sayfada başlık satırı ve düzenli bir tablo bulunduğunu kontrol edin.'});}
    rows=rows.filter(row=>Array.isArray(row)&&row.some(cell=>String(cell??'').trim()!==''));
    if(rows.length<2)return json(res,400,{error:'import_table_empty',message:'Başlık satırı ve en az bir veri satırı içeren tablo bulunamadı.'});
    if(rows.length>1001||rows.some(row=>row.length>30))return json(res,400,{error:'import_table_too_large',message:'Bir dosyada en fazla 1.000 satır ve 30 sütun içe aktarılabilir.'});
    return json(res,200,{headers:rows[0].map(value=>String(value??'').trim().slice(0,100)),rows:rows.slice(1)});
  }
  if(adminQuery.pathname==='/api/admin/data-tools/users'&&req.method==='GET'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const q=(adminQuery.searchParams.get('q')||'').trim().toLowerCase();
    const users=(await getUsers()).filter(user=>isProductionUser(user)&&(!q||[user.id,user.firstName,user.lastName,user.email,user.username,user.phone].filter(Boolean).join(' ').toLowerCase().includes(q))).sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0)).slice(0,300);
    return json(res,200,{users:users.map(safeUser),limit:300});
  }
  if(adminQuery.pathname==='/api/admin/data-tools/import'&&req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const b=await body(req,5e6),inputRows=Array.isArray(b.rows)?b.rows:[];
    if(!inputRows.length||inputRows.length>1000)return json(res,400,{error:'invalid_import_rows',message:'İçe aktarımda 1–1.000 satır olmalı.'});
    const rows=inputRows.map(row=>({firstName:String(row?.firstName??'').trim().slice(0,100),lastName:String(row?.lastName??'').trim().slice(0,100),email:String(row?.email??'').trim().toLowerCase().slice(0,254),username:String(row?.username??'').trim().slice(0,50),phone:String(row?.phone??'').trim().slice(0,40),password:String(row?.password??''),balanceRaw:String(row?.balance??'').trim(),balance:managementNumber(row?.balance),transactionDate:row?.transactionDate??'',transactionType:String(row?.transactionType??'').trim().toLowerCase(),transactionAmountRaw:String(row?.transactionAmount??'').trim(),transactionAmount:managementNumber(row?.transactionAmount),transactionStatus:String(row?.transactionStatus??'').trim().toLowerCase(),network:String(row?.network??'').trim().slice(0,30),currency:String(row?.currency??'').trim().toUpperCase(),teamEmail:String(row?.teamEmail??'').trim().toLowerCase().slice(0,254)}));
    const importTeams=await getTeamAccounts();
    const emails=new Set();
    for(const row of rows){
      if(!validEmail(row.email))return json(res,400,{error:'invalid_import_email',message:`Geçersiz e-posta: ${row.email||'(boş)'}`});
      if(emails.has(row.email))return json(res,400,{error:'duplicate_import_email',message:`Dosyada aynı e-posta birden fazla kez var: ${row.email}`});emails.add(row.email);
      if(row.balanceRaw&&row.balance===null)return json(res,400,{error:'invalid_import_balance',message:`Bakiye değeri sayı değil: ${row.email}`});
      if(row.transactionAmountRaw&&row.transactionAmount===null)return json(res,400,{error:'invalid_import_transaction_amount',message:`İşlem tutarı sayı değil: ${row.email}`});
      if(row.currency&&!['USDT','TRY'].includes(row.currency))return json(res,400,{error:'invalid_import_currency',message:`Para birimi USDT veya TRY olmalı: ${row.email}`});
      if((row.balance!==null&&row.balance<0)||(row.balance!==null&&row.balance>1e15))return json(res,400,{error:'invalid_import_balance',message:`Bakiye değerini kontrol edin: ${row.email}`});
      if(row.password&&(row.password.length<8||row.password.length>256))return json(res,400,{error:'invalid_import_password',message:`Şifre 8–256 karakter olmalı: ${row.email}`});
      if(String(row.transactionDate||'').trim()&&!parseManagementDate(row.transactionDate))return json(res,400,{error:'invalid_import_date',message:`İşlem tarihi okunamadı: ${row.email}`});
      try{managementTransaction(row,'pending',owner.email,new Date().toISOString(),row.currency||'USDT');}catch(error){return json(res,400,{error:error.message,message:`İşlem türü veya tutarı hatalı: ${row.email}`});}
      if(row.teamEmail&&!validEmail(row.teamEmail))return json(res,400,{error:'invalid_team_email',message:`Ekip e-postasını kontrol edin: ${row.email}`});
      const importTeam=row.teamEmail?importTeams.find(item=>item.email.toLowerCase()===row.teamEmail):null;
      if(row.teamEmail&&!importTeam)return json(res,400,{error:'import_team_not_found',message:`Ekip hesabı bulunamadı: ${row.teamEmail}`});
      if(row.currency&&importTeam&&row.currency!==(importTeam.currency==='TRY'?'TRY':'USDT'))return json(res,400,{error:'import_currency_team_mismatch',message:`Para birimi seçilen ekip hesabıyla uyuşmuyor: ${row.email}`});
    }
    const updateExisting=b.updateExisting===true,skipExistingRows=b.skipExistingRows===true,applyTransactionsToBalance=b.applyTransactionsToBalance===true,now=new Date().toISOString(),batchId=`IMP-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const result={batchId,created:0,updated:0,skipped:0,transactions:0,balanceAdjustments:0,generatedCredentials:[]};let client=null,db=null,collateralEvents=[];
    try{
      if(pool){client=await pool.connect();await client.query('BEGIN');}else db=readDb();
      const knownUsers=pool?await getUsers():(db.users=db.users||[]),usedIds=[...knownUsers],knownTransactions=pool?await getTransactions():(db.transactions=db.transactions||[]);
      for(const row of rows){
        let user;
        if(pool){const found=await client.query('SELECT id,first_name AS "firstName",last_name AS "lastName",email,username,phone,balance,balance_currency AS "balanceCurrency",role,is_test_account AS "isTestAccount",is_synthetic AS "isSynthetic",test_run_id AS "testRunId" FROM users WHERE lower(email)=lower($1) FOR UPDATE',[row.email]);user=found.rows[0]||null;}
        else user=db.users.find(item=>String(item.email||'').toLowerCase()===row.email)||null;
        const importTeam=row.teamEmail?importTeams.find(item=>item.email.toLowerCase()===row.teamEmail):null;
        if(user&&!isProductionUser(user))throw new Error('import_test_user_blocked');
        if(user&&!updateExisting){result.skipped++;if(skipExistingRows)continue;}
        if(!user&&(!row.firstName||!row.lastName))throw new Error(`import_name_required:${row.email}`);
        if(user){
          if(updateExisting){
            const patch={};if(row.firstName)patch.firstName=row.firstName;if(row.lastName)patch.lastName=row.lastName;if(row.username)patch.username=row.username;if(row.phone)patch.phone=normalizePhone(row.phone)||row.phone;
            if(pool){const updates=[],values=[];for(const [key,value] of Object.entries(patch)){const column={firstName:'first_name',lastName:'last_name',username:'username',phone:'phone'}[key];values.push(value);updates.push(`${column}=$${values.length}`);}if(updates.length){values.push(user.id);await client.query(`UPDATE users SET ${updates.join(',')} WHERE id=$${values.length}`,values);Object.assign(user,patch);}}
            else Object.assign(user,patch);
            result.updated++;
          }
        }else{
          const password=row.password||generatedMemberPassword(),created={id:makeUserId(usedIds),firstName:row.firstName,lastName:row.lastName,email:row.email,username:row.username||null,phone:row.phone?(normalizePhone(row.phone)||row.phone):null,passwordHash:hashPassword(password),role:'user',balance:0,balanceCurrency:row.currency||(importTeam?.currency==='TRY'?'TRY':'USDT'),referralEarnings:0,referralCode:`SAFE-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,referredBy:null,twoFactorEnabled:false,phoneVerified:false,emailVerified:false,createdAt:now};
          if(pool)await insertUser(created,client);else db.users.push(created);
          user=created;usedIds.push(created);knownUsers.push(created);result.created++;
          if(!row.password)result.generatedCredentials.push({id:user.id,email:user.email,password});
        }
        const targetCurrency=row.currency||(importTeam?.currency==='TRY'?'TRY':user.balanceCurrency==='TRY'?'TRY':'USDT');
        if(user.balanceCurrency!==(targetCurrency==='TRY'?'TRY':'USDT')){
          const adopted=await adoptUserCurrencyForFirstTransaction(user.id,targetCurrency,{client,dbState:db});
          if(!adopted)throw new Error('user_currency_mismatch');
          user.balanceCurrency=targetCurrency;
        }
        const importedTx=managementTransaction(row,user.id,owner.email,now,targetCurrency);
        if(importedTx){
          if(importTeam)importedTx.teamAccountId=importTeam.id;
          await reserveNewWithdrawal(importedTx,client,db);
          if(pool){await insertTransaction(importedTx,client);knownTransactions.push(importedTx);}else db.transactions.unshift(importedTx);
          if(importedTx.teamAccountId){const wallets=await getWalletAddresses(),exposure=teamCollateralMetrics(importedTx.teamAccountId,knownTransactions,wallets,await getDepositIntents()).collateralExposure,synced=await syncTeamCollateral({teamId:importedTx.teamAccountId,exposure,client,dbState:db,at:now});collateralEvents.push({teamAccountId:importedTx.teamAccountId,transactionId:importedTx.id,autoPaused:!!synced.autoPausedTeamAccountId,autoResumed:!!synced.autoResumedTeamAccountId});}
          result.transactions++;
          if(applyTransactionsToBalance&&row.balance===null&&importedTx.status==='approved')await addLedgerEntry({userId:user.id,transactionId:importedTx.id,direction:importedTx.type==='deposit'?'credit':'debit',amount:importedTx.amount,currency:importedTx.currency,reason:'Toplu içe aktarılan onaylı işlem',metadata:{source:'owner_data_import',batchId,effectiveAt:importedTx.createdAt},createdAt:now},client,db);
        }
        if(row.balance!==null){
          const current=pool?Number((await client.query('SELECT balance FROM users WHERE id=$1 FOR UPDATE',[user.id])).rows[0]?.balance||0):Number(user.balance||0),delta=Number((row.balance-current).toFixed(8));
          if(delta){await addLedgerEntry({userId:user.id,direction:delta>0?'credit':'debit',amount:Math.abs(delta),currency:targetCurrency,reason:'Toplu içe aktarımla bakiye düzeltmesi',metadata:{source:'owner_data_import',batchId,effectiveAt:parseManagementDate(row.transactionDate)||null,targetBalance:row.balance},createdAt:now},client,db);result.balanceAdjustments++;}
        }
      }
      if(pool)await client.query('COMMIT');else writeDb(db);
    }catch(error){
      if(pool&&client)await client.query('ROLLBACK');
      if(error.code==='23505')return json(res,409,{error:'import_unique_conflict',message:'E-posta, kullanıcı adı veya telefon başka bir hesapta kullanılıyor. Dosyayı düzeltip tekrar deneyin.'});
      if(error.message==='invalid_ledger_amount'||error.message==='negative_balance')return json(res,409,{error:error.message,message:'İşlem/bakiye değişikliği sıfırın altına düşeceği için aktarım iptal edildi.'});
      if(error.message==='invalid_import_transaction'||error.message==='invalid_import_transaction_status')return json(res,400,{error:error.message,message:'İşlem türü, tutarı veya durumu geçersiz.'});
      if(error.message==='import_test_user_blocked')return json(res,409,{error:error.message,message:'Test hesabı içe aktarım aracıyla değiştirilemez.'});
      if(error.message==='user_currency_mismatch')return json(res,409,{error:error.message,message:'Üyenin mevcut işlem ve bakiyeleri farklı para birimine bağlı. Para birimini değiştirmek için yeni bir üye hesabı kullanın.'});
      if(error.message==='team_collateral_limit_exceeded')return json(res,409,{error:error.message,message:'İşlemlerden biri ekip teminat sınırını aşacağı için dosyanın tamamı uygulanmadı.'});
      if(error.message.startsWith('import_name_required:'))return json(res,400,{error:'import_name_required',message:`Yeni üye için ad ve soyad gerekli: ${error.message.split(':').slice(1).join(':')}`});
      if(error.message.startsWith('import_team_not_found:'))return json(res,400,{error:'import_team_not_found',message:`Ekip hesabı bulunamadı: ${error.message.split(':').slice(1).join(':')}`});throw error;
    }finally{if(client)client.release();}
    addAudit('owner_data_import',owner.email,{batchId,created:result.created,updated:result.updated,skipped:result.skipped,transactions:result.transactions,balanceAdjustments:result.balanceAdjustments});for(const event of collateralEvents){if(event.autoPaused)addAudit('team_account_collateral_auto_paused',event.teamAccountId,{teamAccountId:event.teamAccountId,transactionId:event.transactionId});if(event.autoResumed)addAudit('team_account_collateral_auto_resumed',event.teamAccountId,{teamAccountId:event.teamAccountId,transactionId:event.transactionId});}
    return json(res,200,{ok:true,...result});
  }
  if(adminQuery.pathname==='/api/admin/data-tools/balance'&&req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const b=await body(req),id=String(b.userId||'').trim(),target=managementNumber(b.targetBalance),requestedCurrency=String(b.currency||'').trim().toUpperCase(),reason=String(b.reason||'').trim().slice(0,250);
    if(!id||target===null||target<0||target>1e15||reason.length<4)return json(res,400,{error:'invalid_balance_adjustment',message:'Üye, sıfır veya üstü hedef bakiye ve en az 4 karakter açıklama girin.'});
    if(requestedCurrency&&!['USDT','TRY'].includes(requestedCurrency))return json(res,400,{error:'invalid_currency',message:'Para birimi USDT veya TRY olmalı.'});
    const now=new Date().toISOString();let user,delta=0,client=null,db=null;
    try{
      if(pool){client=await pool.connect();await client.query('BEGIN');const r=await client.query('SELECT id,balance,balance_currency AS "balanceCurrency",is_test_account AS "isTestAccount",is_synthetic AS "isSynthetic",test_run_id AS "testRunId" FROM users WHERE id=$1 FOR UPDATE',[id]);user=r.rows[0];}
      else{db=readDb();user=db.users.find(item=>String(item.id)===id);}
      if(!user||!isProductionUser(user)){if(pool)await client.query('ROLLBACK');return json(res,404,{error:'user_not_found'});}
      const currency=requestedCurrency||(user.balanceCurrency==='TRY'?'TRY':'USDT');
      if((user.balanceCurrency||'USDT')!==currency){const adopted=await adoptUserCurrencyForFirstTransaction(id,currency,{client,dbState:db});if(!adopted)throw new Error('user_currency_mismatch');user.balanceCurrency=currency;}
      delta=Number((target-Number(user.balance||0)).toFixed(currency==='TRY'?2:8));if(delta)await addLedgerEntry({userId:id,direction:delta>0?'credit':'debit',amount:Math.abs(delta),currency,reason,metadata:{source:'owner_data_tools',actor:owner.email,targetBalance:target},createdAt:now},client,db);
      if(pool)await client.query('COMMIT');else writeDb(db);
    }catch(error){if(pool&&client)await client.query('ROLLBACK');if(error.message==='negative_balance')return json(res,409,{error:'negative_balance',message:'Bu düzeltme sıfırın altında bakiye oluşturuyor.'});if(error.message==='user_currency_mismatch')return json(res,409,{error:error.message,message:'Üyenin geçmiş işlemleri başka bir para birimine bağlı; mevcut hesap para birimi korunmalı.'});throw error;}finally{if(client)client.release();}
    addAudit('owner_balance_adjusted',owner.email,{userId:id,targetBalance:target,delta,reason});return json(res,200,{ok:true,userId:id,balance:target,delta});
  }
  if(adminQuery.pathname==='/api/admin/data-tools/transaction'&&req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const b=await body(req),userKey=String(b.userId||b.email||'').trim(),type=String(b.type||'').trim().toLowerCase(),amount=managementNumber(b.amount),status=String(b.status||'approved').trim().toLowerCase(),applyBalance=b.applyToBalance===true,requestKey=String(b.requestKey||'').trim().slice(0,128),createdAt=parseManagementDate(b.createdAt)||new Date().toISOString(),network=String(b.network||'').trim().toUpperCase(),address=String(b.address||'').trim(),companyName=String(b.companyName||'').trim().slice(0,80),walletId=String(b.walletId||'').trim(),requestedCurrency=String(b.currency||'').trim().toUpperCase();
    if(!userKey||!['deposit','withdrawal'].includes(type)||!Number.isFinite(amount)||amount<=0||!['pending','approved','rejected'].includes(status)||String(b.createdAt||'').trim()&&!parseManagementDate(b.createdAt))return json(res,400,{error:'invalid_manual_transaction',message:'Üye, yatırım/çekim türü, geçerli tutar, durum ve tarih bilgilerini kontrol edin.'});
    if(requestedCurrency&&!['USDT','TRY'].includes(requestedCurrency))return json(res,400,{error:'invalid_currency',message:'Para birimi USDT veya TRY olmalı.'});
    const depositWallet=type==='deposit'&&walletId?(await getWalletAddresses()).find(wallet=>String(wallet.id)===walletId):null;if(type==='deposit'&&walletId&&!depositWallet)return json(res,400,{error:'invalid_deposit_wallet',message:'Seçilen yatırım cüzdanı bulunamadı.'});
    const selectedTeamEmail=String(b.teamEmail||'').trim().toLowerCase(),allTeams=await getTeamAccounts(),selectedTeam=selectedTeamEmail?allTeams.find(item=>item.email.toLowerCase()===selectedTeamEmail):null;
    if(selectedTeamEmail&&!selectedTeam)return json(res,400,{error:'team_not_found',message:'Ekip hesabı bulunamadı.'});
    const walletTeam=depositWallet?.teamId?allTeams.find(item=>String(item.id)===String(depositWallet.teamId)):null;
    if(depositWallet?.teamId&&!walletTeam)return json(res,409,{error:'team_not_found',message:'Seçilen cüzdanın ekip hesabı bulunamadı.'});
    if(selectedTeam&&walletTeam&&String(selectedTeam.id)!==String(walletTeam.id))return json(res,400,{error:'wallet_team_mismatch',message:'Seçilen cüzdan, seçilen ekibe bağlı değil. Ekip ve cüzdanı kontrol edin.'});
      const targetTeam=walletTeam||selectedTeam;
     if(type==='withdrawal'&&status==='pending'&&targetTeam&&(targetTeam.active===false||targetTeam.deletedAt||cleanTeamRole(targetTeam.accessRole)!=='team_admin'))return json(res,400,{error:'invalid_withdrawal_team',message:'Bekleyen çekim yalnızca etkin bir finans ekibine yönlendirilebilir.'});
    if(depositWallet&&network&&network!==depositWallet.network)return json(res,400,{error:'invalid_deposit_wallet',message:'Seçilen cüzdanın ağı ile işlem ağını eşleştirin.'});
    if(type==='withdrawal'&&((requestedCurrency||targetTeam?.currency)==='TRY'?network!=='BANK':!isValidNetwork(network)))return json(res,400,{error:'invalid_withdrawal_destination',message:'TRY çekimleri için banka IBAN’ı, USDT çekimleri için TRC20 veya ERC20 seçin.'});
    if(type==='withdrawal'&&!isValidAddress(network,address))return json(res,400,{error:'invalid_withdrawal_destination',message:network==='BANK'?'Geçerli bir Türkiye IBAN’ı girin.':'Çekim adresi seçilen ağla uyuşmuyor.'});
    if(type==='deposit'&&network&&!isValidWalletNetwork(network))return json(res,400,{error:'invalid_deposit_wallet',message:'Yatırım için geçerli bir ağ veya banka IBAN’ı seçin.'});
    if(type==='deposit'&&address&&!isValidAddress(network,address))return json(res,400,{error:'invalid_deposit_wallet',message:network==='BANK'?'Yatırım için geçerli bir Türkiye IBAN’ı girin.':'Cüzdan adresi seçilen ağla uyuşmuyor.'});
    if(type==='deposit'&&network==='BANK'&&requestedCurrency&&requestedCurrency!=='TRY')return json(res,400,{error:'invalid_deposit_wallet',message:'Banka IBAN’ı yalnızca TRY para biriminde kullanılabilir.'});
    if(targetTeam&&requestedCurrency&&requestedCurrency!==(targetTeam.currency==='TRY'?'TRY':'USDT'))return json(res,400,{error:'team_currency_mismatch',message:'İşlem para birimi seçilen ekip hesabıyla uyuşmuyor.'});
    const configuredCompanies=await getWithdrawalCompanies();if(type==='withdrawal'&&configuredCompanies.length&&!configuredCompanies.includes(companyName))return json(res,400,{error:'invalid_withdrawal_company',message:'Çekim için listeden geçerli bir firma seçin.'});
    const investmentCompanies=await getInvestmentCompanies();if(type==='deposit'&&investmentCompanies.length&&!investmentCompanies.includes(companyName))return json(res,400,{error:'invalid_investment_company',message:'Yatırım için listeden geçerli bir firma seçin.'});
    if(applyBalance&&status!=='approved')return json(res,400,{error:'only_approved_affects_balance',message:'Bakiyeye yalnızca onaylı işlem uygulanabilir.'});
    const now=new Date().toISOString(),id=makeTxId();let user,client=null,db=null,tx,collateralSync=null;
    try{
      if(pool){client=await pool.connect();await client.query('BEGIN');const r=await client.query('SELECT id,balance,balance_currency AS "balanceCurrency",is_test_account AS "isTestAccount",is_synthetic AS "isSynthetic",test_run_id AS "testRunId" FROM users WHERE id=$1 OR lower(email)=lower($1) FOR UPDATE',[userKey]);user=r.rows[0]||null;}
      else{db=readDb();user=db.users.find(item=>String(item.id)===userKey||String(item.email||'').toLowerCase()===userKey.toLowerCase())||null;}
      if(!user||!isProductionUser(user)){if(pool)await client.query('ROLLBACK');return json(res,404,{error:'user_not_found'});}
      if(requestKey){const duplicate=pool?(await client.query('SELECT id FROM transactions WHERE request_key=$1 AND user_id=$2 LIMIT 1',[requestKey,user.id])).rows[0]:(db.transactions||[]).find(item=>item.requestKey===requestKey&&String(item.userId)===String(user.id));if(duplicate){if(pool)await client.query('ROLLBACK');return json(res,200,{ok:true,idempotent:true,transactionId:duplicate.id});}}
      const currency=requestedCurrency||(targetTeam?.currency==='TRY'?'TRY':user.balanceCurrency==='TRY'?'TRY':'USDT');
      const effectiveDepositNetwork=depositWallet?.network||network;
      if(type==='deposit'&&effectiveDepositNetwork==='BANK'&&currency!=='TRY')throw new Error('invalid_deposit_currency');
      if(type==='deposit'&&depositWallet&&walletTeam&&currency!==(walletTeam.currency==='TRY'?'TRY':'USDT'))throw new Error('team_currency_mismatch');
      if(type==='withdrawal'&&(currency==='TRY'?network!=='BANK':!isValidNetwork(network))){if(pool)await client.query('ROLLBACK');return json(res,400,{error:'invalid_withdrawal_destination',message:currency==='TRY'?'TRY çekimleri için banka IBAN’ı seçin.':'USDT çekimleri için TRC20 veya ERC20 seçin.'});}
      if(type==='deposit'&&network==='BANK'&&currency!=='TRY'){if(pool)await client.query('ROLLBACK');return json(res,400,{error:'invalid_deposit_wallet',message:'Banka IBAN’ı yalnızca TRY para birimli ekiplerde kullanılabilir.'});}
      if(targetTeam&&currency!==(targetTeam.currency==='TRY'?'TRY':'USDT'))throw new Error('team_currency_mismatch');
      if((user.balanceCurrency||'USDT')!==currency){const adopted=await adoptUserCurrencyForFirstTransaction(user.id,currency,{client,dbState:db});if(!adopted)throw new Error('user_currency_mismatch');user.balanceCurrency=currency;}
       const assignedWithdrawalTeamId=type==='withdrawal'&&status==='pending'?targetTeam?.id||null:null;
       tx={id,userId:user.id,type,amount,currency,network:type==='withdrawal'?network:(depositWallet?.network||network||null),address:type==='withdrawal'?address:(depositWallet?.address||address||null),companyName:companyName||null,status,createdAt,expiresAt:status==='pending'?new Date(new Date(createdAt).getTime()+TX_CONTROL.autoRejectMinutes*60000).toISOString():null,txHash:null,requestedAmount:amount,receivedAmount:null,decisionBy:status==='approved'?owner.email:null,decisionAt:status==='approved'?createdAt:null,walletId:depositWallet?.id||null,teamAccountId:targetTeam?.id||null,claimedByTeamId:assignedWithdrawalTeamId,claimedAt:assignedWithdrawalTeamId?now:null,requestKey:requestKey||null,isSynthetic:false,testRunId:null};
      await reserveNewWithdrawal(tx,client,db);
      if(tx.teamAccountId&&type==='deposit'&&status==='approved'){
         if(pool){const lockedTeam=await client.query('SELECT currency,commission_percent AS "commissionPercent" FROM team_accounts WHERE id=$1 FOR UPDATE',[tx.teamAccountId]);if(lockedTeam.rows[0]){tx.teamCommissionPercent=Number(lockedTeam.rows[0].commissionPercent??3);const capacity=await getTeamInvestmentCapacity(client,tx.teamAccountId,null,lockedTeam.rows[0].currency);if(amount>capacity.available+1e-8)throw new Error('team_investment_capacity_exceeded');}}
         else{const team=(db.teamAccounts||[]).find(item=>item.id===tx.teamAccountId);if(team){tx.teamCommissionPercent=Number(team.commissionPercent??3);const metrics=teamCollateralMetrics(tx.teamAccountId,db.transactions||[],db.walletAddresses||[],db.depositIntents||[],db.teamCapacityAdjustments||[],financeDateKey(),tx.teamCommissionPercent);if(amount>metrics.investmentCapacityAvailableRaw+1e-8)throw new Error('team_investment_capacity_exceeded');}}
      }
      if(tx.teamAccountId){const transactions=pool?await getTransactions():db.transactions||[];if(pool)transactions.push(tx);else{db.transactions=transactions;db.transactions.unshift(tx);}const wallets=await getWalletAddresses(),exposure=teamCollateralMetrics(tx.teamAccountId,transactions,wallets,await getDepositIntents()).collateralExposure;collateralSync=await syncTeamCollateral({teamId:tx.teamAccountId,exposure,client,dbState:db,at:now});}
      if(pool)await insertTransaction(tx,client);else if(!tx.teamAccountId){db.transactions=db.transactions||[];db.transactions.unshift(tx);}
      const ownerWithdrawalAdvance=type==='withdrawal'&&status==='pending';if(applyBalance||ownerWithdrawalAdvance)await addLedgerEntry({userId:user.id,transactionId:id,direction:ownerWithdrawalAdvance?'credit':type==='deposit'?'credit':'debit',amount,currency:tx.currency,reason:ownerWithdrawalAdvance?'Owner tarafından çekilebilir bakiyeye eklenen çekim tutarı':String(b.reason||'Owner tarafından eklenen onaylı işlem').trim().slice(0,250),metadata:{source:ownerWithdrawalAdvance?'owner_withdrawal_advance':'owner_data_tools',actor:owner.email,effectiveAt:createdAt,withdrawalAdvance:ownerWithdrawalAdvance},createdAt:now},client,db);
      if(pool)await client.query('COMMIT');else writeDb(db);
    }catch(error){if(pool&&client)await client.query('ROLLBACK');if(error.code==='23505')return json(res,409,{error:'duplicate_transaction'});if(error.message==='negative_balance')return json(res,409,{error:'negative_balance',message:'Çekim bakiyeyi sıfırın altına düşüreceği için eklenmedi.'});if(error.message==='user_currency_mismatch')return json(res,409,{error:error.message,message:'Üyenin mevcut işlem ve bakiye para birimi farklı. Üyenin hesap para birimini değiştirmeden işlem ekleyin.'});if(error.message==='team_currency_mismatch')return json(res,409,{error:error.message,message:'İşlem para birimi seçilen ekip hesabıyla uyuşmuyor.'});if(error.message==='invalid_deposit_currency')return json(res,400,{error:'invalid_deposit_currency',message:'Banka IBAN’ı TRY para birimli bir üye veya ekiple kullanılmalıdır.'});if(error.message==='team_not_found')return json(res,400,{error:'team_not_found',message:'Ekip hesabı bulunamadı.'});if(error.message==='wallet_team_mismatch')return json(res,400,{error:'wallet_team_mismatch',message:'Seçilen cüzdan, seçilen ekibe bağlı değil. Ekip ve cüzdanı kontrol edin.'});if(error.message==='team_collateral_limit_exceeded')return json(res,409,{error:error.message,message:'Bu işlem ekip teminat sınırını aşıyor.'});if(error.message==='team_investment_capacity_exceeded')return json(res,409,{error:error.message,message:'Bu yatırım tutarı teminatınızı aştığı için onay verilemiyor. Lütfen çekim ödeyip teminat tutarınızı bu yatırımın tutarına yükseltin.'});throw error;}finally{if(client)client.release();}
    addAudit('owner_transaction_added',owner.email,{transactionId:id,userId:user.id,type,amount,status,appliedToBalance:applyBalance,walletId:tx.walletId||null,teamAccountId:tx.teamAccountId,createdAt});if(collateralSync?.autoPausedTeamAccountId)addAudit('team_account_collateral_auto_paused',tx.teamAccountId,{teamAccountId:tx.teamAccountId,transactionId:id});if(collateralSync?.autoResumedTeamAccountId)addAudit('team_account_collateral_auto_resumed',tx.teamAccountId,{teamAccountId:tx.teamAccountId,transactionId:id});return json(res,201,{ok:true,transaction:tx});
  }
  const reverseManualTxMatch=adminQuery.pathname.match(/^\/api\/admin\/data-tools\/transactions\/([^/]+)$/);
  if(reverseManualTxMatch&&req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const id=decodeURIComponent(reverseManualTxMatch[1]),now=new Date().toISOString();let client=null,db=null,tx,linkedLedger=[],collateralSync=null;
    try{
      if(pool){client=await pool.connect();await client.query('BEGIN');const t=await client.query('SELECT id,user_id AS "userId",type,amount,currency,status,team_account_id AS "teamAccountId",is_synthetic AS "isSynthetic",test_run_id AS "testRunId" FROM transactions WHERE id=$1 FOR UPDATE',[id]);tx=t.rows[0];if(tx){const l=await client.query('SELECT id,direction,metadata FROM ledger_entries WHERE transaction_id=$1',[id]);linkedLedger=l.rows;}}
      else{db=readDb();tx=db.transactions.find(item=>String(item.id)===id);linkedLedger=(db.ledger||[]).filter(item=>String(item.transactionId||'')===id);}
      const transactionUser=tx?(pool?(await client.query('SELECT is_test_account AS "isTestAccount",is_synthetic AS "isSynthetic" FROM users WHERE id=$1',[tx.userId])).rows[0]:db.users.find(item=>String(item.id)===String(tx.userId))):null;
      if(!tx||!isProductionTransaction(tx)||!isProductionUser(transactionUser)){if(pool)await client.query('ROLLBACK');return json(res,404,{error:'transaction_not_found'});}
      if(['reversed','cancelled'].includes(String(tx.status||'').toLowerCase())){if(pool)await client.query('ROLLBACK');return json(res,409,{error:'transaction_already_closed'});}
      const wasApproved=tx.status==='approved',hasFinancialEntry=linkedLedger.some(item=>!item.metadata?.reversalOf);
      if(wasApproved&&hasFinancialEntry)await addLedgerEntry({userId:tx.userId,transactionId:id,direction:tx.type==='deposit'?'debit':'credit',amount:Number(tx.amount),currency:tx.currency||'USDT',reason:'Onaylı işlem geri alındı',metadata:{source:'owner_data_tools',reversalOf:id,actor:owner.email},createdAt:now},client,db);
      const nextStatus=wasApproved?'reversed':'cancelled';
      if(pool){
        await client.query('UPDATE transactions SET status=$1,decision_by=$2,decision_at=$3 WHERE id=$4',[nextStatus,owner.email,now,id]);
        if(tx.type==='deposit'||tx.type==='withdrawal'){const all=await getTransactions(),current=all.find(item=>item.id===id);if(current)current.status=nextStatus;const wallets=await getWalletAddresses(),teamId=current?transactionTeamId(current,all,new Map(wallets.map(wallet=>[wallet.id,wallet]))):null;if(teamId){const exposure=teamCollateralMetrics(teamId,all,wallets,await getDepositIntents()).collateralExposure;collateralSync=await syncTeamCollateral({teamId,exposure,client,at:now});tx.teamAccountId=teamId;}}
        await client.query('COMMIT');
      }else{tx.status=nextStatus;tx.decisionBy=owner.email;tx.decisionAt=now;const wallets=db.walletAddresses||[],teamId=transactionTeamId(tx,db.transactions,new Map(wallets.map(wallet=>[wallet.id,wallet])));if(teamId){const exposure=teamCollateralMetrics(teamId,db.transactions,wallets,db.depositIntents||[]).collateralExposure;collateralSync=await syncTeamCollateral({teamId,exposure,dbState:db,at:now});tx.teamAccountId=teamId;}writeDb(db);}
    }catch(error){if(pool&&client)await client.query('ROLLBACK');if(error.message==='negative_balance')return json(res,409,{error:'negative_balance',message:'Ters kayıt bakiyeyi sıfırın altına düşürür; önce bakiye düzeltmesi gerekir.'});throw error;}finally{if(client)client.release();}
    const nextStatus=tx.status==='approved'?'reversed':'cancelled';addAudit('owner_transaction_reversed',owner.email,{transactionId:id,userId:tx.userId,type:tx.type,amount:tx.amount,status:nextStatus});if(collateralSync?.autoPausedTeamAccountId)addAudit('team_account_collateral_auto_paused',tx.teamAccountId,{teamAccountId:tx.teamAccountId,transactionId:id});if(collateralSync?.autoResumedTeamAccountId)addAudit('team_account_collateral_auto_resumed',tx.teamAccountId,{teamAccountId:tx.teamAccountId,transactionId:id});return json(res,200,{ok:true,status:nextStatus});
  }
  if(adminQuery.pathname==='/api/admin/stats' && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'}); const allUsers=await getUsers(),allTx=await getTransactions();
    const users=allUsers.filter(user=>requestedTestRunId?user.testRunId===requestedTestRunId:isProductionUser(user));
    let tx=allTx.filter(item=>requestedTestRunId?item.testRunId===requestedTestRunId:isProductionTransaction(item));
    if(teamAdmin&&!owner){const account=(await getTeamAccounts()).find(item=>String(item.id)===String(teamAdmin.adminId));if(account)tx=tx.filter(item=>(item.currency||'USDT')===(account.currency==='TRY'?'TRY':'USDT'));}
    const sum=(arr)=>arr.reduce((a,x)=>a+Number(x.amount||0),0),approved=tx.filter(x=>x.status==='approved'),todayKey=financeDateKey(),approvedToday=approved.filter(x=>financeDateKey(x.decisionAt||x.createdAt)===todayKey),byCurrency=(rows,type)=>({USDT:sum(rows.filter(x=>x.type===type&&(x.currency||'USDT')==='USDT')),TRY:sum(rows.filter(x=>x.type===type&&x.currency==='TRY'))}),stats={pending:tx.filter(x=>x.status==='pending').length,approved:approved.length,approvedToday:approvedToday.length,todayDeposits:sum(approvedToday.filter(x=>x.type==='deposit')),todayWithdrawals:sum(approvedToday.filter(x=>x.type==='withdrawal')),todayDepositsByCurrency:byCurrency(approvedToday,'deposit'),todayWithdrawalsByCurrency:byCurrency(approvedToday,'withdrawal'),totalDeposits:sum(tx.filter(x=>x.type==='deposit'&&x.status==='approved')),totalWithdrawals:sum(tx.filter(x=>x.type==='withdrawal'&&x.status==='approved'))};
    if(owner)Object.assign(stats,{users:users.length,kycPending:users.filter(x=>x.kycStatus==='pending').length});
    return json(res,200,stats);
  }
  if(adminQuery.pathname==='/api/admin/users' && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    let users=(await getUsers()).filter(user=>requestedTestRunId?user.testRunId===requestedTestRunId:isProductionUser(user));
    if(teamAdmin&&!owner){
      if(requestedTestRunId){users=users.filter(user=>user.testRunId===requestedTestRunId&&String(requestedTestRun.teamAccountId)===String(teamAdmin.adminId));}
      else{const transactions=(await getTransactions()).filter(item=>isProductionTransaction(item)),wallets=await getWalletAddresses(),walletById=new Map(wallets.map(wallet=>[String(wallet.id),wallet]));const teamUserIds=new Set(transactions.filter(item=>String(transactionTeamId(item,transactions,walletById)||'')===String(teamAdmin.adminId)).map(item=>String(item.userId)));users=users.filter(user=>teamUserIds.has(String(user.id)));}
      return json(res,200,{users:users.map(safeTeamMember)});
    }
    return json(res,200,{users:users.map(safeUser)});
  }
  if(req.url.startsWith('/api/admin/user-center') && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    const urlObj=new URL(req.url,'http://localhost'); const q=(urlObj.searchParams.get('q')||'').trim().toLowerCase();
    const users=(await getUsers()).filter(user=>requestedTestRunId?user.testRunId===requestedTestRunId:isProductionUser(user)); const tx=(await getTransactions()).filter(item=>requestedTestRunId?item.testRunId===requestedTestRunId:isProductionTransaction(item));
    const filtered=users.filter(u=>!q || [u.id,u.username,u.firstName,u.lastName,u.email,u.phone,u.referralCode].filter(Boolean).join(' ').toLowerCase().includes(q));
    const rows=filtered.map(u=>{const ut=tx.filter(x=>x.userId===u.id);return {...safeUser(u), totalDeposits:ut.filter(x=>x.type==='deposit'&&x.status==='approved').reduce((a,x)=>a+Number(x.amount||0),0), totalWithdrawals:ut.filter(x=>x.type==='withdrawal'&&x.status==='approved').reduce((a,x)=>a+Number(x.amount||0),0), pendingCount:ut.filter(x=>x.status==='pending').length, transactions:ut.length};});
    const kyc=users.filter(u=>u.kycStatus==='pending').map(u=>({userId:u.id,name:u.kycName,email:u.email,submittedAt:u.kycSubmittedAt,status:u.kycStatus}));
    return json(res,200,{users:rows,kycPending:kyc,totalUsers:users.length,pendingKyc:kyc.length});
  }
  if(req.url.startsWith('/api/admin/user/') && !req.url.endsWith('/security') && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    const id=decodeURIComponent(req.url.split('?')[0].split('/').pop()); const u=await findUserById(id); if(!u||(!owner&&(u.isSynthetic||u.isTestAccount))||(requestedTestRunId&&u.testRunId!==requestedTestRunId))return json(res,404,{error:'user_not_found'});
    const tx=(await getTransactions()).filter(x=>x.userId===id); const deposits=tx.filter(x=>x.type==='deposit'&&x.status==='approved').reduce((a,x)=>a+Number(x.amount||0),0); const withdrawals=tx.filter(x=>x.type==='withdrawal'&&x.status==='approved').reduce((a,x)=>a+Number(x.amount||0),0);
    return json(res,200,{user:safeUser(u),summary:{deposits,withdrawals,pending:tx.filter(x=>x.status==='pending').reduce((a,x)=>a+Number(x.amount||0),0),transactions:tx.length},transactions:tx.map(safeTransaction),ledger:(await getLedger(id)).map(safeLedgerEntry)});
  }
  if(new URL(req.url,'http://localhost').pathname.match(/^\/api\/admin\/user\/[^/]+\/account$/) && req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const match=new URL(req.url,'http://localhost').pathname.match(/^\/api\/admin\/user\/([^/]+)\/account$/),id=decodeURIComponent(match[1]);
    const user=await findUserById(id);
    if(!user||!isProductionUser(user))return json(res,404,{error:'user_not_found'});
    const b=await body(req),email=String(b.email||'').trim().toLowerCase(),password=String(b.password||'');
    if(!validEmail(email))return json(res,400,{error:'invalid_email',message:'Geçerli bir e-posta adresi girin.'});
    if(password&&(password.length<8||password.length>256))return json(res,400,{error:'invalid_password',message:'Şifre 8–256 karakter arasında olmalı.'});
    const emailChanged=email!==String(user.email||'').trim().toLowerCase(),passwordChanged=password.length>0;
    if(!emailChanged&&!passwordChanged)return json(res,400,{error:'no_account_changes',message:'Kaydedilecek bir değişiklik yok.'});
    const users=await getUsers();
    if(users.some(item=>item.id!==id&&String(item.email||'').trim().toLowerCase()===email))return json(res,409,{error:'email_exists',message:'Bu e-posta başka bir üyeye ait.'});
    const values=[email],assignments=['email=$1'];
    if(passwordChanged){values.push(hashPassword(password));assignments.push(`password_hash=$${values.length}`);}
    values.push(id);
    try{
      if(pool)await pool.query(`UPDATE users SET ${assignments.join(',')} WHERE id=$${values.length}`,values);
      else{const db=readDb(),row=db.users.find(item=>item.id===id);if(!row)return json(res,404,{error:'user_not_found'});row.email=email;if(passwordChanged)row.passwordHash=values[1];writeDb(db);}
    }catch(error){if(error.code==='23505')return json(res,409,{error:'email_exists',message:'Bu e-posta başka bir üyeye ait.'});throw error;}
    await destroyUserSessions(id);
    addAudit('user_account_updated',admin.email,{userId:id,emailChanged,passwordChanged});
    return json(res,200,{ok:true,user:safeUser(await findUserById(id)),emailChanged,passwordChanged});
  }
  if(req.url.startsWith('/api/admin/user/') && req.url.endsWith('/security') && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    const id=decodeURIComponent(req.url.split('/')[4]||''); const u=await findUserById(id); if(!u)return json(res,404,{error:'user_not_found'});
    return json(res,200,{security:{status:u.securityStatus||'active',withdrawalFrozen:!!u.withdrawalFrozen,depositFrozen:!!u.depositFrozen,reason:u.securityReason||null,updatedAt:u.securityUpdatedAt||null}});
  }
  if(req.url.startsWith('/api/admin/user/') && req.url.endsWith('/security') && req.method==='POST'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    const id=decodeURIComponent(req.url.split('/')[4]||''); const u=await findUserById(id); if(!u)return json(res,404,{error:'user_not_found'});
    const b=await body(req), action=String(b.action||''), reason=String(b.reason||'').trim().slice(0,500); const valid=['suspend','lock','withdrawal','withdrawal_restore','deposit','deposit_restore','sessions','2fa','restore'];
    if(!valid.includes(action))return json(res,400,{error:'invalid_security_action'});
    let status=u.securityStatus||'active', wf=!!u.withdrawalFrozen, df=!!u.depositFrozen;
    if(action==='suspend') status='suspended'; else if(action==='lock') status='locked'; else if(action==='withdrawal') wf=true; else if(action==='withdrawal_restore') wf=false; else if(action==='deposit') df=true; else if(action==='deposit_restore') df=false; else if(action==='restore'){status='active';wf=false;df=false;}
    if(action==='sessions'||action==='lock'||action==='suspend'){await destroyUserSessions(id);}
    const now=new Date().toISOString();
    if(pool){
      if(action==='2fa') await pool.query('UPDATE users SET totp_secret=NULL,two_factor_enabled=false WHERE id=$1',[id]);
      await pool.query('UPDATE users SET security_status=$1,withdrawal_frozen=$2,deposit_frozen=$3,security_reason=$4,security_updated_at=$5 WHERE id=$6',[status,wf,df,reason||null,now,id]);
    } else {const db=readDb();const x=db.users.find(x=>x.id===id);if(!x)return json(res,404,{error:'user_not_found'});x.securityStatus=status;x.withdrawalFrozen=wf;x.depositFrozen=df;x.securityReason=reason||null;x.securityUpdatedAt=now;if(action==='2fa'){x.totpSecret=null;x.twoFactorEnabled=false;}writeDb(db);}
    addAudit('user_security_'+action,admin.email,{userId:id,reason}); return json(res,200,{ok:true,security:{status,withdrawalFrozen:wf,depositFrozen:df,reason:reason||null,updatedAt:now}});
  }
  if(adminQuery.pathname==='/api/admin/transactions' && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    const all=await getTransactions();
    let transactions=all.filter(item=>requestedTestRunId?item.testRunId===requestedTestRunId:isProductionTransaction(item));
    const wallets=await getWalletAddresses();
    const syntheticWallets=requestedTestRunId?makeSyntheticWallets({runId:requestedTestRunId,teamAccountId:requestedTestRun.teamAccountId,transactions}).wallets:[];
    const walletById=new Map([...wallets,...syntheticWallets].map(wallet=>[String(wallet.id),wallet]));
    const teams=await getTeamAccounts(),teamById=new Map(teams.map(account=>[String(account.id),account])),depositSettings=await getDepositSettings();
    if(teamAdmin&&!owner){
      const account=teamById.get(String(teamAdmin.adminId)),currency=account?.currency==='TRY'?'TRY':'USDT';
      transactions=transactions.filter(item=>{
        if((item.currency||'USDT')!==currency)return false;
        return item.type==='withdrawal'&&item.status==='pending'
          ?(inWithdrawalPool(item)||String(item.claimedByTeamId||item.teamAccountId)===String(teamAdmin.adminId))
          :String(transactionTeamId(item,all,walletById)||'')===String(teamAdmin.adminId);
      });
    }
    const memberById=teamAdmin&&!owner?new Map((await getUsers()).map(user=>[String(user.id),user])):null;
    const companyVisibility=teamAdmin&&!owner?await getTeamCompanyVisibility():{enabled:true};
    return json(res,200,{transactions:transactions.map(item=>{
       const ownerHeld=item.type==='withdrawal'&&item.status==='pending'&&String(item.claimedByTeamId||'').startsWith('OWNER:'),attributedTeamId=transactionTeamId(item,all,walletById),teamId=item.type==='withdrawal'&&item.status==='pending'?(ownerHeld?null:(item.claimedByTeamId||item.teamAccountId||null)):attributedTeamId;
      const team=teamId?teamById.get(String(teamId)):null,attributedTeam=attributedTeamId?teamById.get(String(attributedTeamId)):null;
      const bankTransfer=item.network==='BANK';const chainVerificationRequired=item.isSynthetic||bankTransfer?false:(team?team.requireChainVerification!==false:true)&&!(item.type==='deposit'&&!item.txHash&&!depositSettings.requireTxId);const payoutTxHashRequired=!item.isSynthetic&&!bankTransfer&&item.type==='withdrawal'&&(teamId?depositSettings.requireWithdrawalTxHash!==false:chainVerificationRequired);
      const syntheticWallet=item.isSynthetic&&item.type==='deposit'?walletForSyntheticDeposit(item,syntheticWallets):null;
      const presented=syntheticWallet?{...item,walletId:syntheticWallet.id,address:syntheticWallet.address}:item;
       const ibanKey=value=>String(value||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
       const presentedIbanKey=ibanKey(presented.address);
       const depositWallet=item.type==='deposit'&&bankTransfer?(walletById.get(String(presented.walletId||item.walletId||''))||wallets.find(wallet=>String(wallet.network||'').toUpperCase()==='BANK'&&presentedIbanKey&&ibanKey(wallet.address)===presentedIbanKey&&(!teamId||String(wallet.teamId||'')===String(teamId)))||null):null;
      const safe=value=>owner&&requestedTestRunId?value:safeTransaction(value);
      const member=memberById?.get(String(item.userId));
       const maskedUnclaimedIban=teamAdmin&&!owner&&item.type==='withdrawal'&&item.network==='BANK'&&item.status==='pending'&&String(item.claimedByTeamId||item.teamAccountId||'')!==String(teamAdmin.adminId),hideCompanyName=teamAdmin&&!owner&&!companyVisibility.enabled;
      return {...safe(presented),depositWalletIban:item.type==='deposit'&&bankTransfer?(depositWallet?.address||presented.address||null):null,depositWalletAccountHolder:item.type==='deposit'&&bankTransfer?(depositWallet?.accountHolder||null):null,...(hideCompanyName?{companyName:null}:{}),...(maskedUnclaimedIban?{address:maskBankIban(item.address)}:{}),...(member?{member:safeTeamMember(member)}:{}),teamAccountId:teamId||null,attributedTeamAccountId:attributedTeamId||null,attributedTeamName:attributedTeam?.displayName||attributedTeam?.email||null,claimedByTeamId:item.claimedByTeamId||null,claimedAt:item.claimedAt||null,...(item.supportRoutingId?{returnsToSupport:true}:{}),...(owner&&awaitingSupport(item)?{supportHolderId:item.supportRoutingId,supportHolderName:teamById.get(item.supportRoutingId)?.displayName||item.supportRoutingId}:{}),teamName:team?.displayName||team?.email||(item.type==='withdrawal'&&item.status==='pending'?(ownerHeld?'Owner üzerinde':'Havuzda'):null),teamDisplayName:team?.displayName||team?.email||null,teamEmail:team?.email||null,payoutWalletLabel:item.payoutWalletId?(walletById.get(String(item.payoutWalletId))?.label||walletById.get(String(item.payoutWalletId))?.bankName||walletById.get(String(item.payoutWalletId))?.network||'—'):null,chainVerificationRequired,payoutTxHashRequired,isTestData:!!item.isSynthetic};
    })});
  }
  const payoutReceiptMatch=adminQuery.pathname.match(/^\/api\/admin\/transactions\/([^/]+)\/payout-receipt$/);
  if(payoutReceiptMatch&&req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    const id=decodeURIComponent(payoutReceiptMatch[1]);let receipt;
    if(pool){const result=await pool.query('SELECT payout_receipt_data AS data,payout_receipt_mime AS mime,payout_receipt_name AS name FROM transactions WHERE id=$1 AND status=\'approved\'',[id]);receipt=result.rows[0]||null;}
    else{const tx=(readDb().transactions||[]).find(item=>String(item.id)===id&&item.status==='approved');receipt=tx?{data:tx.payoutReceiptData,mime:tx.payoutReceiptMime,name:tx.payoutReceiptName}:null;}
    if(!receipt?.data||!/^image\/(png|jpeg|webp)$/.test(String(receipt.mime||'')))return json(res,404,{error:'payout_receipt_not_found'});
    const transactions=await getTransactions(),tx=transactions.find(item=>String(item.id)===id);if(!tx||teamAdmin&&!owner&&!(await teamOwnsTransaction(teamAdmin.adminId,tx,transactions)))return json(res,404,{error:'transaction_not_found'});
    const encoded=String(receipt.data).split(',')[1]||'',buffer=Buffer.from(encoded,'base64');res.writeHead(200,{'Content-Type':receipt.mime,'Content-Length':buffer.length,'Content-Disposition':`inline; filename="${String(receipt.name||'dekont').replace(/["\\\r\n]/g,'_')}"`,'Cache-Control':'private, no-store'});res.end(buffer);return;
  }
  const receiptAnalysisMatch=adminQuery.pathname.match(/^\/api\/admin\/transactions\/([^/]+)\/receipt-analysis$/);
  if(receiptAnalysisMatch&&req.method==='GET'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const id=decodeURIComponent(receiptAnalysisMatch[1]);let receipt,duplicateCount=0;
    if(pool){const result=await pool.query("SELECT payout_receipt_data AS data,payout_receipt_mime AS mime,payout_receipt_name AS name FROM transactions WHERE id=$1 AND type='withdrawal' AND status='approved'",[id]);receipt=result.rows[0]||null;if(receipt?.data){const duplicates=await pool.query("SELECT COUNT(*)::int AS count FROM transactions WHERE id<>$1 AND type='withdrawal' AND status='approved' AND payout_receipt_data=$2",[id,receipt.data]);duplicateCount=Number(duplicates.rows[0]?.count||0);}}
    else{const txs=(readDb().transactions||[]).filter(tx=>tx.type==='withdrawal'&&tx.status==='approved');const tx=txs.find(item=>String(item.id)===id);receipt=tx?{data:tx.payoutReceiptData,mime:tx.payoutReceiptMime,name:tx.payoutReceiptName}:null;if(receipt?.data)duplicateCount=txs.filter(item=>String(item.id)!==id&&item.payoutReceiptData===receipt.data).length;}
    if(!receipt?.data)return json(res,404,{error:'payout_receipt_not_found',message:'Bu çekim için yüklenmiş dekont yok.'});
    const encoded=String(receipt.data).match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/),buffer=encoded?Buffer.from(encoded[2],'base64'):Buffer.alloc(0),mime=String(receipt.mime||encoded?.[1]||'');let signatureValid=false,width=null,height=null;
    if(buffer.length>=24&&mime==='image/png'){signatureValid=buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));if(signatureValid){width=buffer.readUInt32BE(16);height=buffer.readUInt32BE(20);}}
    else if(buffer.length>=12&&mime==='image/jpeg')signatureValid=buffer[0]===255&&buffer[1]===216&&buffer[2]===255;
    else if(buffer.length>=16&&mime==='image/webp')signatureValid=buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP';
    const flags=[];let score=0;if(!signatureValid){flags.push('Dosya içeriği, bildirilen görsel türüyle eşleşmiyor.');score+=70;}if(buffer.length<2500){flags.push('Dekont dosyası olağandışı küçük.');score+=20;}if(width&&height&&(width<240||height<120)){flags.push('Görüntü çözünürlüğü dekont incelemesi için düşük.');score+=15;}if(duplicateCount>0){flags.push(`Aynı dekont dosyası ${duplicateCount} başka çekimde daha kullanılmış.`);score+=65;}
    const level=score>=60?'high':score>=20?'review':'low';return json(res,200,{review:{transactionId:id,level,score:Math.min(100,score),flags,sha256:crypto.createHash('sha256').update(buffer).digest('hex'),byteLength:buffer.length,width,height,fileName:receipt.name||null,signatureValid},method:'Dosya bütünlüğü ve tekrar kullanım sinyalleri; OCR/harici yapay zekâ kullanılmaz. Sonuç tek başına sahtecilik kanıtı değildir.'});
  }
  const receiptAiMatch=adminQuery.pathname.match(/^\/api\/admin\/transactions\/([^/]+)\/receipt-ai-analysis$/);
  if(receiptAiMatch&&req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const request=await body(req);if(request.externalProcessingConfirmed!==true)return json(res,400,{error:'external_processing_confirmation_required',message:'Dekont harici analiz için açık onay gereklidir.'});
    const apiKey=String(process.env.OPENAI_API_KEY||'').trim();if(!apiKey)return json(res,503,{error:'receipt_ai_not_configured',message:'AI dekont incelemesi yapılandırılmamış. Render ortam değişkenlerine OPENAI_API_KEY ekleyin.'});
    const id=decodeURIComponent(receiptAiMatch[1]);let tx,receipt;
    if(pool){const result=await pool.query("SELECT id,amount,currency,payout_receipt_data AS data,payout_receipt_mime AS mime,payout_receipt_name AS name FROM transactions WHERE id=$1 AND type='withdrawal' AND status='approved'",[id]);tx=result.rows[0]||null;receipt=tx;}
    else{tx=(readDb().transactions||[]).find(item=>String(item.id)===id&&item.type==='withdrawal'&&item.status==='approved')||null;receipt=tx?{data:tx.payoutReceiptData,mime:tx.payoutReceiptMime,name:tx.payoutReceiptName}:null;}
    if(!receipt?.data)return json(res,404,{error:'payout_receipt_not_found',message:'Bu çekim için yüklenmiş dekont yok.'});
    const encoded=String(receipt.data).match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);if(!encoded)return json(res,415,{error:'unsupported_receipt_image',message:'AI incelemesi PNG, JPG veya WEBP dekontlarını destekler.'});
    const image=Buffer.from(encoded[2],'base64'),mime=encoded[1],imageSignatureValid=mime==='image/png'?image.length>=8&&image.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):mime==='image/jpeg'?image.length>=3&&image[0]===255&&image[1]===216&&image[2]===255:image.length>=12&&image.toString('ascii',0,4)==='RIFF'&&image.toString('ascii',8,12)==='WEBP';if(!image.length||image.length>650*1024)return json(res,413,{error:'receipt_image_size_invalid',message:'Dekont görseli 650 KB sınırını aşamaz.'});
    if(!imageSignatureValid)return json(res,415,{error:'invalid_receipt_image',message:'Dekont dosyasının görsel imzası geçersiz.'});
    const model=String(process.env.OPENAI_RECEIPT_MODEL||'gpt-5.4-mini').trim().slice(0,80);
    const instructions='Bu görselin bir ödeme dekontu olup olmadığını ve üzerinde okunabilen alanları yardımcı inceleme amacıyla değerlendir. Görselin gerçekliğini veya bankada ödemenin gerçekleştiğini doğrulayamazsın; kesinlikle sahte ya da gerçek hükmü verme. Yalnızca görselde açıkça görünen tutar, para birimi, alıcı, banka, tarih ve referansı çıkar. Görselde oynama şüphesi oluşturabilecek yalnızca gözle görülen tutarsızlıkları listele; kanıt olmadıkça manipulation sinyali üretme. Beklenen tutar/para birimiyle görünür değerleri karşılaştır fakat belirsizliği açık belirt. Türkçe, kısa, geçerli JSON döndür: {\"readable\":boolean,\"type\":\"bank_transfer|other|unknown\",\"amount\":number|null,\"currency\":\"TRY|USDT|USD|EUR|other|unknown\",\"recipient\":string,\"bank\":string,\"date\":string,\"reference\":string,\"visibleSignals\":string[],\"summary\":string,\"confidence\":\"low|medium|high\"}';
    let response;try{response=await fetch('https://api.openai.com/v1/responses',{method:'POST',headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json'},signal:AbortSignal.timeout(25000),body:JSON.stringify({model,store:false,max_output_tokens:500,input:[{role:'developer',content:[{type:'input_text',text:instructions}]},{role:'user',content:[{type:'input_text',text:'Beklenen çekim: '+Number(tx.amount||0)+' '+String(tx.currency||'USDT')+'. Bu görsel yalnızca manuel inceleme sinyali üretmek içindir.'},{type:'input_image',image_url:encoded[0],detail:'high'}]}],text:{format:{type:'json_object'}}})});}catch(error){console.error('receipt_ai_provider_unavailable',error?.name||'unknown');return json(res,502,{error:'receipt_ai_provider_unavailable',message:'AI sağlayıcısına ulaşılamadı veya istek zaman aşımına uğradı. Dekontu manuel inceleyin.'});}
    if(!response.ok){const error=await response.json().catch(()=>({}));console.error('receipt_ai_provider_error',response.status,error?.error?.code||error?.error?.type||'unknown');return json(res,502,{error:'receipt_ai_provider_error',message:'AI sağlayıcısından yanıt alınamadı. API anahtarı, model veya kota ayarını kontrol edin.'});}
    const result=await response.json(),outputText=result.output?.flatMap(item=>item.content||[]).find(item=>item.type==='output_text')?.text||result.output_text||'';let parsed;try{parsed=JSON.parse(outputText);}catch{return json(res,502,{error:'receipt_ai_invalid_response',message:'AI yanıtı okunamadı; dekontu manuel inceleyin.'});}
    const amount=Number(parsed.amount),expected=Number(tx.amount||0),hasAmount=parsed.amount!==null&&parsed.amount!==undefined&&parsed.amount!==''&&Number.isFinite(amount),currency=String(parsed.currency||'unknown').toUpperCase(),amountMatch=hasAmount&&['TRY','USDT'].includes(currency)&&currency===String(tx.currency||'USDT').toUpperCase()?Math.abs(amount-expected)<=Math.max(0.01,expected*0.0001):null;
    const ai={readable:parsed.readable===true,type:['bank_transfer','other','unknown'].includes(parsed.type)?parsed.type:'unknown',amount:hasAmount?amount:null,currency:['TRY','USDT','USD','EUR','OTHER','UNKNOWN'].includes(currency)?currency:'unknown',amountMatch,recipient:String(parsed.recipient||'').slice(0,160),bank:String(parsed.bank||'').slice(0,100),date:String(parsed.date||'').slice(0,80),reference:String(parsed.reference||'').slice(0,120),visibleSignals:Array.isArray(parsed.visibleSignals)?parsed.visibleSignals.slice(0,6).map(value=>String(value).slice(0,200)):[],summary:String(parsed.summary||'').slice(0,500),confidence:['low','medium','high'].includes(parsed.confidence)?parsed.confidence:'low'};
    addAudit('payout_receipt_ai_analyzed',owner.email,{transactionId:id,provider:'openai',model,amountMatch,visibleSignals:ai.visibleSignals.length});
    return json(res,200,{ai,provider:'openai',model,warning:'AI yalnızca görseldeki alanları okur ve gözle görülen tutarsızlıkları işaretler. Banka kaydı sorgulamaz; dekontun gerçekliğini kanıtlamaz ve otomatik karar vermez.'});
  }
  if(req.url==='/api/admin/transactions/verify-chain' && req.method==='POST'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    const b=await body(req),id=String(b.transactionId||''),transactions=await getTransactions(),tx=transactions.find(x=>x.id===id);
    if(!tx||teamAdmin&&!owner&&!(await teamOwnsTransaction(teamAdmin.adminId,tx,transactions)))return json(res,404,{error:'transaction_not_found'});
    if(tx.isSynthetic)return json(res,409,{error:'synthetic_transaction_has_no_chain_transfer'});
    if(!['deposit','withdrawal'].includes(tx.type)||tx.network==='BANK')return json(res,400,{error:'unsupported_transaction_type',message:'Banka transferi zincir üstü işlem kimliğiyle doğrulanmaz.'});
    const txHash=tx.type==='deposit'?String(tx.txHash||''):String(b.txHash||'').trim();
    const amount=Number(b.amount??tx.amount);
    if(!txHash)return json(res,400,{error:'tx_hash_required'});
    if(!Number.isFinite(amount)||amount<=0)return json(res,400,{error:'invalid_amount'});
    const wallets=await getWalletAddresses(),teamId=transactionTeamId(tx,transactions,new Map(wallets.map(wallet=>[wallet.id,wallet]))),team=teamId?(await getTeamAccounts()).find(account=>account.id===teamId):null,depositSettings=await getDepositSettings(),chainVerificationRequired=(team?team.requireChainVerification!==false:true)&&!(tx.type==='deposit'&&!tx.txHash&&!depositSettings.requireTxId);
    const verification=await verifyUsdtTransfer({network:tx.network,txHash,recipient:tx.address,amount:tx.type==='deposit'&&tx.currency==='TRY'?Number(tx.paymentAmountUsdt||0):amount});
    addAudit('chain_transfer_check',admin.email,{transactionId:id,network:tx.network,type:tx.type,txHash,status:verification.status,reason:verification.reason,blockNumber:verification.blockNumber||null});
    return json(res,200,{ok:true,verification,chainVerificationRequired,teamAccountId:teamId});
  }
  if(adminQuery.pathname==='/api/admin/ledger' && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'}); const userId=adminQuery.searchParams.get('userId')||null; const ledger=await getLedger(userId); return json(res,200,{ledger:ledger.filter(item=>requestedTestRunId?item.testRunId===requestedTestRunId:!item.isSynthetic).map(safeLedgerEntry)});
  }
  if(adminQuery.pathname==='/api/admin/wallet-addresses' && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    if(requestedTestRunId){
      const transactions=(await getTransactions()).filter(item=>item.testRunId===requestedTestRunId);
      const wallets=makeSyntheticWallets({runId:requestedTestRunId,teamAccountId:requestedTestRun.teamAccountId,transactions}).wallets;
      return json(res,200,{wallets});
    }
    const all=await getWalletAddresses();
    return json(res,200,{wallets:teamAdmin&&!owner?all.filter(wallet=>wallet.teamId===teamAdmin.adminId):all});
  }
  if(req.url==='/api/admin/wallet-addresses' && req.method==='POST'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    const b=await body(req),action=String(b.action||'add');
    if(action==='add'){
      const network=String(b.network||'').toUpperCase();let address=String(b.address||'').trim();if(network==='BANK')address=TurkishBanks.normalizeIban(address);
      const label=String(b.label||'').trim().slice(0,80),bank=network==='BANK'?TurkishBanks.getBank(address):null,accountHolder=String(b.accountHolder||'').trim().slice(0,120);
      if(!isValidWalletNetwork(network))return json(res,400,{error:'invalid_network'});
      if(!isValidAddress(network,address))return json(res,400,{error:network==='BANK'?'invalid_iban':'invalid_address',message:network==='BANK'?'Türkiye IBAN’ını ve banka kodunu kontrol edin.':'Adres biçimi seçilen ağla uyuşmuyor.'});
      if(network==='BANK'&&!accountHolder)return json(res,400,{error:'account_holder_required',message:'Banka hesabı sahibinin adını girin.'});
      if(!label)return json(res,400,{error:'invalid_label'});
      if((await getWalletAddresses()).some(w=>w.network===network&&String(w.address).toLowerCase()===address.toLowerCase()))return json(res,409,{error:'wallet_exists'});
      const teamId=owner?(String(b.teamId||'').trim()||null):(teamAdmin?.adminId||null),accounts=await getTeamAccounts(),assignedTeam=teamId?accounts.find(account=>account.id===teamId):null;
      if(teamId&&!assignedTeam)return json(res,400,{error:'invalid_team_account'});
      if(teamAdmin&&!owner&&teamAdmin.currency==='TRY'&&network!=='BANK')return json(res,400,{error:'wallet_currency_mismatch',message:'TRY ekip hesapları yalnızca banka IBAN’ı ekleyebilir.'});
      if(teamAdmin&&!owner&&assignedTeam?.allowTeamWalletLimitChanges===false&&[b.minDepositAmount,b.maxDepositAmount].some(value=>value!==undefined&&value!==null&&String(value).trim()!==''))return json(res,403,{error:'team_wallet_limits_disabled',message:'Owner bu ekip için yatırım alt/üst limit değiştirme yetkisini kapattı.'});
      if(network==='BANK'&&assignedTeam&&assignedTeam.currency!=='TRY')return json(res,400,{error:'wallet_currency_mismatch',message:'Banka IBAN’ı TRY para birimli ekip hesabına bağlanmalıdır.'});
      if(teamId&&!(await walletTeamAllowed(teamId)))return json(res,409,{error:'team_wallet_limit_reached',message:'Bu ekibin kayıtlı cüzdan sınırına ulaşıldı.'});
      // Wallet limit fields use the Turkish locale money input (for example
      // "80.000,00"). Parse them with the same locale-aware helper used by
      // management forms instead of Number(), which turns that value into NaN.
      const minDepositAmount=walletLimitNumber(b.minDepositAmount),maxDepositAmount=walletLimitNumber(b.maxDepositAmount);
      if((minDepositAmount!==null&&(!Number.isFinite(minDepositAmount)||minDepositAmount<0))||(maxDepositAmount!==null&&(!Number.isFinite(maxDepositAmount)||maxDepositAmount<=0))||(minDepositAmount!==null&&maxDepositAmount!==null&&minDepositAmount>maxDepositAmount))return json(res,400,{error:'invalid_deposit_limits',message:'Alt ve üst yatırım sınırlarını kontrol edin; alt sınır üst sınırı geçemez.'});
      const now=new Date().toISOString(),wallet={id:`WLT-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,network,address,label,bankName:bank?.name||null,accountHolder:network==='BANK'?accountHolder:null,approvalPending:!owner,active:!!owner&&b.active!==false,revision:0,teamId,createdBy:admin.email,createdAt:now,updatedAt:now,useCount:0,lastUsedAt:null,minDepositAmount,maxDepositAmount,minDepositOwnerSet:!!owner&&minDepositAmount!==null,maxDepositOwnerSet:!!owner&&maxDepositAmount!==null};
      await saveWalletAddress(wallet);addAudit('wallet_address_created',admin.email,{walletId:wallet.id,network,teamId});return json(res,201,{ok:true,wallet});
    }
    const id=String(b.id||''),wallets=await getWalletAddresses(),current=wallets.find(w=>w.id===id);if(!current)return json(res,404,{error:'wallet_not_found'});
    if(teamAdmin&&!owner&&current.teamId!==teamAdmin.adminId)return json(res,404,{error:'wallet_not_found'});
    const revision = current.revision ?? 0;
    if (action === 'approve') {
      if (!owner) return json(res,403,{error:'owner_only'});
      if (b.revision !== revision || !current.approvalPending) return walletChanged(res);
      const approved = {...current, approvalPending:false, active:false, revision:revision+1, updatedAt:new Date().toISOString()};
      if (!await saveWalletAddress(approved, revision)) return walletChanged(res);
      addAudit('wallet_address_approved',owner.email,{walletId:id,teamId:current.teamId,revision:approved.revision});
      return json(res,200,{ok:true,wallet:approved});
    }
    if(action==='delete'){
      if((await getTransactions()).some(x=>x.walletId===id)){
        if(pool)await pool.query('UPDATE wallet_addresses SET active=FALSE,revision=revision+1,updated_at=NOW() WHERE id=$1',[id]);else{const db=readDb();const w=(db.walletAddresses||[]).find(x=>x.id===id);w.active=false;w.revision=(w.revision??0)+1;w.updatedAt=new Date().toISOString();writeDb(db);}
        addAudit('wallet_address_deactivated',admin.email,{walletId:id});return json(res,200,{ok:true,deleted:false,active:false});
      }
      if(pool)await pool.query('DELETE FROM wallet_addresses WHERE id=$1',[id]);else{const db=readDb();db.walletAddresses=(db.walletAddresses||[]).filter(x=>x.id!==id);writeDb(db);}
      addAudit('wallet_address_deleted',admin.email,{walletId:id});return json(res,200,{ok:true,deleted:true});
    }
    if(action==='update'){
      const network=String(b.network||current.network).toUpperCase();let address=String(b.address||current.address).trim();if(network==='BANK')address=TurkishBanks.normalizeIban(address);
      const label=String(b.label||current.label).trim().slice(0,80),bank=network==='BANK'?TurkishBanks.getBank(address):null,accountHolder=String(b.accountHolder===undefined?current.accountHolder||'':b.accountHolder).trim().slice(0,120);
      if(!isValidWalletNetwork(network))return json(res,400,{error:'invalid_network'});if(!isValidAddress(network,address))return json(res,400,{error:network==='BANK'?'invalid_iban':'invalid_address'});if(network==='BANK'&&!accountHolder)return json(res,400,{error:'account_holder_required',message:'Banka hesabı sahibinin adını girin.'});if(!label)return json(res,400,{error:'invalid_label'});
      if(wallets.some(w=>w.id!==id&&w.network===network&&String(w.address).toLowerCase()===address.toLowerCase()))return json(res,409,{error:'wallet_exists'});
      const teamId=owner&&b.teamId!==undefined?(String(b.teamId||'').trim()||null):current.teamId||null;
      const accounts=await getTeamAccounts(),assignedTeam=teamId?accounts.find(account=>account.id===teamId):null;
      if(teamId&&!assignedTeam)return json(res,400,{error:'invalid_team_account'});
      if(network==='BANK'&&assignedTeam&&assignedTeam.currency!=='TRY'&&!(current.network==='BANK'&&teamId===current.teamId))return json(res,400,{error:'wallet_currency_mismatch',message:'Banka IBAN’ı TRY para birimli ekip hesabına bağlanmalıdır.'});
      if(teamId&&!(await walletTeamAllowed(teamId,id)))return json(res,409,{error:'team_wallet_limit_reached',message:'Bu ekibin kayıtlı cüzdan sınırına ulaşıldı.'});
      // PostgreSQL NUMERIC columns are returned as strings; normalize them so
      // status-only or team-only updates preserve existing limits.
      const parseLimit=(key,value)=>{
        const raw=b[key]===undefined?value:b[key];
        if(raw===''||raw===null||raw===undefined)return null;
        return walletLimitNumber(raw);
      };
      const minDepositAmount=parseLimit('minDepositAmount',current.minDepositAmount??null),maxDepositAmount=parseLimit('maxDepositAmount',current.maxDepositAmount??null);
      if((minDepositAmount!==null&&(!Number.isFinite(minDepositAmount)||minDepositAmount<0))||(maxDepositAmount!==null&&(!Number.isFinite(maxDepositAmount)||maxDepositAmount<=0))||(minDepositAmount!==null&&maxDepositAmount!==null&&minDepositAmount>maxDepositAmount))return json(res,400,{error:'invalid_deposit_limits',message:'Alt ve üst yatırım sınırlarını kontrol edin; alt sınır üst sınırı geçemez.'});
      const sameLimit=(next,previous)=>next===null?(previous===null||previous===undefined):Number(previous)===next;
      const limitsChanged=(b.minDepositAmount!==undefined&&!sameLimit(minDepositAmount,current.minDepositAmount))||(b.maxDepositAmount!==undefined&&!sameLimit(maxDepositAmount,current.maxDepositAmount));
      if(teamAdmin&&!owner&&limitsChanged&&assignedTeam?.allowTeamWalletLimitChanges===false)return json(res,403,{error:'team_wallet_limits_disabled',message:'Owner bu ekip için yatırım alt/üst limit değiştirme yetkisini kapattı.'});
      if(teamAdmin&&!owner&&((current.minDepositOwnerSet&&b.minDepositAmount!==undefined&&minDepositAmount!==(current.minDepositAmount??null))||(current.maxDepositOwnerSet&&b.maxDepositAmount!==undefined&&maxDepositAmount!==(current.maxDepositAmount??null))))return json(res,403,{error:'wallet_deposit_limits_owner_managed',message:'Bu cüzdanın yatırım alt/üst sınırlarını Owner belirlemiştir. Lütfen limitlerinizi değiştirmek için yöneticinizle iletişime geçin.'});
      const destinationChanged = network !== current.network || address !== current.address ||
        (network === 'BANK' && accountHolder !== (current.accountHolder || ''));
      const approvalPending = !!current.approvalPending || (!owner && destinationChanged);
      if (current.approvalPending && b.active) return walletNeedsApproval(res);
      const next={...current,approvalPending,revision:revision+1,network,address,label,bankName:bank?.name||null,accountHolder:network==='BANK'?accountHolder:null,teamId,active:!approvalPending&&(b.active===undefined?current.active:!!b.active),minDepositAmount,maxDepositAmount,minDepositOwnerSet:owner?(b.minDepositAmount===undefined?!!current.minDepositOwnerSet:minDepositAmount!==null):!!current.minDepositOwnerSet,maxDepositOwnerSet:owner?(b.maxDepositAmount===undefined?!!current.maxDepositOwnerSet:maxDepositAmount!==null):!!current.maxDepositOwnerSet,updatedAt:new Date().toISOString()};
      if (!await saveWalletAddress(next, revision)) return walletChanged(res);
      addAudit('wallet_address_updated',admin.email,{walletId:id,network,active:next.active,teamId,minDepositAmount,maxDepositAmount,minDepositOwnerSet:next.minDepositOwnerSet,maxDepositOwnerSet:next.maxDepositOwnerSet});return json(res,200,{ok:true,wallet:next});
    }
    return json(res,400,{error:'invalid_action'});
  }
  const supportDepositIncreaseMatch=adminPath.match(/^\/api\/admin\/support\/transactions\/([^/]+)\/approve-deposit-increase$/);
  if(supportDepositIncreaseMatch&&req.method==='POST'){
    if(!teamAdmin||teamAdmin.role!=='support_staff')return json(res,403,{error:'support_role_required'});
    const accounts=await getTeamAccounts(),supportAccount=accounts.find(account=>account.id===teamAdmin.adminId);
    if(!supportAccount||supportAccount.active===false||cleanTeamRole(supportAccount.accessRole)!=='support_staff')return json(res,401,{error:'support_account_unavailable'});
    const supportPermissions=permissionsForTeamRole('support_staff',supportAccount.permissions);
    if(!supportPermissions.supportCanApproveDepositIncreases)return json(res,403,{error:'support_second_approval_not_authorized',message:'Owner bu destek hesabına ikinci onay yetkisi vermemiş.'});
    let id;try{id=decodeURIComponent(supportDepositIncreaseMatch[1]);}catch(_){return json(res,400,{error:'invalid_transaction_id'});}
    const [all,wallets]=await Promise.all([getTransactions(),getWalletAddresses()]),tx=all.find(item=>String(item.id)===id),walletById=new Map(wallets.map(wallet=>[String(wallet.id),wallet]));
    if(!tx||tx.isSynthetic||!isProductionTransaction(tx))return json(res,404,{error:'transaction_not_found'});
    if(tx.status!=='pending')return json(res,409,{error:'already_processed',status:tx.status});
    if(isLocked(tx))return json(res,409,{error:'transaction_locked',lockedBy:tx.lockedBy});
    const staged=tx.secondaryApproval,teamId=String(staged?.teamAccountId||''),assignedIds=new Set(supportPermissions.supportTeamIds.map(String)),team=accounts.find(account=>String(account.id)===teamId&&cleanTeamRole(account.accessRole)==='team_admin'&&account.active!==false&&!account.deletedAt),resolvedTeamId=String(transactionTeamId(tx,all,walletById)||tx.teamAccountId||'');
    if(tx.type!=='deposit'||staged?.kind!=='deposit_amount_increase'||staged.status!=='pending')return json(res,409,{error:'secondary_approval_not_pending'});
    if(!team||!assignedIds.has(teamId)||resolvedTeamId!==teamId)return json(res,403,{error:'support_team_scope_denied'});
    const requestedAmount=Number(tx.requestedAmount??tx.amount),approvedAmount=Number(staged.proposedAmount);
    if(!Number.isFinite(approvedAmount)||approvedAmount<=requestedAmount||Math.abs(Number(staged.requestedAmount)-requestedAmount)>1e-8)return json(res,409,{error:'secondary_approval_data_invalid'});
    const forwardOwnerThirdApproval=async failure=>{
      const at=new Date().toISOString(),ownerPending={...staged,status:'owner_pending',supportApprovedBy:supportAccount.email,supportApprovedAt:at,ownerPendingReason:failure.message};
      let updated=false;
      if(pool){const saved=await pool.query("UPDATE transactions SET secondary_approval=$1::jsonb,locked_by=NULL,locked_at=NULL WHERE id=$2 AND status='pending' AND secondary_approval->>'status'='pending' AND secondary_approval->>'kind'='deposit_amount_increase' AND (secondary_approval->>'proposedAmount')::numeric=$3 RETURNING id",[JSON.stringify(ownerPending),id,approvedAmount]);updated=!!saved.rowCount;}
      else{const db=readDb(),row=(db.transactions||[]).find(item=>String(item.id)===id);if(row&&row.status==='pending'&&row.secondaryApproval?.status==='pending'&&row.secondaryApproval?.kind==='deposit_amount_increase'&&Math.abs(Number(row.secondaryApproval.proposedAmount)-approvedAmount)<1e-8){row.secondaryApproval=ownerPending;row.lockedBy=null;row.lockedAt=null;writeDb(db);updated=true;}}
      if(!updated)return json(res,409,{error:'secondary_approval_already_processed',message:'İkinci onay durumu değişti. İşlem listesini yenileyin.'});
      addAudit('support_second_approval_forwarded_to_owner',supportAccount.email,{transactionId:id,teamAccountId:teamId,requestedAmount,proposedAmount:approvedAmount,reason:failure.message,stage:3});
      return json(res,202,{ok:true,status:'owner_pending',ownerThirdApprovalRequired:true,teamAccountId:teamId,requestedAmount,proposedAmount:approvedAmount,message:'Destek ekibi ikinci onayı verdi. Tutar ekip kapasitesini/teminatını aştığı için işlem Owner panelinde üçüncü onaya gönderildi.'});
    };
    const depositSettings=await getDepositSettings(),bankTransfer=tx.network==='BANK',chainVerificationRequired=!bankTransfer&&team.requireChainVerification!==false&&!(tx.type==='deposit'&&!tx.txHash&&!depositSettings.requireTxId),transferHash=String(tx.txHash||'').trim();
    if(!bankTransfer){
      if(chainVerificationRequired&&!transferHash)return json(res,400,{error:'chain_transfer_required',message:'Yatırımın zincir işlem kimliği bulunamadı.'});
      if(transferHash&&all.some(item=>String(item.id)!==id&&item.txHash&&String(item.txHash).toLowerCase()===transferHash.toLowerCase()))return json(res,409,{error:'chain_transfer_already_used',message:'Bu zincir işlem kimliği başka bir işlemde kullanılmış.'});
      if(chainVerificationRequired){
        const verification=await verifyUsdtTransfer({network:tx.network,txHash:transferHash,recipient:tx.address,amount:tx.currency==='TRY'?Number(tx.paymentAmountUsdt||0):approvedAmount});
        addAudit('chain_transfer_check',supportAccount.email,{transactionId:id,network:tx.network,type:tx.type,txHash:transferHash,status:verification.status,reason:verification.reason,blockNumber:verification.blockNumber||null});
        if(verification.status!=='verified')return json(res,409,{error:'chain_transfer_unverified',message:chainVerificationMessage(verification.reason,tx.network)});
      }
    }
    const decisionAt=new Date().toISOString(),secondaryApprovalUpdate={...staged,status:'approved',decidedBy:supportAccount.email,decidedAt:decisionAt};
    let result;
    if(pool){
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        const locked=await client.query('SELECT status,locked_by AS "lockedBy",secondary_approval AS "secondaryApproval" FROM transactions WHERE id=$1 FOR UPDATE',[id]),freshStage=locked.rows[0]?.secondaryApproval;
        if(!locked.rows[0]||locked.rows[0].status!=='pending'||freshStage?.status!=='pending'||freshStage?.kind!=='deposit_amount_increase'||String(freshStage?.teamAccountId||'')!==teamId||Math.abs(Number(freshStage?.proposedAmount)-approvedAmount)>1e-8){await client.query('ROLLBACK');return json(res,409,{error:'secondary_approval_already_processed'});}
        if(locked.rows[0].lockedBy){await client.query('ROLLBACK');return json(res,409,{error:'transaction_locked',lockedBy:locked.rows[0].lockedBy});}
        await client.query('SELECT pg_advisory_xact_lock($1)',[3912048]);
        const freshTransactions=await getTransactions(client),freshUsage=investmentDistributionUsage(freshTransactions,wallets,await getDepositIntents(client),id),limit=investmentLimitError(await getInvestmentDistributionSettings(client),freshUsage,teamId,approvedAmount,tx.currency||'USDT');
        if(limit)throw new Error(`investment_distribution_limit:${limit.scope}:${limit.kind}`);
        result=await applyTransactionDecision({tx,decision:'approved',approvedAmount,actor:supportAccount.email,decisionAt,client,teamAccountId:teamId,secondaryApprovalUpdate});
        await client.query('COMMIT');
      }catch(error){
        await client.query('ROLLBACK');
        if(error.message.startsWith('investment_distribution_limit:')){const [,scope,kind]=error.message.split(':'),limit={error:'investment_distribution_limit',scope,kind};return json(res,409,{...limit,message:investmentLimitMessage(limit,tx.currency||'USDT')});}
        if(error.message==='team_collateral_limit_exceeded'||error.message==='team_investment_capacity_exceeded')return await forwardOwnerThirdApproval(error);
        throw error;
      }finally{client.release();}
    }else{
      const db=readDb(),fresh=db.transactions.find(item=>String(item.id)===id);
      if(!fresh||fresh.status!=='pending'||fresh.secondaryApproval?.status!=='pending'||fresh.secondaryApproval?.kind!=='deposit_amount_increase'||String(fresh.secondaryApproval?.teamAccountId||'')!==teamId||Math.abs(Number(fresh.secondaryApproval?.proposedAmount)-approvedAmount)>1e-8)return json(res,409,{error:'secondary_approval_already_processed'});
      if(fresh.lockedBy&&isLocked(fresh))return json(res,409,{error:'transaction_locked',lockedBy:fresh.lockedBy});
      const limit=investmentLimitError(await getInvestmentDistributionSettings(),investmentDistributionUsage(all,wallets,await getDepositIntents(),id),teamId,approvedAmount,tx.currency||'USDT');
      if(limit)return json(res,409,{error:limit.error,scope:limit.scope,kind:limit.kind,message:investmentLimitMessage(limit,tx.currency||'USDT')});
      try{result=await applyTransactionDecision({tx,decision:'approved',approvedAmount,actor:supportAccount.email,decisionAt,dbState:db,teamAccountId:teamId,secondaryApprovalUpdate});}
      catch(error){if(error.message==='team_collateral_limit_exceeded'||error.message==='team_investment_capacity_exceeded')return await forwardOwnerThirdApproval(error);throw error;}
      writeDb(db);
    }
    if(result?.autoPausedTeamAccountId)addAudit('team_account_collateral_auto_paused',result.autoPausedTeamAccountId,{teamAccountId:result.autoPausedTeamAccountId,transactionId:id,approvedAmount});
    if(result?.autoResumedTeamAccountId)addAudit('team_account_collateral_auto_resumed',result.autoResumedTeamAccountId,{teamAccountId:result.autoResumedTeamAccountId,transactionId:id,approvedAmount});
    const chainVerificationBypassed=!bankTransfer&&!chainVerificationRequired;
    if(chainVerificationBypassed)addAudit('transaction_chain_verification_bypassed',supportAccount.email,{transactionId:id,teamAccountId:teamId,type:tx.type,network:tx.network,txHash:transferHash||null});
    addAudit('support_secondary_deposit_increase_approved',supportAccount.email,{transactionId:id,teamAccountId:teamId,requestedAmount,approvedAmount});
    addAudit('transaction_decision',supportAccount.email,{transactionId:id,userId:tx.userId,type:tx.type,decision:'approved',requestedAmount,approvedAmount,amountChanged:true,teamAccountId:teamId,chainVerificationRequired:!bankTransfer?chainVerificationRequired:null,chainVerificationBypassed,secondApprovalBy:supportAccount.email,secondApprovalKind:'deposit_amount_increase'});
    return json(res,200,{ok:true,status:'approved',decisionBy:supportAccount.email,decisionAt,requestedAmount,approvedAmount,teamAccountId:teamId});
  }
  const supportTeamDepositControlMatch=adminPath.match(/^\/api\/admin\/support\/teams\/([^/]+)\/deposits$/);
  if(supportTeamDepositControlMatch&&req.method==='POST'){
    if(!teamAdmin||teamAdmin.role!=='support_staff')return json(res,403,{error:'support_role_required'});
    let teamId;try{teamId=decodeURIComponent(supportTeamDepositControlMatch[1]);}catch(_){return json(res,400,{error:'invalid_team_id'});}
    const accounts=await getTeamAccounts(),supportAccount=accounts.find(item=>item.id===teamAdmin.adminId),supportPermissions=permissionsForTeamRole('support_staff',supportAccount?.permissions),team=accounts.find(item=>String(item.id)===teamId&&cleanTeamRole(item.accessRole)==='team_admin'&&item.active!==false&&!item.deletedAt);
    if(!supportAccount||supportAccount.active===false||!team||!supportPermissions.supportTeamIds.map(String).includes(teamId))return json(res,403,{error:'support_team_scope_denied'});
    const b=await body(req);if(typeof b.paused!=='boolean')return json(res,400,{error:'invalid_pause_state'});
    const now=new Date().toISOString();if(pool)await pool.query('UPDATE team_accounts SET deposits_paused=$1,updated_at=$2 WHERE id=$3',[b.paused,now,teamId]);else{const db=readDb(),row=(db.teamAccounts||[]).find(item=>item.id===teamId);if(!row)return json(res,404,{error:'team_account_not_found'});row.depositsPaused=b.paused;row.updatedAt=now;writeDb(db);}
    addAudit('support_team_deposit_intake_toggled',supportAccount.email,{teamAccountId:teamId,depositsPaused:b.paused});return json(res,200,{ok:true,teamAccountId:teamId,depositsPaused:b.paused});
  }
  const supportWalletControlMatch=adminPath.match(/^\/api\/admin\/support\/teams\/([^/]+)\/wallets\/([^/]+)$/);
  if(supportWalletControlMatch&&req.method==='POST'){
    if(!teamAdmin||teamAdmin.role!=='support_staff')return json(res,403,{error:'support_role_required'});
    let teamId,walletId;try{teamId=decodeURIComponent(supportWalletControlMatch[1]);walletId=decodeURIComponent(supportWalletControlMatch[2]);}catch(_){return json(res,400,{error:'invalid_wallet_id'});}
    const accounts=await getTeamAccounts(),supportAccount=accounts.find(item=>item.id===teamAdmin.adminId),supportPermissions=permissionsForTeamRole('support_staff',supportAccount?.permissions),team=accounts.find(item=>String(item.id)===teamId&&cleanTeamRole(item.accessRole)==='team_admin'&&item.active!==false&&!item.deletedAt);
    if(!supportAccount||supportAccount.active===false||!team||!supportPermissions.supportTeamIds.map(String).includes(teamId))return json(res,403,{error:'support_team_scope_denied'});
    const b=await body(req);if(typeof b.active!=='boolean')return json(res,400,{error:'invalid_wallet_state'});
    const wallet=(await getWalletAddresses()).find(item=>String(item.id)===walletId&&String(item.teamId||'')===teamId);if(!wallet)return json(res,404,{error:'wallet_not_found'});
    if (wallet.approvalPending && b.active) return walletNeedsApproval(res);
    const updated={...wallet,active:b.active,updatedAt:new Date().toISOString()};
    if (!await saveWalletAddress(updated, wallet.revision ?? 0)) return walletChanged(res);
    addAudit('support_team_wallet_toggled',supportAccount.email,{teamAccountId:teamId,walletId,active:b.active});return json(res,200,{ok:true,walletId,active:b.active});
  }
  const supportWithdrawalRouteMatch=adminPath.match(/^\/api\/admin\/support\/transactions\/([^/]+)\/route-withdrawal$/);
  if(supportWithdrawalRouteMatch&&req.method==='POST'){
    if(!teamAdmin||teamAdmin.role!=='support_staff')return json(res,403,{error:'support_role_required'});
    let id;try{id=decodeURIComponent(supportWithdrawalRouteMatch[1]);}catch(_){return json(res,400,{error:'invalid_transaction_id'});}
    const b=await body(req),targetTeamId=String(b.teamAccountId||'').trim(),accounts=await getTeamAccounts(),supportAccount=accounts.find(item=>item.id===teamAdmin.adminId),supportPermissions=permissionsForTeamRole('support_staff',supportAccount?.permissions),assignedIds=new Set(supportPermissions.supportTeamIds.map(String)),target=accounts.find(item=>String(item.id)===targetTeamId&&cleanTeamRole(item.accessRole)==='team_admin'&&item.active!==false&&!item.deletedAt),[all,wallets]=await Promise.all([getTransactions(),getWalletAddresses()]),tx=all.find(item=>String(item.id)===id),walletById=new Map(wallets.map(wallet=>[String(wallet.id),wallet]));
    if(!supportAccount||supportAccount.active===false||!assignedIds.has(targetTeamId)||!target)return json(res,403,{error:'support_team_scope_denied'});
    if(!tx||tx.isSynthetic||!isProductionTransaction(tx)||tx.type!=='withdrawal'||tx.status!=='pending')return json(res,404,{error:'pending_withdrawal_not_found'});
    const ownerHeld=String(tx.claimedByTeamId||'').startsWith('OWNER:'),currentHolderId=String(tx.claimedByTeamId||tx.teamAccountId||''),sourceTeamId=ownerHeld?withdrawalOriginTeamId(tx,all,walletById):transactionTeamId(tx,all,walletById);
    if(tx.supportRoutingId&&(tx.supportRoutingId!==supportAccount.id||ownerHeld))return json(res,403,{error:'support_team_scope_denied'});
    if(!inWithdrawalPool(tx)&&sourceTeamId&&!assignedIds.has(String(sourceTeamId)))return json(res,403,{error:'support_team_scope_denied'});
    if(currentHolderId&&!ownerHeld&&!assignedIds.has(currentHolderId))return json(res,403,{error:'support_team_scope_denied'});
    if((target.currency==='TRY'?'TRY':'USDT')!==(tx.currency==='TRY'?'TRY':'USDT'))return json(res,400,{error:'team_currency_mismatch',message:'Hedef ekibin para birimi bu çekimle uyuşmuyor.'});
    const now=new Date().toISOString();let updated=false;
    if(pool){const saved=await pool.query("UPDATE transactions SET claimed_by_team_id=$1,claimed_at=$2,team_account_id=$1,locked_by=NULL,locked_at=NULL WHERE id=$3 AND type='withdrawal' AND status='pending' AND COALESCE(claimed_by_team_id,'')=$4 AND COALESCE(team_account_id,'')=$5 AND COALESCE(support_routing_id,'')=$6 RETURNING id",[targetTeamId,now,id,String(tx.claimedByTeamId||''),String(tx.teamAccountId||''),String(tx.supportRoutingId||'')]);updated=!!saved.rowCount;}
    else{const db=readDb(),row=(db.transactions||[]).find(item=>String(item.id)===id);if(row&&row.type==='withdrawal'&&row.status==='pending'&&String(row.claimedByTeamId||'')===String(tx.claimedByTeamId||'')&&String(row.teamAccountId||'')===String(tx.teamAccountId||'')&&String(row.supportRoutingId||'')===String(tx.supportRoutingId||'')){row.claimedByTeamId=targetTeamId;row.claimedAt=now;row.teamAccountId=targetTeamId;row.lockedBy=null;row.lockedAt=null;writeDb(db);updated=true;}}
    if(!updated)return json(res,409,{error:'withdrawal_assignment_changed',message:'Çekim yönlendirmesi başka bir işlem tarafından değiştirildi. Listeyi yenileyin.'});
    addAudit('support_withdrawal_directly_routed',supportAccount.email,{transactionId:id,sourceTeamId:sourceTeamId||null,previousHolder:ownerHeld?'OWNER':currentHolderId||'POOL',targetTeamId});return json(res,200,{ok:true,transactionId:id,teamAccountId:targetTeamId,claimedAt:now});
  }
  const supportReturnIncreaseMatch=adminPath.match(/^\/api\/admin\/support\/transactions\/([^/]+)\/return-deposit-increase$/);
  if(supportReturnIncreaseMatch&&req.method==='POST'){
    if(!teamAdmin||teamAdmin.role!=='support_staff')return json(res,403,{error:'support_role_required'});
    let id;try{id=decodeURIComponent(supportReturnIncreaseMatch[1]);}catch(_){return json(res,400,{error:'invalid_transaction_id'});}
    const accounts=await getTeamAccounts(),supportAccount=accounts.find(item=>item.id===teamAdmin.adminId),supportPermissions=permissionsForTeamRole('support_staff',supportAccount?.permissions),assignedIds=new Set(supportPermissions.supportTeamIds.map(String)),[all,wallets]=await Promise.all([getTransactions(),getWalletAddresses()]),tx=all.find(item=>String(item.id)===id),walletById=new Map(wallets.map(wallet=>[String(wallet.id),wallet]));
    if(!supportAccount||supportAccount.active===false||!supportPermissions.supportCanApproveDepositIncreases)return json(res,403,{error:'support_second_approval_not_authorized'});
    if(!tx||tx.isSynthetic||tx.type!=='deposit'||tx.status!=='pending'||tx.secondaryApproval?.kind!=='deposit_amount_increase'||tx.secondaryApproval?.status!=='pending')return json(res,409,{error:'secondary_approval_not_pending'});
    const teamId=String(tx.secondaryApproval.teamAccountId||''),resolvedTeamId=String(transactionTeamId(tx,all,walletById)||tx.teamAccountId||'');if(!assignedIds.has(teamId)||resolvedTeamId!==teamId)return json(res,403,{error:'support_team_scope_denied'});
    const now=new Date().toISOString(),returned={...tx.secondaryApproval,status:'returned_to_team',returnedBy:supportAccount.email,returnedAt:now};let updated=false;
    if(pool){const saved=await pool.query("UPDATE transactions SET secondary_approval=$1::jsonb,locked_by=NULL,locked_at=NULL WHERE id=$2 AND status='pending' AND secondary_approval->>'status'='pending' AND secondary_approval->>'kind'='deposit_amount_increase' AND secondary_approval->>'teamAccountId'=$3 RETURNING id",[JSON.stringify(returned),id,teamId]);updated=!!saved.rowCount;}
    else{const db=readDb(),row=(db.transactions||[]).find(item=>String(item.id)===id);if(row&&row.status==='pending'&&row.secondaryApproval?.status==='pending'&&row.secondaryApproval?.kind==='deposit_amount_increase'&&String(row.secondaryApproval.teamAccountId||'')===teamId){row.secondaryApproval=returned;row.lockedBy=null;row.lockedAt=null;writeDb(db);updated=true;}}
    if(!updated)return json(res,409,{error:'secondary_approval_already_processed'});
    addAudit('support_deposit_increase_returned_to_team',supportAccount.email,{transactionId:id,teamAccountId:teamId,proposedAmount:tx.secondaryApproval.proposedAmount});return json(res,200,{ok:true,status:'returned_to_team',message:'İşlem tutar düzenlemesi için ekibe geri gönderildi.'});
  }
  if(adminPath==='/api/admin/support/teams'&&req.method==='GET'){
    if(!teamAdmin||teamAdmin.role!=='support_staff')return json(res,403,{error:'support_role_required'});
    const supportAccount=(await getTeamAccounts()).find(account=>account.id===teamAdmin.adminId);
    if(!supportAccount||supportAccount.active===false||cleanTeamRole(supportAccount.accessRole)!=='support_staff')return json(res,401,{error:'support_account_unavailable'});
    const supportPermissions=permissionsForTeamRole('support_staff',supportAccount.permissions),assignedIds=new Set(supportPermissions.supportTeamIds.map(String));
    const accounts=(await getTeamAccounts()).filter(account=>assignedIds.has(String(account.id))&&cleanTeamRole(account.accessRole)==='team_admin'&&account.active!==false&&!account.deletedAt);
    const [allTransactions,allWallets,users,metrics]=await Promise.all([getTransactions(),getWalletAddresses(),getUsers(),getTeamMetrics(accounts)]);
    const walletById=new Map(allWallets.map(wallet=>[String(wallet.id),wallet])),teamById=new Map(accounts.map(account=>[String(account.id),account])),userById=new Map(users.map(user=>[String(user.id),user]));
    const teams=accounts.map(account=>{const teamMetrics=metrics.get(account.id)||{},collateralTotal=Number(teamMetrics.collateralTotal??account.collateralTotal??0),collateralExposure=Number(teamMetrics.collateralExposure||0);return {id:account.id,name:account.displayName||account.id,email:account.email,currency:account.currency==='TRY'?'TRY':'USDT',active:account.active!==false,depositsPaused:!!account.depositsPaused,collateralPaused:!!account.collateralPaused,acceptingDeposits:account.active!==false&&!account.depositsPaused&&!account.collateralPaused,wallets:allWallets.filter(wallet=>String(wallet.teamId||'')===String(account.id)).map(wallet=>({id:wallet.id,label:wallet.label,network:wallet.network,address:wallet.address,bankName:wallet.bankName||null,accountHolder:wallet.accountHolder||null,active:wallet.active!==false,approvalPending:!!wallet.approvalPending,minDepositAmount:wallet.minDepositAmount??null,maxDepositAmount:wallet.maxDepositAmount??null,createdAt:wallet.createdAt||null})),summary:{cashBalance:Number(teamMetrics.cashBalance||0),collateralTotal,collateralExposure,collateralAvailable:Math.max(0,collateralTotal-collateralExposure),investmentCapacityAvailable:Number(teamMetrics.investmentCapacityAvailable||0),investmentsReceived:Number(teamMetrics.investmentsReceived||0),pendingInvestments:Number(teamMetrics.pendingInvestments||0),paidChecks:Number(teamMetrics.paidChecks||0)}};});
    const view=adminQuery.searchParams.get('view')||'all';
    const currencies=new Set(teams.map(team=>team.currency));
    const transactions=allTransactions.filter(tx=>!tx.isSynthetic&&isProductionTransaction(tx)).map(tx=>{
      const claimed=String(tx.claimedByTeamId||tx.teamAccountId||''),ownerHeld=tx.type==='withdrawal'&&String(tx.claimedByTeamId||'').startsWith('OWNER:'),originTeamId=ownerHeld?withdrawalOriginTeamId(tx,allTransactions,walletById):transactionTeamId(tx,allTransactions,walletById),resolved=inWithdrawalPool(tx)?null:originTeamId||null,holderTeam=teamById.get(String(tx.claimedByTeamId||tx.teamAccountId||'')),holderLabel=tx.status!=='pending'?'Sonuçlandı':awaitingSupport(tx)?'Destek ekibinizde':ownerHeld?'Owner üzerinde':claimed?holderTeam?.displayName||holderTeam?.email||'Bir ekip üzerinde':'Havuzda';
      return {...tx,supportTeamId:resolved,sourceTeamId:resolved,holderLabel};
    }).filter(tx=>{
      if (view==='pool') return inWithdrawalPool(tx)&&currencies.has(tx.currency||'USDT');
      if (view==='inbox') return tx.status==='pending'&&awaitingSupport(tx)&&tx.supportRoutingId===supportAccount.id;
      if (view==='pending'&&tx.status!=='pending' || view==='deposits'&&tx.type!=='deposit') return false;
      if (awaitingSupport(tx)) return tx.supportRoutingId===supportAccount.id;
      if (inWithdrawalPool(tx)) return currencies.has(tx.currency||'USDT');
      return tx.supportTeamId&&assignedIds.has(String(tx.supportTeamId));
    }).sort((a,b)=>(a.status==='pending'?0:1)-(b.status==='pending'?0:1)||new Date(b.createdAt||0)-new Date(a.createdAt||0));
    const query=adminQuery,limit=Math.min(500,Math.max(1,Number(query.searchParams.get('limit')||100))),offset=Math.max(0,Number(query.searchParams.get('offset')||0)),statusFilter=String(query.searchParams.get('status')||''),typeFilter=String(query.searchParams.get('type')||''),teamFilter=String(query.searchParams.get('teamId')||''),search=String(query.searchParams.get('q')||'').trim().toLocaleLowerCase('tr-TR'),filtered=transactions.filter(tx=>{const team=teamById.get(String(tx.supportTeamId)),user=userById.get(String(tx.userId))||{},searchable=`${tx.id} ${user.firstName||''} ${user.lastName||''} ${user.username||''} ${team?.displayName||''} ${team?.email||''} ${tx.holderLabel||''} ${tx.network||''} ${tx.address||''} ${tx.txHash||''}`.toLocaleLowerCase('tr-TR');return (!statusFilter||tx.status===statusFilter)&&(!typeFilter||tx.type===typeFilter)&&(!teamFilter||String(tx.supportTeamId||'')===teamFilter)&&(!search||searchable.includes(search));}),items=filtered.slice(offset,offset+limit).map(tx=>{const team=teamById.get(String(tx.supportTeamId)),user=userById.get(String(tx.userId))||{};return {id:tx.id,type:tx.type,status:tx.status,amount:Number(tx.amount||0),requestedAmount:Number(tx.requestedAmount??tx.amount),receivedAmount:tx.receivedAmount===null||tx.receivedAmount===undefined?null:Number(tx.receivedAmount),currency:tx.currency||'USDT',network:tx.network||'',address:tx.address||'',txHash:tx.txHash||'',memberId:tx.userId,memberName:[user.firstName,user.lastName].filter(Boolean).join(' ').trim()||user.username||String(tx.userId||''),username:user.username||'',teamId:tx.supportTeamId,teamName:team?.displayName||team?.email||(awaitingSupport(tx)?'Destek ekibiniz':'Havuz'),holderLabel:tx.holderLabel||'—',canRouteToAssignedTeam:tx.type==='withdrawal'&&tx.status==='pending'&&(!tx.supportRoutingId||(tx.supportRoutingId===supportAccount.id&&!String(tx.claimedByTeamId||'').startsWith('OWNER:'))),createdAt:tx.createdAt||null,decisionAt:tx.decisionAt||null,decisionBy:tx.decisionBy||null,rejectionReason:tx.rejectionReason||'',secondaryApproval:tx.secondaryApproval||null};});
    return json(res,200,{teams,items,total:filtered.length,limit,offset,readOnly:true,canApproveDepositIncreases:supportPermissions.supportCanApproveDepositIncreases});
  }
  if(new URL(req.url,'http://localhost').pathname==='/api/admin/support/tickets' && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    if(teamAdmin&&!owner&&teamAdmin.role!=='support_staff')return json(res,403,{error:'owner_only',message:'Destek talepleri yalnızca yetkili destek hesabından yönetilir.'});
    let tickets;
    if(pool){const r=await pool.query('SELECT t.id,t.user_id AS "userId",t.subject,t.status,t.assigned_support_id AS "assignedSupportId",t.created_at AS "createdAt",t.updated_at AS "updatedAt",u.email,u.first_name AS "firstName",u.last_name AS "lastName" FROM support_tickets t JOIN users u ON u.id=t.user_id ORDER BY t.updated_at DESC');const ids=r.rows.map(x=>x.id);const m=ids.length?await pool.query('SELECT id,ticket_id AS "ticketId",sender_role AS "senderRole",sender_id AS "senderId",message,attachments,created_at AS "createdAt" FROM support_messages WHERE ticket_id=ANY($1::text[]) ORDER BY created_at',[ids]):{rows:[]};const byId=new Map();for(const msg of m.rows){if(!byId.has(msg.ticketId))byId.set(msg.ticketId,[]);byId.get(msg.ticketId).push(msg);}const accounts=await getTeamAccounts(),accountById=new Map(accounts.map(account=>[String(account.id),account]));tickets=r.rows.map(({email,...ticket})=>({...ticket,assignedSupportName:accountById.get(String(ticket.assignedSupportId||''))?.displayName||accountById.get(String(ticket.assignedSupportId||''))?.email||null,...(owner?{email}:{}),messages:byId.get(ticket.id)||[]}));}
    else{const db=readDb(),users=db.users||[],messages=db.supportMessages||[];tickets=(db.supportTickets||[]).map(t=>{const user=users.find(u=>u.id===t.userId);return {...t,...(user?{user:owner?safeUser(user):safeTeamMember(user)}:{}),messages:messages.filter(m=>m.ticketId===t.id)}});}
    if(owner||teamAdmin?.role==='support_staff'){
      const reports=pool?(await pool.query('SELECT id,team_account_id AS "teamAccountId",team_name AS "teamName",team_email AS "teamEmail",subject,description,image_data AS "imageData",image_mime AS "imageMime",image_name AS "imageName",status,reply,replied_by AS "repliedBy",created_at AS "createdAt",updated_at AS "updatedAt" FROM team_issue_reports ORDER BY updated_at DESC')).rows:(readDb().teamIssueReports||[]);
      const supportAccount=teamAdmin?.role==='support_staff'?(await getTeamAccounts()).find(account=>String(account.id)===String(teamAdmin.adminId)):null,assignedTeamIds=new Set(permissionsForTeamRole('support_staff',supportAccount?.permissions).supportTeamIds.map(String)),visibleReports=owner?reports:reports.filter(issue=>assignedTeamIds.has(String(issue.teamAccountId)));
      const teamTickets=visibleReports.map(issue=>({id:issue.id,userId:issue.teamAccountId,kind:'team_issue',firstName:issue.teamName,email:issue.teamEmail,subject:issue.subject,status:issue.status||'open',createdAt:issue.createdAt,updatedAt:issue.updatedAt,messages:[{id:`${issue.id}-initial`,senderRole:'team',senderId:issue.teamName,message:issue.description,attachments:issue.imageData?[{name:issue.imageName||'ekran-goruntusu',type:issue.imageMime||'image/png',data:issue.imageData}]:[],createdAt:issue.createdAt},...(issue.reply?[{id:`${issue.id}-reply`,senderRole:'admin',senderId:issue.repliedBy||'Owner',message:issue.reply,attachments:[],createdAt:issue.updatedAt}]:[])]}));
      tickets.push(...teamTickets);
    }
    if(teamAdmin?.role==='support_staff'&&!owner) tickets=tickets.filter(ticket=>ticket.kind==='team_issue'||String(ticket.assignedSupportId||'')===String(teamAdmin.adminId));
    return json(res,200,{tickets:tickets.sort((a,b)=>new Date(b.updatedAt)-new Date(a.updatedAt))});
  }
  const teamIssueReplyMatch=new URL(req.url,'http://localhost').pathname.match(/^\/api\/admin\/support\/team-issues\/([^/]+)\/messages$/);
  if(teamIssueReplyMatch&&req.method==='POST'){
    if(!admin)return json(res,401,{error:'unauthorized'});if(!owner&&teamAdmin?.role!=='support_staff')return json(res,403,{error:'owner_only'});
    const id=decodeURIComponent(teamIssueReplyMatch[1]),message=String((await body(req)).message||'').trim().slice(0,4000);if(!message)return json(res,400,{error:'empty_message'});const now=new Date().toISOString();
    if(pool){const accounts=await getTeamAccounts(),supportAccount=accounts.find(account=>String(account.id)===String(teamAdmin?.adminId)),assignedIds=new Set(permissionsForTeamRole('support_staff',supportAccount?.permissions).supportTeamIds.map(String)),issue=(await pool.query('SELECT id,team_account_id AS "teamAccountId" FROM team_issue_reports WHERE id=$1',[id])).rows[0];if(!issue)return json(res,404,{error:'issue_not_found'});if(!owner&&!assignedIds.has(String(issue.teamAccountId)))return json(res,403,{error:'support_team_scope_denied'});const updated=await pool.query("UPDATE team_issue_reports SET reply=$1,replied_by=$2,status='answered',updated_at=$3 WHERE id=$4 RETURNING id",[message,admin.email,now,id]);if(!updated.rows[0])return json(res,404,{error:'issue_not_found'});}
    else{const db=readDb(),issue=(db.teamIssueReports||[]).find(item=>item.id===id);if(!issue)return json(res,404,{error:'issue_not_found'});if(!owner){const supportAccount=(db.teamAccounts||[]).find(account=>String(account.id)===String(teamAdmin?.adminId)),assignedIds=new Set(permissionsForTeamRole('support_staff',supportAccount?.permissions).supportTeamIds.map(String));if(!assignedIds.has(String(issue.teamAccountId)))return json(res,403,{error:'support_team_scope_denied'});}issue.reply=message;issue.repliedBy=admin.email;issue.status='answered';issue.updatedAt=now;writeDb(db);}
    addAudit('team_issue_report_answered',admin.email,{reportId:id});return json(res,201,{ok:true,message:{senderRole:'admin',senderId:admin.email,message,createdAt:now}});
  }
  const adminSupportMatch=new URL(req.url,'http://localhost').pathname.match(/^\/api\/admin\/support\/tickets\/([^/]+)\/messages$/);
  if(adminSupportMatch&&req.method==='POST'){
    if(teamAdmin&&!owner&&teamAdmin.role!=='support_staff')return json(res,403,{error:'owner_only',message:'Destek talepleri yalnızca yetkili destek hesabından yönetilir.'});
    if(!admin)return json(res,401,{error:'unauthorized'});const ticketId=decodeURIComponent(adminSupportMatch[1]),b=await body(req),message=String(b.message||'').trim().slice(0,4000);if(!message)return json(res,400,{error:'empty_message'});
    if(pool){const client=await pool.connect();try{await client.query('BEGIN');const ticket=await client.query("SELECT id,subject,user_id AS \"userId\",assigned_support_id AS \"assignedSupportId\" FROM support_tickets WHERE id=$1 AND status<>'closed' FOR UPDATE",[ticketId]);if(!ticket.rows[0]){await client.query('ROLLBACK');return json(res,404,{error:'ticket_not_found'});}if(teamAdmin?.role==='support_staff'&&String(ticket.rows[0].assignedSupportId||'')!==String(teamAdmin.adminId)){await client.query('ROLLBACK');return json(res,403,{error:'support_ticket_not_assigned',message:'Bu talep başka bir destek hesabına atanmış.'});}const item={id:`MSG-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,ticketId,senderRole:'admin',senderId:admin.email,message,attachments:[],createdAt:new Date().toISOString()};await client.query('INSERT INTO support_messages (id,ticket_id,sender_role,sender_id,message,attachments,created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)',[item.id,ticketId,item.senderRole,item.senderId,item.message,'[]',item.createdAt]);await client.query("UPDATE support_tickets SET status='open',updated_at=$1 WHERE id=$2",[item.createdAt,ticketId]);await client.query('COMMIT');addAudit('support_reply',admin.email,{ticketId});await forwardSupportMessageToTelegram({id:ticketId,subject:ticket.rows[0].subject,userId:ticket.rows[0].userId,userName:'Owner'},item);return json(res,201,{ok:true,message:item});}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
    const db=readDb(),ticket=(db.supportTickets||[]).find(x=>x.id===ticketId&&x.status!=='closed');if(!ticket)return json(res,404,{error:'ticket_not_found'});if(teamAdmin?.role==='support_staff'&&String(ticket.assignedSupportId||'')!==String(teamAdmin.adminId))return json(res,403,{error:'support_ticket_not_assigned',message:'Bu talep başka bir destek hesabına atanmış.'});const item={id:`MSG-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,ticketId,senderRole:'admin',senderId:admin.email,message,attachments:[],createdAt:new Date().toISOString()};db.supportMessages=db.supportMessages||[];db.supportMessages.push(item);ticket.status='open';ticket.updatedAt=item.createdAt;writeDb(db);addAudit('support_reply',admin.email,{ticketId});await forwardSupportMessageToTelegram({...ticket,userName:'Owner'},item);return json(res,201,{ok:true,message:item});
  }
  if(req.url==='/api/admin/kyc' && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'}); const users=await getUsers(); return json(res,200,{requests:users.filter(u=>isProductionUser(u)&&u.kycStatus==='pending').map(u=>({userId:u.id,name:u.kycName,email:u.email,submittedAt:u.kycSubmittedAt,status:u.kycStatus}))});
  }
  if(req.url==='/api/admin/kyc/decision' && req.method==='POST'){
    if(!admin)return json(res,401,{error:'unauthorized'}); const b=await body(req); const id=String(b.userId||''); const decision=['approved','rejected'].includes(b.decision)?b.decision:null; if(!decision)return json(res,400,{error:'invalid_decision'});
    if(pool)await pool.query('UPDATE users SET kyc_status=$1 WHERE id=$2',[decision,id]); else{const db=readDb();const u=db.users.find(x=>x.id===id);if(!u)return json(res,404,{error:'user_not_found'});u.kycStatus=decision;writeDb(db);} addAudit('kyc_decision',admin.email,{userId:id,decision}); return json(res,200,{ok:true,status:decision});
  }
  if(req.url==='/api/admin/transactions/assign-team' && req.method==='POST'){
    if(!owner)return json(res,403,{error:'owner_only'});
    const b=await body(req),id=String(b.transactionId||''),requestedTeamId=String(b.teamAccountId||'').trim()||null;
    if(!id)return json(res,400,{error:'transaction_id_required'});
    const teams=await getTeamAccounts(),target=requestedTeamId?teams.find(item=>String(item.id)===requestedTeamId&&item.active!==false&&!item.deletedAt&&cleanTeamRole(item.accessRole)==='team_admin'):null;
    if(requestedTeamId&&!target)return json(res,400,{error:'invalid_team',message:'Seçilen etkin ekip bulunamadı.'});
    let previousTeamId=null;const now=new Date().toISOString();
    if(pool){const client=await pool.connect();try{await client.query('BEGIN');const locked=await client.query('SELECT type,status,claimed_by_team_id AS "claimedByTeamId",team_account_id AS "teamAccountId",currency,is_synthetic AS "isSynthetic" FROM transactions WHERE id=$1 FOR UPDATE',[id]);const row=locked.rows[0];if(!row){await client.query('ROLLBACK');return json(res,404,{error:'transaction_not_found'});}if(row.type!=='withdrawal'||row.status!=='pending'||row.isSynthetic){await client.query('ROLLBACK');return json(res,409,{error:'withdrawal_not_assignable',message:'Yalnızca bekleyen gerçek çekimlerin ekip ataması değiştirilebilir.'});}if(target&&(target.currency==='TRY'?'TRY':'USDT')!==(row.currency||'USDT')){await client.query('ROLLBACK');return json(res,400,{error:'team_currency_mismatch',message:'Çekim ve ekip para birimleri eşleşmiyor.'});}previousTeamId=row.claimedByTeamId||row.teamAccountId||null;await client.query('UPDATE transactions SET claimed_by_team_id=$1,claimed_at=$2,team_account_id=$1,support_routing_id=CASE WHEN $1::text IS NULL THEN NULL ELSE support_routing_id END,locked_by=NULL,locked_at=NULL WHERE id=$3',[requestedTeamId,requestedTeamId?now:null,id]);await client.query('COMMIT');}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}}
    else{const db=readDb(),row=(db.transactions||[]).find(item=>String(item.id)===id);if(!row)return json(res,404,{error:'transaction_not_found'});if(row.type!=='withdrawal'||row.status!=='pending'||row.isSynthetic)return json(res,409,{error:'withdrawal_not_assignable',message:'Yalnızca bekleyen gerçek çekimlerin ekip ataması değiştirilebilir.'});if(target&&(target.currency==='TRY'?'TRY':'USDT')!==(row.currency||'USDT'))return json(res,400,{error:'team_currency_mismatch',message:'Çekim ve ekip para birimleri eşleşmiyor.'});previousTeamId=row.claimedByTeamId||row.teamAccountId||null;if(!requestedTeamId)row.supportRoutingId=null;row.claimedByTeamId=requestedTeamId;row.claimedAt=requestedTeamId?now:null;row.teamAccountId=requestedTeamId;row.lockedBy=null;row.lockedAt=null;writeDb(db);}
    addAudit(requestedTeamId?'withdrawal_owner_reassigned':'withdrawal_owner_unassigned',owner.email,{transactionId:id,previousTeamAccountId:previousTeamId,teamAccountId:requestedTeamId});return json(res,200,{ok:true,transactionId:id,teamAccountId:requestedTeamId,claimedAt:requestedTeamId?now:null});
  }
  if(req.url==='/api/admin/transactions/claim' && req.method==='POST'){
    if(!admin)return json(res,401,{error:'unauthorized'});
     if(!teamAdmin&&!owner)return json(res,403,{error:'team_admin_required'});
    const b=await body(req),id=String(b.transactionId||'');
    if(!id)return json(res,400,{error:'transaction_id_required'});
     const now=new Date().toISOString(),claimantId=owner?`OWNER:${String(owner.email||'owner').toLowerCase()}`:String(teamAdmin.adminId),claimingForOwner=!!owner;
    if(pool){
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        const lock=await client.query('SELECT type,status,claimed_by_team_id AS "claimedByTeamId",team_account_id AS "teamAccountId",support_routing_id AS "supportRoutingId",is_synthetic AS "isSynthetic" FROM transactions WHERE id=$1 FOR UPDATE',[id]);
        const row=lock.rows[0];
        if(!row){await client.query('ROLLBACK');return json(res,404,{error:'transaction_not_found'});}
        if(row.type!=='withdrawal'||row.status!=='pending'||row.isSynthetic){await client.query('ROLLBACK');return json(res,409,{error:'withdrawal_not_claimable'});}
         if(!claimingForOwner&&!inWithdrawalPool(row)&&String(row.claimedByTeamId||row.teamAccountId||'')!==claimantId){await client.query('ROLLBACK');return json(res,409,{error:'withdrawal_claimed_by_another_team'});}
         await client.query('UPDATE transactions SET claimed_by_team_id=$1,claimed_at=$2,team_account_id=$3,locked_by=NULL,locked_at=NULL WHERE id=$4',[claimantId,now,claimingForOwner?null:claimantId,id]);
        await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    }else{
      const db=readDb(),row=(db.transactions||[]).find(item=>String(item.id)===id);
      if(!row)return json(res,404,{error:'transaction_not_found'});
      if(row.type!=='withdrawal'||row.status!=='pending'||row.isSynthetic)return json(res,409,{error:'withdrawal_not_claimable'});
       if(!claimingForOwner&&!inWithdrawalPool(row)&&String(row.claimedByTeamId||row.teamAccountId||'')!==claimantId)return json(res,409,{error:'withdrawal_claimed_by_another_team'});
       row.claimedByTeamId=claimantId;row.claimedAt=now;row.teamAccountId=claimingForOwner?null:claimantId;row.lockedBy=null;row.lockedAt=null;writeDb(db);
    }
     addAudit(claimingForOwner?'withdrawal_claimed_by_owner':'withdrawal_claimed',admin.email,{transactionId:id,teamAccountId:claimingForOwner?null:claimantId});
     return json(res,200,{ok:true,transactionId:id,claimedByTeamId:claimantId,teamAccountId:claimingForOwner?null:claimantId,claimedAt:now});
  }
  if(req.url==='/api/admin/transactions/release' && req.method==='POST'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    if(!teamAdmin||owner)return json(res,403,{error:'team_admin_required'});
    const b=await body(req),id=String(b.transactionId||'');
    if(!id)return json(res,400,{error:'transaction_id_required'});
    if(pool){
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        const lock=await client.query('SELECT type,status,claimed_by_team_id AS "claimedByTeamId",team_account_id AS "teamAccountId" FROM transactions WHERE id=$1 FOR UPDATE',[id]);
        const row=lock.rows[0];
        if(!row){await client.query('ROLLBACK');return json(res,404,{error:'transaction_not_found'});}
        if(row.type!=='withdrawal'||row.status!=='pending'||String(row.claimedByTeamId||row.teamAccountId||'')!==String(teamAdmin.adminId)){await client.query('ROLLBACK');return json(res,409,{error:'withdrawal_not_owned'});}
        await client.query('UPDATE transactions SET claimed_by_team_id=NULL,claimed_at=NULL,team_account_id=NULL,locked_by=NULL,locked_at=NULL WHERE id=$1',[id]);
        await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    }else{
      const db=readDb(),row=(db.transactions||[]).find(item=>String(item.id)===id);
      if(!row)return json(res,404,{error:'transaction_not_found'});
      if(row.type!=='withdrawal'||row.status!=='pending'||String(row.claimedByTeamId||row.teamAccountId||'')!==String(teamAdmin.adminId))return json(res,409,{error:'withdrawal_not_owned'});
      row.claimedByTeamId=null;row.claimedAt=null;row.teamAccountId=null;row.lockedBy=null;row.lockedAt=null;writeDb(db);
    }
    addAudit('withdrawal_released',admin.email,{transactionId:id,teamAccountId:teamAdmin.adminId});
    return json(res,200,{ok:true,transactionId:id,released:true});
  }
  if(adminQuery.pathname==='/api/admin/transactions/lock' && req.method==='POST'){
    if(!admin)return json(res,401,{error:'unauthorized'}); const b=await body(req); const id=String(b.transactionId||''); const all=await getTransactions(); const tx=all.find(x=>x.id===id); if(!tx||teamAdmin&&!owner&&!(await teamOwnsTransaction(teamAdmin.adminId,tx,all)))return json(res,404,{error:'transaction_not_found'}); if(tx.isSynthetic&&(!requestedTestRunId||tx.testRunId!==requestedTestRunId))return json(res,404,{error:'transaction_not_found'}); if(tx.status!=='pending')return json(res,409,{error:'not_pending',status:tx.status});
    if(isLocked(tx) && tx.lockedBy!==admin.email)return json(res,409,{error:'transaction_locked',lockedBy:tx.lockedBy});
    const now=new Date().toISOString(); if(pool) await pool.query('UPDATE transactions SET locked_by=$1, locked_at=$2 WHERE id=$3',[admin.email,now,id]); else {const db=readDb();const row=db.transactions.find(x=>x.id===id);row.lockedBy=admin.email;row.lockedAt=now;writeDb(db);} txLocks.set(lockKey(id),admin.email); addAudit('transaction_lock',admin.email,{transactionId:id,lockMinutes:TX_CONTROL.lockMinutes}); return json(res,200,{ok:true,lockedBy:admin.email,lockedAt:now,lockMinutes:TX_CONTROL.lockMinutes});
  }
  if(adminQuery.pathname==='/api/admin/transactions/reopen' && req.method==='POST'){
    if(!admin)return json(res,401,{error:'unauthorized'});
    const b=await body(req),id=String(b.transactionId||''),all=await getTransactions(),tx=all.find(x=>x.id===id);
    if(!tx||teamAdmin&&!owner&&!(await teamOwnsTransaction(teamAdmin.adminId,tx,all)))return json(res,404,{error:'transaction_not_found'});
    if(tx.isSynthetic&&(!requestedTestRunId||tx.testRunId!==requestedTestRunId))return json(res,404,{error:'transaction_not_found'});
    if(!['auto-rejected','rejected'].includes(tx.status))return json(res,409,{error:'not_reopenable',status:tx.status});
    const expiresAt=new Date(Date.now()+TX_CONTROL.autoRejectMinutes*60000).toISOString();let reopenTeamId=tx.teamAccountId||null,collateralResult=null;
    if(tx.type==='deposit'&&!reopenTeamId){const wallets=await getWalletAddresses();reopenTeamId=wallets.find(wallet=>wallet.id===tx.walletId)?.teamId||null;}
    if(pool){
      const client=await pool.connect();
      try{
        await client.query('BEGIN');const lock=await client.query('SELECT status FROM transactions WHERE id=$1 FOR UPDATE',[id]);
        if(!lock.rows[0]||!['auto-rejected','rejected'].includes(lock.rows[0].status)){await client.query('ROLLBACK');return json(res,409,{error:'not_reopenable'});}
        if(!tx.isSynthetic&&tx.type==='deposit'&&reopenTeamId){
          const team=await client.query('SELECT collateral_total AS "collateralTotal",currency FROM team_accounts WHERE id=$1 FOR UPDATE',[reopenTeamId]);
          if(team.rows[0]&&Number(team.rows[0].collateralTotal||0)>0){const exposure=await getTeamCollateralExposure(client,reopenTeamId);if(exposure+Number(tx.requestedAmount??tx.amount)>Number(team.rows[0].collateralTotal)+1e-8){await client.query('ROLLBACK');return json(res,409,{error:'team_collateral_limit_exceeded',message:'Bu yatırım talebi yeniden açıldığında ekip teminat sınırı aşılacak.'});}}
        }
        await client.query("UPDATE transactions SET status='pending',decision_by=NULL,decision_at=NULL,locked_by=NULL,locked_at=NULL,expires_at=$1,team_account_id=COALESCE($2,team_account_id) WHERE id=$3",[expiresAt,reopenTeamId,id]);
        if(!tx.isSynthetic&&tx.type==='deposit'&&reopenTeamId){const exposure=await getTeamCollateralExposure(client,reopenTeamId);collateralResult=await syncTeamCollateral({teamId:reopenTeamId,exposure,client,at:new Date().toISOString()});}
        await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');if(error.message==='team_collateral_limit_exceeded')return json(res,409,{error:'team_collateral_limit_exceeded',message:'Bu yatırım talebi yeniden açıldığında ekip teminat sınırı aşılacak.'});throw error;}finally{client.release();}
    }else{
      const db=readDb(),row=db.transactions.find(x=>x.id===id);if(!row||!['auto-rejected','rejected'].includes(row.status))return json(res,409,{error:'not_reopenable'});
      if(!tx.isSynthetic&&tx.type==='deposit'&&reopenTeamId){const account=(db.teamAccounts||[]).find(item=>item.id===reopenTeamId);if(account&&Number(account.collateralTotal||0)>0){const exposure=teamCollateralMetrics(reopenTeamId,db.transactions||[],db.walletAddresses||[],db.depositIntents||[]).collateralExposure;if(exposure+Number(tx.requestedAmount??tx.amount)>Number(account.collateralTotal)+1e-8)return json(res,409,{error:'team_collateral_limit_exceeded',message:'Bu yatırım talebi yeniden açıldığında ekip teminat sınırı aşılacak.'});}}
      row.status='pending';row.decisionBy=null;row.decisionAt=null;row.lockedBy=null;row.lockedAt=null;row.expiresAt=expiresAt;if(reopenTeamId)row.teamAccountId=reopenTeamId;
      if(!tx.isSynthetic&&tx.type==='deposit'&&reopenTeamId){const exposure=teamCollateralMetrics(reopenTeamId,db.transactions||[],db.walletAddresses||[],db.depositIntents||[]).collateralExposure;collateralResult=await syncTeamCollateral({teamId:reopenTeamId,exposure,dbState:db,at:new Date().toISOString()});}
      writeDb(db);
    }
    if(collateralResult?.autoPausedTeamAccountId)addAudit('team_account_collateral_auto_paused',reopenTeamId,{teamAccountId:reopenTeamId,transactionId:id});
    addAudit('transaction_reopen',admin.email,{transactionId:id,expiresAt});return json(res,200,{ok:true,status:'pending',expiresAt});
  }
  if(adminQuery.pathname==='/api/admin/transactions/decision' && req.method==='POST'){
     if(!admin)return json(res,401,{error:'unauthorized'}); const b=await body(req,1.2e6); const id=String(b.transactionId||''); const decision=['approved','rejected'].includes(b.decision)?b.decision:null; if(!decision)return json(res,400,{error:'invalid_decision'});
       const all=await getTransactions(); const tx=all.find(x=>x.id===id); if(!tx||teamAdmin&&!owner&&!(await teamOwnsTransaction(teamAdmin.adminId,tx,all)))return json(res,404,{error:'transaction_not_found'}); if(tx.isSynthetic&&(!requestedTestRunId||tx.testRunId!==requestedTestRunId))return json(res,404,{error:'transaction_not_found'}); if(tx.status!=='pending')return json(res,409,{error:'already_processed',status:tx.status});
     const ownerThirdApproval=!!(owner&&tx.type==='deposit'&&tx.secondaryApproval?.kind==='deposit_amount_increase'&&tx.secondaryApproval?.status==='owner_pending');
     const teamCanRevisePendingDepositIncrease=!!(teamAdmin&&!owner&&teamAdmin.role==='team_admin'&&decision==='approved'&&tx.type==='deposit'&&tx.secondaryApproval?.kind==='deposit_amount_increase'&&['pending','returned_to_team'].includes(tx.secondaryApproval?.status)&&String(tx.secondaryApproval.teamAccountId||'')===String(teamAdmin.adminId));
     if(['pending','owner_pending'].includes(tx.secondaryApproval?.status)&&!owner&&!teamCanRevisePendingDepositIncrease)return json(res,409,{error:'secondary_approval_pending',message:tx.secondaryApproval.status==='owner_pending'?'Destek ekibi ikinci onayı tamamladı. Üçüncü onay Owner tarafından verilebilir.':'Bu yatırım tutarı artışı ikinci onay bekliyor. Kararı Owner veya yetkili destek ekibi verebilir.'});
    if(isLocked(tx) && tx.lockedBy!==admin.email)return json(res,409,{error:'transaction_locked',lockedBy:tx.lockedBy});
     const rejectionReason=String(b.rejectionReason||'').trim().slice(0,600);const requestedAmount=Number(tx.requestedAmount??tx.requested_amount??tx.amount); const rawApproved=b.approvedAmount; const stagedAmount=tx.secondaryApproval?.kind==='deposit_amount_increase'?Number(tx.secondaryApproval.proposedAmount):null;const submittedApprovedAmount=decision==='approved'&&rawApproved!==undefined&&rawApproved!==null&&rawApproved!==''?Number(rawApproved):null;if(teamAdmin&&!owner&&tx.type==='withdrawal'&&submittedApprovedAmount!==null&&Math.abs(submittedApprovedAmount-requestedAmount)>1e-8){addAudit('team_withdrawal_amount_change_blocked',admin.email,{transactionId:id,teamAccountId:teamAdmin.adminId,requestedAmount,submittedAmount:submittedApprovedAmount});return json(res,403,{error:'team_withdrawal_amount_change_forbidden',message:'Ekip hesabı çekim tutarını değiştiremez; yalnızca talep edilen tutarı onaylayabilir.'});}const approvedAmount=decision==='approved'?(teamAdmin&&!owner&&tx.type==='withdrawal'?requestedAmount:submittedApprovedAmount??(['pending','owner_pending'].includes(tx.secondaryApproval?.status)?stagedAmount:Number(tx.amount))):Number(tx.amount);if(decision==='approved'&&(!Number.isFinite(approvedAmount)||approvedAmount<=0))return json(res,400,{error:'invalid_approved_amount'});
     const approvalWallets=await getWalletAddresses(),approvalWalletById=new Map(approvalWallets.map(wallet=>[wallet.id,wallet])),teamAccounts=await getTeamAccounts(),ownerWithdrawalApproval=!!(owner&&tx.type==='withdrawal'&&decision==='approved'&&!tx.isSynthetic),requestedTeamAccountId=ownerWithdrawalApproval?String(b.teamAccountId||'').trim():'',selectedApprovalTeam=requestedTeamAccountId?teamAccounts.find(account=>String(account.id)===requestedTeamAccountId&&account.active!==false&&!account.deletedAt&&cleanTeamRole(account.accessRole)==='team_admin'):null;
     if(ownerWithdrawalApproval&&!requestedTeamAccountId)return json(res,400,{error:'team_account_required',message:'Çekimi hangi ekibin adına onaylayacağınızı seçin.'});
     if(requestedTeamAccountId&&!selectedApprovalTeam)return json(res,400,{error:'invalid_team',message:'Seçilen etkin ekip bulunamadı.'});
     if(ownerWithdrawalApproval&&selectedApprovalTeam&&(selectedApprovalTeam.currency==='TRY'?'TRY':'USDT')!==(tx.currency==='TRY'?'TRY':'USDT'))return json(res,400,{error:'team_currency_mismatch',message:'Çekim ve ekip para birimleri eşleşmiyor.'});
     const resolvedTeamAccountId=ownerWithdrawalApproval?requestedTeamAccountId:(transactionTeamId(tx,all,approvalWalletById)||(teamAdmin&&!owner?teamAdmin.adminId:null)),approvalTeam=resolvedTeamAccountId?teamAccounts.find(account=>account.id===resolvedTeamAccountId):null,depositSettings=await getDepositSettings(),bankTransfer=tx.network==='BANK',payoutTxHash=tx.type==='withdrawal'&&decision==='approved'&&!tx.isSynthetic&&!bankTransfer?(String(b.payoutTxHash||'').trim()||null):null,payoutTxHashRequired=tx.type==='withdrawal'&&!tx.isSynthetic&&!bankTransfer&&!!resolvedTeamAccountId&&depositSettings.requireWithdrawalTxHash!==false,chainVerificationRequired=!bankTransfer&&(approvalTeam?approvalTeam.requireChainVerification!==false:true)&&!(tx.type==='deposit'&&!tx.txHash&&!depositSettings.requireTxId)&&!(tx.type==='withdrawal'&&!payoutTxHash&&!!resolvedTeamAccountId&&!payoutTxHashRequired);
     if(teamCanRevisePendingDepositIncrease){if(!Number.isFinite(stagedAmount)||stagedAmount<=requestedAmount+1e-8)return json(res,409,{error:'secondary_approval_data_invalid'});if(!Number.isFinite(approvedAmount)||approvedAmount<=requestedAmount+1e-8)return json(res,400,{error:'secondary_approval_amount_must_exceed_requested',message:'Yeni tutar, ilk yatırım talebinden yüksek olmalıdır.'});if(tx.secondaryApproval.status==='pending'&&Math.abs(approvedAmount-stagedAmount)<=1e-8)return json(res,409,{error:'secondary_approval_amount_unchanged',message:'Bu tutar zaten ikinci onay bekliyor. Değişiklik için farklı bir tutar girin.'});if(!resolvedTeamAccountId||String(resolvedTeamAccountId)!==String(teamAdmin.adminId))return json(res,403,{error:'team_assignment_required'});}
     if(['pending','owner_pending'].includes(tx.secondaryApproval?.status)&&owner&&decision==='approved'&&Math.abs(approvedAmount-stagedAmount)>1e-8)return json(res,400,{error:'secondary_approval_amount_mismatch',message:'Onay yalnızca ekip yöneticisinin talep ettiği tutar için verilebilir.'});
    if(teamAdmin&&!owner&&teamAdmin.role==='team_admin'&&decision==='approved'&&tx.type==='deposit'&&approvedAmount>requestedAmount+1e-8){
      if(!resolvedTeamAccountId||String(resolvedTeamAccountId)!==String(teamAdmin.adminId))return json(res,403,{error:'team_assignment_required'});
       const revising=teamCanRevisePendingDepositIncrease,expectedStageStatus=tx.secondaryApproval?.status;
      if(revising&&String(tx.secondaryApproval.teamAccountId||'')!==String(resolvedTeamAccountId))return json(res,403,{error:'team_assignment_required'});
       const requestedAt=new Date().toISOString(),secondaryApproval=revising?{...tx.secondaryApproval,status:'pending',proposedAmount:approvedAmount,revisedBy:teamAdmin.email,revisedAt:requestedAt,revisionCount:Number(tx.secondaryApproval.revisionCount||0)+1,returnedAt:null,returnedBy:null,ownerPendingReason:null}:{kind:'deposit_amount_increase',status:'pending',teamAccountId:resolvedTeamAccountId,requestedBy:teamAdmin.email,requestedAt,requestedAmount,proposedAmount:approvedAmount};
      if(pool){
        const saved=revising
           ?await pool.query("UPDATE transactions SET secondary_approval=$1::jsonb,locked_by=NULL,locked_at=NULL WHERE id=$2 AND status='pending' AND secondary_approval->>'status'=$5 AND secondary_approval->>'kind'='deposit_amount_increase' AND secondary_approval->>'teamAccountId'=$3 AND (secondary_approval->>'proposedAmount')::numeric=$4 RETURNING id",[JSON.stringify(secondaryApproval),id,resolvedTeamAccountId,stagedAmount,expectedStageStatus])
          :await pool.query("UPDATE transactions SET secondary_approval=$1::jsonb,locked_by=NULL,locked_at=NULL WHERE id=$2 AND status='pending' AND secondary_approval IS NULL RETURNING id",[JSON.stringify(secondaryApproval),id]);
        if(!saved.rowCount)return json(res,409,{error:'secondary_approval_already_requested',message:'İkinci onay durumu değişti. Sayfayı yenileyip tekrar deneyin.'});
      }else{
        const db=readDb(),row=(db.transactions||[]).find(item=>String(item.id)===id);
        if(!row||row.status!=='pending')return json(res,409,{error:'already_processed'});
        if(revising){
           if(row.secondaryApproval?.status!==expectedStageStatus||!['pending','returned_to_team'].includes(row.secondaryApproval?.status)||row.secondaryApproval?.kind!=='deposit_amount_increase'||String(row.secondaryApproval.teamAccountId||'')!==String(resolvedTeamAccountId)||Math.abs(Number(row.secondaryApproval.proposedAmount)-stagedAmount)>1e-8)return json(res,409,{error:'secondary_approval_already_requested'});
          row.secondaryApproval=secondaryApproval;
        }else{
          if(row.secondaryApproval?.status==='pending')return json(res,409,{error:'secondary_approval_already_requested'});
          row.secondaryApproval=secondaryApproval;
        }
        row.lockedBy=null;row.lockedAt=null;writeDb(db);
      }
      addAudit(revising?'team_deposit_increase_secondary_approval_revised':'team_deposit_increase_secondary_approval_requested',teamAdmin.email,{transactionId:id,teamAccountId:resolvedTeamAccountId,previousProposedAmount:revising?stagedAmount:null,requestedAmount,proposedAmount:approvedAmount});
      return json(res,202,{ok:true,status:'pending',requiresSecondaryApproval:true,secondaryApproval,message:revising?'Yeni yatırım tutarı kaydedildi. Owner veya yetkili destek ekibinin ikinci onayını bekliyor.':'Tutar artışı kaydedildi. Yatırım Owner veya yetkili destek ekibinin ikinci onayını bekliyor.'});
    }
    const payoutWalletId=tx.type==='withdrawal'&&decision==='approved'&&!tx.isSynthetic&&resolvedTeamAccountId?String(b.payoutWalletId||''):null,payoutWallet=payoutWalletId?approvalWalletById.get(payoutWalletId):null;
    if(payoutWalletId&&(!payoutWallet||payoutWallet.active===false||String(payoutWallet.teamId||'')!==String(resolvedTeamAccountId)))return json(res,400,{error:'invalid_payout_wallet',message:'Yalnızca bu ekibe ait etkin bir ödeme cüzdanı seçebilirsiniz.'});
     if(tx.type==='withdrawal'&&decision==='approved'&&!tx.isSynthetic&&resolvedTeamAccountId&&!payoutWalletId)return json(res,400,{error:'payout_wallet_required',message:'Çekimi ödediğiniz ekibe ait cüzdanı seçin. Banka çekimlerinde de ödeme hesabını belirtin.'});
    let payoutReceiptData=null,payoutReceiptMime=null,payoutReceiptName=null;
    if(tx.type==='withdrawal'&&decision==='approved'&&!tx.isSynthetic&&b.payoutReceiptData){const raw=String(b.payoutReceiptData),match=raw.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);if(!match||match[2].length>900000)return json(res,400,{error:'invalid_payout_receipt',message:'Dekont PNG, JPG veya WEBP olmalı ve 650 KB sınırını aşmamalı.'});payoutReceiptMime=match[1];payoutReceiptData=raw;payoutReceiptName=String(b.payoutReceiptName||'dekont').replace(/[\\/\0\r\n]/g,'_').slice(0,120);}
    if(payoutTxHashRequired&&!payoutTxHash)return json(res,400,{error:'payout_tx_hash_required',message:'Çekim onayı için gönderim TX hash zorunludur.'});
    if(payoutTxHash&&payoutTxHash.length<16)return json(res,400,{error:'payout_tx_hash_required',message:'Gönderim işlem kimliğini kontrol edin.'});
    const chainCheckApplies=decision==='approved'&&!tx.isSynthetic&&!bankTransfer&&['deposit','withdrawal'].includes(tx.type);
    if(chainCheckApplies){
      const transferHash=tx.type==='withdrawal'?payoutTxHash:String(tx.txHash||'').trim();
      if(chainVerificationRequired&&!transferHash)return json(res,400,{error:'chain_transfer_required',message:tx.type==='withdrawal'?'Ödemeyi zincirde doğrulamak için çekim işlem kimliğini girin.':'Yatırımın zincir işlem kimliği bulunamadı.'});
      if(transferHash&&all.some(item=>item.id!==tx.id&&item.txHash&&item.txHash.toLowerCase()===transferHash.toLowerCase()))return json(res,409,{error:'chain_transfer_already_used',message:'Bu zincir işlem kimliği başka bir işlemde kullanılmış.'});
      if(chainVerificationRequired){
        const verification=await verifyUsdtTransfer({network:tx.network,txHash:transferHash,recipient:tx.address,amount:tx.type==='deposit'&&tx.currency==='TRY'?Number(tx.paymentAmountUsdt||0):approvedAmount});
        addAudit('chain_transfer_check',admin.email,{transactionId:id,network:tx.network,type:tx.type,txHash:transferHash,status:verification.status,reason:verification.reason,blockNumber:verification.blockNumber||null});
        if(verification.status!=='verified')return json(res,409,{error:'chain_transfer_unverified',message:chainVerificationMessage(verification.reason,tx.network)});
      }
    }
    // Balance is checked under the user's row lock inside the approval transaction below; avoid a stale pre-lock read.
    const decisionAt=new Date().toISOString(); const amountChanged=Math.abs(approvedAmount-requestedAmount)>1e-8; const secondaryApprovalDecisionUpdate=['pending','owner_pending'].includes(tx.secondaryApproval?.status)?{...tx.secondaryApproval,status:decision==='approved'?'approved':'rejected',decidedBy:admin.email,decidedAt:decisionAt,...(ownerThirdApproval?{ownerThirdDecision:decision,ownerThirdDecisionBy:admin.email,ownerThirdDecisionAt:decisionAt,ownerApprovalStage:3}:{})}:null;
    let decisionTeamAccountId=resolvedTeamAccountId||null;
    if(!pool&&decision==='approved'&&tx.type==='deposit'&&!tx.isSynthetic){const distribution=await getInvestmentDistributionSettings(),usage=investmentDistributionUsage(all,approvalWallets,await getDepositIntents(),tx.id),limit=investmentLimitError(distribution,usage,decisionTeamAccountId,approvedAmount,tx.currency||'USDT');if(limit)return json(res,409,{error:limit.error,scope:limit.scope,kind:limit.kind,message:investmentLimitMessage(limit,tx.currency||'USDT')});}
    let decisionResult;
    if(pool){const client=await pool.connect(); try {await client.query('BEGIN'); const lock=await client.query("SELECT status, locked_by FROM transactions WHERE id=$1 FOR UPDATE",[id]); if(!lock.rows[0]||lock.rows[0].status!=='pending'){await client.query('ROLLBACK');return json(res,409,{error:'already_processed'});} if(lock.rows[0].locked_by&&lock.rows[0].locked_by!==admin.email){await client.query('ROLLBACK');return json(res,409,{error:'transaction_locked',lockedBy:lock.rows[0].locked_by});} if(decision==='approved'&&tx.type==='deposit'&&!tx.isSynthetic){await client.query('SELECT pg_advisory_xact_lock($1)',[3912048]);const freshTransactions=await getTransactions(client),freshSettings=await getInvestmentDistributionSettings(client),freshIntents=await getDepositIntents(client),freshUsage=investmentDistributionUsage(freshTransactions,approvalWallets,freshIntents,tx.id),limit=investmentLimitError(freshSettings,freshUsage,decisionTeamAccountId,approvedAmount,tx.currency||'USDT');if(limit)throw new Error(`investment_distribution_limit:${limit.scope}:${limit.kind}`);} if(decision==='approved'&&tx.type==='withdrawal'){const lockedUser=await client.query('SELECT balance FROM users WHERE id=$1 FOR UPDATE',[tx.userId]);if(!lockedUser.rows[0]||approvedAmount>Number(lockedUser.rows[0].balance||0)){await client.query('ROLLBACK');return json(res,409,{error:'insufficient_balance_at_approval'});}} decisionResult=await applyTransactionDecision({tx,decision,approvedAmount,actor:admin.email,decisionAt,payoutTxHash,rejectionReason,client,teamAccountId:decisionTeamAccountId,payoutWalletId,payoutReceiptData,payoutReceiptMime,payoutReceiptName,secondaryApprovalUpdate:secondaryApprovalDecisionUpdate,ownerThirdApproval}); await client.query('COMMIT');} catch(e){await client.query('ROLLBACK');if(e.message.startsWith('investment_distribution_limit:')){const [,scope,kind]=e.message.split(':'),limit={error:'investment_distribution_limit',scope,kind};return json(res,409,{...limit,message:investmentLimitMessage(limit,tx.currency||'USDT')});}if(e.message==='team_collateral_limit_exceeded')return json(res,409,{error:'team_collateral_limit_exceeded',message:'Bu yatırım onaylandığında ekibin teminat sınırı aşılacak.'});if(e.message==='team_investment_capacity_exceeded')return json(res,409,{error:'team_investment_capacity_exceeded',message:'Bu yatırım tutarı teminatınızı aştığı için onay verilemiyor. Lütfen çekim ödeyip teminat tutarınızı bu yatırımın tutarına yükseltin.'});if(e.message==='team_cash_payout_exceeded')return json(res,409,{error:'team_cash_payout_exceeded',message:'Ekip kasasında bu çekimi karşılayacak kullanılabilir bakiye yok. Yalnızca kasadaki tutar kadar ödeme onaylanabilir.'});throw e;} finally{client.release();}}
    else{const db=readDb();const row=db.transactions.find(x=>x.id===id);if(!row||row.status!=='pending')return json(res,409,{error:'already_processed'});if(row.lockedBy&&row.lockedBy!==admin.email&&isLocked(row))return json(res,409,{error:'transaction_locked',lockedBy:row.lockedBy});try{decisionResult=await applyTransactionDecision({tx,decision,approvedAmount,actor:admin.email,decisionAt,payoutTxHash,rejectionReason,dbState:db,teamAccountId:decisionTeamAccountId,payoutWalletId,payoutReceiptData,payoutReceiptMime,payoutReceiptName,secondaryApprovalUpdate:secondaryApprovalDecisionUpdate,ownerThirdApproval});}catch(e){if(e.message==='negative_balance')return json(res,409,{error:'negative_balance_at_approval'});if(e.message==='team_collateral_limit_exceeded')return json(res,409,{error:'team_collateral_limit_exceeded',message:'Bu yatırım onaylandığında ekibin teminat sınırı aşılacak.'});if(e.message==='team_investment_capacity_exceeded')return json(res,409,{error:'team_investment_capacity_exceeded',message:'Bu yatırım tutarı teminatınızı aştığı için onay verilemiyor. Lütfen çekim ödeyip teminat tutarınızı bu yatırımın tutarına yükseltin.'});if(e.message==='team_cash_payout_exceeded')return json(res,409,{error:'team_cash_payout_exceeded',message:'Ekip kasasında bu çekimi karşılayacak kullanılabilir bakiye yok. Yalnızca kasadaki tutar kadar ödeme onaylanabilir.'});throw e;}writeDb(db);}
    if(decisionResult?.autoPausedTeamAccountId)addAudit('team_account_collateral_auto_paused',decisionResult.autoPausedTeamAccountId,{teamAccountId:decisionResult.autoPausedTeamAccountId,transactionId:id,approvedAmount});
    if(decisionResult?.autoResumedTeamAccountId)addAudit('team_account_collateral_auto_resumed',decisionResult.autoResumedTeamAccountId,{teamAccountId:decisionResult.autoResumedTeamAccountId,transactionId:id,approvedAmount});
    const chainVerificationBypassed=chainCheckApplies&&!chainVerificationRequired;if(chainVerificationBypassed)addAudit('transaction_chain_verification_bypassed',admin.email,{transactionId:id,teamAccountId:resolvedTeamAccountId,type:tx.type,network:tx.network,txHash:payoutTxHash||tx.txHash||null});
    if(ownerThirdApproval)addAudit('owner_third_deposit_increase_decision',admin.email,{transactionId:id,teamAccountId:resolvedTeamAccountId,decision,requestedAmount,approvedAmount,teamCollateralOverride:decision==='approved',supportSecondApprovedBy:tx.secondaryApproval?.supportApprovedBy||tx.secondaryApproval?.decidedBy||null,stage:3});
    addAudit('transaction_decision',admin.email,{transactionId:id,userId:tx.userId,type:tx.type,decision,requestedAmount,approvedAmount,amountChanged,payoutTxHash,payoutTxHashRequired:chainCheckApplies?tx.type==='withdrawal'&&payoutTxHashRequired:null,teamAccountId:resolvedTeamAccountId,chainVerificationRequired:chainCheckApplies?chainVerificationRequired:null,chainVerificationBypassed,secondApprovalBy:tx.secondaryApproval?.status==='pending'?admin.email:null,secondApprovalKind:tx.secondaryApproval?.kind||null}); return json(res,200,{ok:true,status:decision,decisionBy:admin.email,decisionAt,requestedAmount,approvedAmount,amountChanged,payoutTxHash,payoutTxHashRequired:chainCheckApplies?tx.type==='withdrawal'&&payoutTxHashRequired:null,teamAccountId:resolvedTeamAccountId,chainVerificationRequired:chainCheckApplies?chainVerificationRequired:null,chainVerificationBypassed});
  }
  if(req.url==='/api/admin/audit' && req.method==='GET'){
    if(!admin)return json(res,401,{error:'unauthorized'}); return json(res,200,{audit:await getAuditLog()});
  }

  if(req.url.startsWith('/api/auth/check-username') && req.method==='GET'){
    const q=new URL(req.url,'http://localhost').searchParams; const username=String(q.get('username')||'').trim().toLowerCase().replace(/^@/,'');
    if(!/^[a-z0-9_]{3,20}$/.test(username)) return json(res,200,{available:false,valid:false,error:'invalid_username'});
    if(rateLimited(req,res,'check-username',40,60000))return; return json(res,200,{available:!(await usernameTaken(username)),valid:true});
  }
  if(req.url==='/api/auth/register' && req.method==='POST'){
    if(rateLimited(req,res,'register',10,3600000))return;
    const b=await body(req); const first=String(b.firstName||'').trim(); const last=String(b.lastName||'').trim(); const username=String(b.username||'').trim().toLowerCase().replace(/^@/,''); const email=String(b.email||'').trim().toLowerCase(); const phone=normalizePhone(b.phone); const password=String(b.password||''); const referralCode=String(b.referralCode||'').trim().toUpperCase();
    if(first.length<2 || last.length<2) return json(res,400,{error:'invalid_name'});
    if(!/^[a-z0-9_]{3,20}$/.test(username)) return json(res,400,{error:'invalid_username'});
    if(!validEmail(email)) return json(res,400,{error:'invalid_email'});
    if(!validPhone(phone)) return json(res,400,{error:'invalid_phone',message:'Telefon +90XXXXXXXXXX formatında olmalı.'});
    if(password.length<8) return json(res,400,{error:'weak_password'});
    const clash=await findRegistrationConflict(email,phone,username);
    if(clash==='email') return json(res,409,{error:'email_exists'});
    if(clash==='phone') return json(res,409,{error:'phone_exists'});
    if(clash==='username') return json(res,409,{error:'username_exists',message:'Bu kullanıcı adı zaten kullanılıyor.'});
    const user={id:await makeUniqueUserId(),firstName:first,lastName:last,username,email,phone,passwordHash:await hashPasswordAsync(password),role:'user',balance:0,referralEarnings:0,referralCode:`SAFE-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,twoFactorEnabled:false,phoneVerified:false,emailVerified:false,createdAt:new Date().toISOString()};
    if(referralCode) user.referredBy=referralCode;
    try{await insertUser(user);}catch(error){if(error&&error.code==='23505')return json(res,409,{error:'account_exists',message:'Bu bilgilerle bir hesap zaten mevcut.'});throw error;}
    const t=await createMemberSession(user.id);
    return json(res,201,{token:t,user:safeUser(user),expiresIn:TTL/1000});
  }

  if(req.url==='/api/auth/login' && req.method==='POST'){
    const b=await body(req); const identifier=String(b.email||b.phone||'').trim(); const password=String(b.password||'');
    const throttleKeys=loginThrottleKeys(req,'member',identifier),blocked=await rejectThrottledLogin(req,res,'member',identifier);if(blocked)return blocked;
    const normalized=normalizePhone(identifier);
    const loginName=identifier.toLowerCase().replace(/^@/,'');
    const u=await findUserForLogin(loginName,normalized);
    const passwordOk=await verifyPasswordAsync(password,u?u.passwordHash:DUMMY_PASSWORD_HASH);
    const valid=!!u&&passwordOk;
    if(!valid){await recordLoginFailure(throttleKeys);return json(res,401,{error:'invalid_credentials'});}
    if(u.securityStatus==='locked') return json(res,403,{error:'account_locked',message:'Hesabınız güvenlik nedeniyle kilitlenmiştir.'});
    if(u.securityStatus==='suspended') return json(res,403,{error:'account_suspended',message:'Hesabınız yönetici tarafından askıya alınmıştır.'});
    if(u.twoFactorEnabled&&u.totpSecret){
      const code=String(b.code||b.totp||'').replace(/\s+/g,'');
      if(!code)return json(res,401,{error:'2fa_required',twoFactorRequired:true,message:'Hesabınızda iki adımlı doğrulama açık. Doğrulama kodunu girin.'});
      const codeOk=/^\d{6}$/.test(code)&&await consumeLoginTotp(u.totpSecret,'member:'+u.id,code);
      if(!codeOk){await recordLoginFailure(throttleKeys);return json(res,401,{error:'invalid_2fa_code',message:'Doğrulama kodu hatalı veya süresi dolmuş.'});}
    }
    await clearAccountLoginFailures(throttleKeys);
    const t=await createMemberSession(u.id);
    return json(res,200,{token:t,user:safeUser(u),expiresIn:TTL/1000});
  }

  if(req.url==='/api/auth/send-verification' && req.method==='POST'){
    return json(res,503,{ok:false,error:'verification_provider_not_configured',message:'E-posta veya SMS doğrulama sağlayıcısı henüz yapılandırılmadı.'});
  }
  if(req.url==='/api/auth/verify' && req.method==='POST'){
    const b=await body(req); const type=b.type==='phone'?'phone':'email'; const value=String(b.value||'').trim().toLowerCase(); const code=String(b.code||''); const key=`${type}:${value}`; const item=verificationCodes.get(key);
    if(!item || item.expires<Date.now() || item.code!==code) return json(res,400,{error:'invalid_code'});
    verificationCodes.delete(key); return json(res,200,{ok:true,verified:true,type});
  }

  if(req.url==='/api/auth/forgot-password' && req.method==='POST'){
    return json(res,503,{ok:false,error:'email_provider_not_configured',message:'Şifre sıfırlama e-postası şu anda gönderilemiyor; e-posta sağlayıcısı yapılandırılmalı.'});
  }

  // Self-contained password-reset flow (works on any Node host, incl. Render — no Netlify/email dependency required).
  // action=send -> generates a 6-digit code (10 min TTL). action=verify -> checks the code and, if newPassword is
  // provided, updates the real user's password hash server-side (the client must never mutate passwords itself).
  if(req.url==='/api/password-reset' && req.method==='POST'){
    const b=await body(req); const action=String(b.action||''); const email=String(b.email||'').trim().toLowerCase();
    if(!validEmail(email)) return json(res,400,{error:'invalid_email'});
    if(action==='send'){
      return json(res,503,{ok:false,error:'email_provider_not_configured',message:'Şifre sıfırlama e-postası şu anda gönderilemiyor; e-posta sağlayıcısı yapılandırılmalı.'});
    }
    if(action==='verify'){
      const code=String(b.code||'').trim(); const newPassword=b.newPassword!==undefined?String(b.newPassword):null;
      if(!/^\d{6}$/.test(code)) return json(res,400,{error:'invalid_code'});
      const record=passwordResetCodes.get(email);
      if(!record || Date.now()>record.expires) return json(res,400,{error:'code_expired'});
      if(record.attempts>=5) return json(res,429,{error:'too_many_attempts'});
      const hash=crypto.createHash('sha256').update(`${email}:${code}`).digest('hex');
      if(hash!==record.codeHash){ record.attempts++; return json(res,400,{error:'invalid_code'}); }
      if(newPassword!==null){
        if(newPassword.length<8) return json(res,400,{error:'weak_password'});
        const u=await findUserByEmail(email);
        if(u){
          const newHash=hashPassword(newPassword);
          if(pool) await pool.query('UPDATE users SET password_hash=$1 WHERE id=$2',[newHash,u.id]);
          else { const db=readDb(); const row=db.users.find(x=>x.id===u.id); if(row){ row.passwordHash=newHash; writeDb(db); } }
          await destroyUserSessions(u.id); // force re-login everywhere
          addAudit('password_reset_completed','system',{userId:u.id});
        }
        passwordResetCodes.delete(email);
        return json(res,200,{ok:true,status:'reset'});
      }
      record.verified=true; return json(res,200,{ok:true,status:'verified'});
    }
    return json(res,400,{error:'unknown_action'});
  }

  const uid=await auth(req);
  if(req.url==='/api/support/tickets' && req.method==='GET'){
    if(!uid)return json(res,401,{error:'unauthorized'});
    if(pool){const r=await pool.query('SELECT id,user_id AS "userId",subject,status,created_at AS "createdAt",updated_at AS "updatedAt" FROM support_tickets WHERE user_id=$1 ORDER BY updated_at DESC',[uid]);const ids=r.rows.map(x=>x.id);const m=ids.length?await pool.query('SELECT id,ticket_id AS "ticketId",sender_role AS "senderRole",sender_id AS "senderId",message,attachments,created_at AS "createdAt" FROM support_messages WHERE ticket_id=ANY($1::text[]) ORDER BY created_at',[ids]):{rows:[]};const byId=new Map();for(const msg of m.rows){if(!byId.has(msg.ticketId))byId.set(msg.ticketId,[]);byId.get(msg.ticketId).push(msg);}return json(res,200,{tickets:r.rows.map(x=>({...x,messages:byId.get(x.id)||[]}))});}
    const db=readDb();return json(res,200,{tickets:(db.supportTickets||[]).filter(x=>x.userId===uid).map(t=>({...t,messages:(db.supportMessages||[]).filter(m=>m.ticketId===t.id)})).sort((a,b)=>new Date(b.updatedAt)-new Date(a.updatedAt))});
  }
  if(req.url==='/api/support/tickets' && req.method==='POST'){
    if(!uid)return json(res,401,{error:'unauthorized'});const b=await body(req,6e6),subject=String(b.subject||'').trim().slice(0,160),message=String(b.message||'').trim().slice(0,4000),attachments=cleanSupportAttachments(b.attachments);if(subject.length<3||(!message&&!attachments.length))return json(res,400,{error:'invalid_ticket'});
    const user=await findUserById(uid),now=new Date().toISOString(),ticket={id:`SUP-${crypto.randomBytes(7).toString('hex').toUpperCase()}`,userId:uid,userName:[user?.firstName,user?.lastName].filter(Boolean).join(' ')||uid,subject,status:'open',createdAt:now,updatedAt:now},item={id:`MSG-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,ticketId:ticket.id,senderRole:'user',senderId:uid,message,attachments,createdAt:now};
    if(pool){const client=await pool.connect();try{await client.query('BEGIN');await client.query('INSERT INTO support_tickets (id,user_id,subject,status,assigned_support_id,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',[ticket.id,uid,ticket.subject,ticket.status,null,now,now]);await client.query('INSERT INTO support_messages (id,ticket_id,sender_role,sender_id,message,attachments,created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)',[item.id,ticket.id,item.senderRole,item.senderId,item.message,JSON.stringify(attachments),now]);await client.query('COMMIT');}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
    else{const db=readDb();db.supportTickets=db.supportTickets||[];db.supportMessages=db.supportMessages||[];db.supportTickets.unshift(ticket);db.supportMessages.push(item);writeDb(db);}
    await forwardSupportMessageToTelegram(ticket,item);
    return json(res,201,{ok:true,ticket:{...ticket,messages:[item]}});
  }
  const memberSupportMatch=new URL(req.url,'http://localhost').pathname.match(/^\/api\/support\/tickets\/([^/]+)(?:\/(messages|close))?$/);
  if(memberSupportMatch){
    if(!uid)return json(res,401,{error:'unauthorized'});const ticketId=decodeURIComponent(memberSupportMatch[1]),sub=memberSupportMatch[2]||'';
    if(!sub&&req.method==='GET'){
      if(pool){const r=await pool.query('SELECT id,user_id AS "userId",subject,status,created_at AS "createdAt",updated_at AS "updatedAt" FROM support_tickets WHERE id=$1 AND user_id=$2',[ticketId,uid]);if(!r.rows[0])return json(res,404,{error:'ticket_not_found'});const m=await pool.query('SELECT id,ticket_id AS "ticketId",sender_role AS "senderRole",sender_id AS "senderId",message,attachments,created_at AS "createdAt" FROM support_messages WHERE ticket_id=$1 ORDER BY created_at',[ticketId]);return json(res,200,{ticket:{...r.rows[0],messages:m.rows}});}
      const db=readDb(),ticket=(db.supportTickets||[]).find(x=>x.id===ticketId&&x.userId===uid);if(!ticket)return json(res,404,{error:'ticket_not_found'});return json(res,200,{ticket:{...ticket,messages:(db.supportMessages||[]).filter(m=>m.ticketId===ticketId)}});
    }
    if(sub==='messages'&&req.method==='POST'){
      const b=await body(req,6e6),message=String(b.message||'').trim().slice(0,4000),attachments=cleanSupportAttachments(b.attachments);if(!message&&!attachments.length)return json(res,400,{error:'empty_message'});
      const user=await findUserById(uid),item={id:`MSG-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,ticketId,senderRole:'user',senderId:uid,message,attachments,createdAt:new Date().toISOString()};
      if(pool){const client=await pool.connect();try{await client.query('BEGIN');const t=await client.query("SELECT id,subject FROM support_tickets WHERE id=$1 AND user_id=$2 AND status<>'closed' FOR UPDATE",[ticketId,uid]);if(!t.rows[0]){await client.query('ROLLBACK');return json(res,404,{error:'ticket_not_found'});}await client.query('INSERT INTO support_messages (id,ticket_id,sender_role,sender_id,message,attachments,created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)',[item.id,ticketId,item.senderRole,item.senderId,item.message,JSON.stringify(attachments),item.createdAt]);await client.query('UPDATE support_tickets SET updated_at=$1 WHERE id=$2',[item.createdAt,ticketId]);await client.query('COMMIT');item.ticketSubject=t.rows[0].subject;}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}}
      else{const db=readDb(),t=(db.supportTickets||[]).find(x=>x.id===ticketId&&x.userId===uid&&x.status!=='closed');if(!t)return json(res,404,{error:'ticket_not_found'});db.supportMessages=db.supportMessages||[];db.supportMessages.push(item);t.updatedAt=item.createdAt;writeDb(db);}
      await forwardSupportMessageToTelegram({id:ticketId,subject:item.ticketSubject||supportSubject,userId:uid,userName:[user?.firstName,user?.lastName].filter(Boolean).join(' ')||uid},item);
      return json(res,201,{ok:true,message:item});
    }
    if(sub==='close'&&req.method==='POST'){
      if(pool){const r=await pool.query("UPDATE support_tickets SET status='closed',updated_at=NOW() WHERE id=$1 AND user_id=$2 RETURNING status",[ticketId,uid]);if(!r.rows[0])return json(res,404,{error:'ticket_not_found'});return json(res,200,{ok:true,status:'closed'});}
      const db=readDb(),t=(db.supportTickets||[]).find(x=>x.id===ticketId&&x.userId===uid);if(!t)return json(res,404,{error:'ticket_not_found'});t.status='closed';t.updatedAt=new Date().toISOString();writeDb(db);return json(res,200,{ok:true,status:'closed'});
    }
    return json(res,405,{error:'method_not_allowed'});
  }
  if(req.url==='/api/auth/me' && req.method==='GET'){
    if(!uid)return json(res,401,{error:'unauthorized'}); const u=await findUserById(uid); return json(res,200,{user:safeUser(u)});
  }
  if(req.url==='/api/auth/change-password' && req.method==='POST'){
    if(uid&&rateLimited(req,res,'change-password',10,900000,uid))return;
    if(!uid)return json(res,401,{error:'unauthorized'});
    const b=await body(req),currentPassword=String(b.currentPassword||''),newPassword=String(b.newPassword||'');
    if(newPassword.length<8)return json(res,400,{error:'weak_password',message:'Yeni şifre en az 8 karakter olmalı.'});
    const user=await findUserById(uid);
    if(!user||!(await verifyPasswordAsync(currentPassword,user.passwordHash)))return json(res,403,{error:'invalid_current_password',message:'Mevcut şifre hatalı.'});
    const passwordHash=await hashPasswordAsync(newPassword);
    if(pool)await pool.query('UPDATE users SET password_hash=$1 WHERE id=$2',[passwordHash,uid]);
    else{const db=readDb(),row=db.users.find(x=>x.id===uid);if(!row)return json(res,404,{error:'user_not_found'});row.passwordHash=passwordHash;writeDb(db);}
    await destroyUserSessions(uid,String(req.headers.authorization||'').replace(/^Bearer /,''));addAudit('user_password_changed',uid,{});
    return json(res,200,{ok:true});
  }
  if(req.url==='/api/referrals' && req.method==='GET'){
    if(!uid)return json(res,401,{error:'unauthorized'});
    const user=await findUserById(uid),users=await getUsers(),tx=await getTransactions();
    const referrals=users.filter(x=>x.referredBy===uid||x.referredBy===user?.referralCode).map(x=>{const own=tx.filter(t=>t.userId===x.id);return {id:x.id,name:[x.firstName,x.lastName].filter(Boolean).join(' '),createdAt:x.createdAt,hasApprovedDeposit:own.some(t=>t.type==='deposit'&&t.status==='approved')};});
    return json(res,200,{referralCode:user?.referralCode||null,total:referrals.length,active:referrals.filter(x=>x.hasApprovedDeposit).length,earnings:Number(user?.referralEarnings||0),referrals});
  }

  if(req.url==='/api/rates' && req.method==='GET'){
    const settings=await getRateSettings(),{snapshot:snap,error:rateError}=await getCheckedRateSnapshot(settings);
    if(rateError)return json(res,503,rateError);
    const market=Number(snap.market); const safepays=calc(market,settings.usdTrySpread);
    return json(res,200,{ok:true,base:'USDT',currency:'TRY',marketRate:Number(market.toFixed(4)),safepaysRate:Number(safepays.toFixed(4)),spread:Number(settings.usdTrySpread),source:snap.source,stale:!!snap.stale,rateAgeSeconds:Math.round((snap.ageMs||0)/1000),warning:snap.warning||null,networks:{TRC20:{feeUsdt:Number(settings.trc20FeeUsdt)},ERC20:{feeUsdt:Number(settings.erc20FeeUsdt)}},updatedAt:new Date(snap.fetchedAt||Date.now()).toISOString()});
  }
  if(req.url==='/api/quote' && req.method==='POST'){
    const b=await body(req); const tryAmount=Number(b.tryAmount); const usdtAmount=Number(b.usdtAmount); const network=String(b.network||'TRC20').toUpperCase();
    if(!isValidNetwork(network))return json(res,400,{error:'invalid_network'});
    const settings=await getRateSettings(),{snapshot:snap,error:rateError}=await getCheckedRateSnapshot(settings);if(rateError)return json(res,503,rateError);const market=Number(snap.market); const safepays=calc(market,settings.usdTrySpread);
    if(!Number.isFinite(safepays)||safepays<=0)return json(res,503,{error:'rate_unavailable'});
    const fee=Number(settings[network==='TRC20'?'trc20FeeUsdt':'erc20FeeUsdt']);
    const quote=makeQuote({marketRate:Number(market.toFixed(4)),safepaysRate:Number(safepays.toFixed(4)),network,feeUsdt:fee,spread:Number(settings.usdTrySpread),ttlSeconds:Math.min(300,Math.max(15,Number(settings.quoteTtlSeconds)||60))});
    quote.stale=!!snap.stale; quote.source=snap.source; quote.rateAgeSeconds=Math.round((snap.ageMs||0)/1000);
    if(Number.isFinite(tryAmount)&&tryAmount>0) quote.result={direction:'TRY_TO_USDT',tryAmount:Number(tryAmount.toFixed(2)),usdtAmount:Number((tryAmount/safepays).toFixed(6)),netUsdt:Number(Math.max(0,tryAmount/safepays-fee).toFixed(6))};
    else if(Number.isFinite(usdtAmount)&&usdtAmount>0) quote.result={direction:'USDT_TO_TRY',usdtAmount:Number(usdtAmount.toFixed(6)),tryAmount:Number((usdtAmount*safepays).toFixed(2)),netUsdt:Number(Math.max(0,usdtAmount-fee).toFixed(6))};
    else return json(res,400,{error:'invalid_amount'});
    quoteStore.set(quote.quoteId,quote); setTimeout(()=>quoteStore.delete(quote.quoteId),((quote.expiresInSeconds+5)*1000));
    return json(res,200,{ok:true,quote});
  }
  if(req.url==='/api/convert' && req.method==='POST'){
    const b=await body(req); const tryAmount=Number(b.tryAmount); const usdtAmount=Number(b.usdtAmount); const network=String(b.network||'TRC20').toUpperCase();
    if(!isValidNetwork(network))return json(res,400,{error:'invalid_network'});
    const settings=await getRateSettings(),{snapshot:snap,error:rateError}=await getCheckedRateSnapshot(settings);if(rateError)return json(res,503,rateError);const market=Number(snap.market),safepays=calc(market,settings.usdTrySpread);
    if(Number.isFinite(tryAmount)&&tryAmount>0) return json(res,200,{ok:true,direction:'TRY_TO_USDT',tryAmount,usdtAmount:Number((tryAmount/safepays).toFixed(6)),marketRate:Number(market.toFixed(4)),safepaysRate:Number(safepays.toFixed(4)),network,feeUsdt:Number(settings[network==='TRC20'?'trc20FeeUsdt':'erc20FeeUsdt'])});
    if(Number.isFinite(usdtAmount)&&usdtAmount>0) return json(res,200,{ok:true,direction:'USDT_TO_TRY',usdtAmount,tryAmount:Number((usdtAmount*safepays).toFixed(2)),marketRate:Number(market.toFixed(4)),safepaysRate:Number(safepays.toFixed(4)),network,feeUsdt:Number(settings[network==='TRC20'?'trc20FeeUsdt':'erc20FeeUsdt'])});
    return json(res,400,{error:'invalid_amount'});
  }
  if(req.url==='/api/admin/rates' && req.method==='GET'){
    const a=admin; if(!a)return json(res,401,{error:'unauthorized'}); const settings=await getRateSettings();let snap=null,rateStatus=null;try{snap=await getMarketSnapshot();rateStatus=rateSnapshotError(snap,settings);}catch(_){rateStatus={error:'rate_unavailable',message:'Canlı kur sağlayıcısına ulaşılamıyor.'};}return json(res,200,{marketRate:snap?.market??null,safepaysRate:snap?calc(snap.market,settings.usdTrySpread):null,source:snap?.source||null,stale:!!snap?.stale,rateAgeSeconds:Math.round((snap?.ageMs||0)/1000),rateStatus,...settings});
  }
  if(req.url==='/api/admin/rates' && req.method==='POST'){
    const a=admin; if(!a)return json(res,401,{error:'unauthorized'}); if(!owner)return json(res,403,{error:'owner_only'}); const b=await body(req),usdTrySpread=Number(b.usdTrySpread),trc20FeeUsdt=Number(b.trc20FeeUsdt),erc20FeeUsdt=Number(b.erc20FeeUsdt),quoteTtlSeconds=Number(b.quoteTtlSeconds),maxRateAgeSeconds=Number(b.maxRateAgeSeconds),minRate=Number(b.minRate),maxRate=Number(b.maxRate);if(![usdTrySpread,trc20FeeUsdt,erc20FeeUsdt,quoteTtlSeconds,maxRateAgeSeconds,minRate,maxRate].every(Number.isFinite)||usdTrySpread<0||trc20FeeUsdt<0||erc20FeeUsdt<0||quoteTtlSeconds<15||quoteTtlSeconds>300||maxRateAgeSeconds<30||maxRateAgeSeconds>3600||minRate<0||maxRate<=0||maxRate<minRate)return json(res,400,{error:'invalid_rate_settings',message:'Kur ve ücretleri, geçerlilik süresini ve alt/üst sınırları kontrol edin.'});const settings=await saveRateSettings({usdTrySpread,trc20FeeUsdt,erc20FeeUsdt,quoteTtlSeconds,maxRateAgeSeconds,minRate,maxRate});addAudit('rate_settings_update',a.email,settings);let snap=null,rateStatus=null;try{snap=await getMarketSnapshot();rateStatus=rateSnapshotError(snap,settings);}catch(_){rateStatus={error:'rate_unavailable',message:'Kur ayarları kaydedildi; ancak canlı kur şu anda alınamıyor.'};}return json(res,200,{ok:true,marketRate:snap?.market??null,safepaysRate:snap?calc(snap.market,usdTrySpread):null,source:snap?.source||null,rateStatus,...settings});
  }

  if(req.url.startsWith('/api/deposits/intent-status?')&&req.method==='GET'){
    if(!uid)return json(res,401,{error:'unauthorized'});
    const url=new URL(req.url,'http://localhost'),intent=await getDepositIntent(String(url.searchParams.get('intentId')||''),uid),settings=await getDepositSettings();
    if(!intent||intent.usedAt||new Date(intent.expiresAt).getTime()<=Date.now())return json(res,200,{eligible:false,requireTxId:settings.requireTxId});
    const wallets=await getWalletAddresses(),wallet=wallets.find(item=>item.id===intent.walletId);let eligible=!!wallet&&!!wallet.teamId&&wallet.active!==false&&String(wallet.network).toUpperCase()===String(intent.network).toUpperCase()&&depositCurrencyForNetwork(intent.network)===intent.currency;
    if(eligible){const team=(await getTeamAccounts()).find(item=>item.id===wallet.teamId);eligible=!!team&&team.active!==false&&!team.depositsPaused&&!team.collateralPaused&&team.currency===intent.currency;if(eligible){const metrics=await getTeamMetrics([team]),exposure=Number(metrics.get(team.id)?.collateralExposure||0),total=Number(team.collateralTotal||0),limit=total>0?total*(team.collateralAutoPause?Number(team.collateralPausePercent??80):100)/100:Infinity;if(total>0&&exposure>=limit-1e-8)eligible=false;}}
    return json(res,200,{eligible,requireTxId:settings.requireTxId});
  }
  if(req.url==='/api/deposits/intent/cancel'&&req.method==='POST'){
    if(!uid)return json(res,401,{error:'unauthorized'});
    const b=await body(req),intentId=String(b.intentId||'');
    if(pool){const result=await pool.query('UPDATE deposit_intents SET used_at=NOW() WHERE id=$1 AND user_id=$2 AND used_at IS NULL RETURNING id',[intentId,uid]);return json(res,200,{ok:true,cancelled:!!result.rows[0]});}
    const db=readDb(),intent=(db.depositIntents||[]).find(item=>item.id===intentId&&item.userId===uid&&!item.usedAt);if(intent){intent.usedAt=new Date().toISOString();writeDb(db);}return json(res,200,{ok:true,cancelled:!!intent});
  }
  if(req.url==='/api/deposits/options'&&req.method==='GET'){
    if(!uid)return json(res,401,{error:'unauthorized'});
    const user=await findUserById(uid);if(!user)return json(res,401,{error:'unauthorized'});
    const [wallets,teams,transactions,ledger]=await Promise.all([getWalletAddresses(),getTeamAccounts(),getTransactions(),getLedger(uid)]),teamById=new Map(teams.map(team=>[team.id,team]));
    const history=transactions.some(tx=>tx.userId===uid)||ledger.length>0||Number(user.balance||0)!==0,lockedCurrency=user.balanceCurrency==='TRY'?'TRY':'USDT',methodsByCurrency={USDT:new Set(),TRY:new Set()};
    for(const wallet of wallets){if(wallet.active===false||!wallet.teamId)continue;const currency=depositCurrencyForNetwork(wallet.network);if(!currency)continue;const team=teamById.get(wallet.teamId);if(!team||team.active===false||team.depositsPaused||team.collateralPaused||team.currency!==currency)continue;methodsByCurrency[currency].add(wallet.network);}
    const currencies=(history?[lockedCurrency]:['USDT','TRY']).filter(currency=>methodsByCurrency[currency].size).map(currency=>({currency,methods:[...methodsByCurrency[currency]]}));
    return json(res,200,{currencies,accountCurrency:lockedCurrency,currencyLocked:history});
  }
  if(req.url==='/api/deposits/prepare' && req.method==='POST'){
    if(!uid)return json(res,401,{error:'unauthorized'});
    const b=await body(req),network=String(b.network||'').toUpperCase(),companyName=String(b.companyName||'').trim().slice(0,80),user=await findUserById(uid),currency=String(b.currency||user?.balanceCurrency||'USDT').toUpperCase(),amount=Number(b.amount);
    if(!['USDT','TRY'].includes(currency))return json(res,400,{error:'invalid_currency'});
    if(user?.securityStatus==='locked'||user?.securityStatus==='suspended'||user?.depositFrozen)return json(res,403,{error:'deposits_blocked'});
    if(!isValidWalletNetwork(network))return json(res,400,{error:'invalid_network'});
    const expectedCurrency=depositCurrencyForNetwork(network);
    if(currency!==expectedCurrency)return json(res,400,{error:'deposit_currency_network_mismatch',message:'Banka / IBAN yatırımları TRY, TRC20 / ERC20 yatırımları USDT olarak açılır.'});
    const exchangeRate=null;
    const minAmount=10;
    if(!Number.isFinite(amount)||amount<minAmount)return json(res,400,{error:'invalid_amount',message:`Minimum yatırım ${minAmount.toLocaleString('tr-TR',{maximumFractionDigits:2})} ${currency}.`});
    if(!hasDepositAmountPrecision(amount,currency))return json(res,400,{error:'invalid_amount_precision',message:currency==='TRY'?'TRY tutarı en fazla 2 ondalık basamak içerebilir.':'USDT tutarı en fazla 8 ondalık basamak içerebilir.'});
    const companies=await getInvestmentCompanies();if(companies.length&&!companies.includes(companyName))return json(res,400,{error:'invalid_investment_company',message:'Yatırım için listeden geçerli bir firma seçin.'});
    const [allWallets,teams,transactions,ledger,intents,distribution]=await Promise.all([getWalletAddresses(),getTeamAccounts(),getTransactions(),getLedger(uid),getDepositIntents(),getInvestmentDistributionSettings()]),teamById=new Map(teams.map(team=>[team.id,team]));let distributionUsage=investmentDistributionUsage(transactions,allWallets,intents);applyPendingOverflowPriority(distribution,distributionUsage);
    if(!distribution.enabled)return json(res,409,{error:'investment_distribution_disabled',message:'Şu anda yatırım talebi alınmıyor. Lütfen daha sonra tekrar deneyin.'});
    const globalLimit=investmentLimitError(distribution,distributionUsage,null,amount,currency,{preparing:true});if(globalLimit&&globalLimit.scope==='global')return json(res,409,{error:globalLimit.error,scope:globalLimit.scope,kind:globalLimit.kind,message:investmentLimitMessage(globalLimit,currency)});
    const userHasHistory=transactions.some(tx=>tx.userId===uid)||ledger.length>0||Number(user.balance||0)!==0;
    if(userHasHistory&&(user.balanceCurrency||'USDT')!==currency)return json(res,409,{error:'user_currency_mismatch',message:`Bu üye hesabı ${user.balanceCurrency||'USDT'} para birimine bağlı. Farklı para biriminde işlem açmak için yeni üye hesabı kullanın.`});
    const available=allWallets.filter(wallet=>{if(wallet.network!==network||wallet.active===false||!wallet.teamId||depositCurrencyForNetwork(wallet.network)!==currency)return false;const team=teamById.get(wallet.teamId);return !!team&&team.active!==false&&!team.depositsPaused&&!team.collateralPaused&&team.currency===currency;});
    if(!available.length)return json(res,409,{error:'wallet_unavailable',message:`${currency} için bu ödeme türünde aktif ekip hesabı bulunamadı.`});
    const now=new Date(),expiresAt=new Date(now.getTime()+(network==='BANK'?60:20)*60*1000).toISOString();let wallet,intent,amountLimitBlocked=false,capacityBlocked=false;
    const transferAmountTry=network==='BANK'?amount:null;
    const paymentAmountUsdt=network==='BANK'?null:amount;
    if(pool){
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)',[3912048]);
        distributionUsage=investmentDistributionUsage(await getTransactions(client),allWallets,await getDepositIntents(client));
        applyPendingOverflowPriority(distribution,distributionUsage);
        const lockedGlobalLimit=investmentLimitError(distribution,distributionUsage,null,amount,currency,{preparing:true});if(lockedGlobalLimit&&lockedGlobalLimit.scope==='global'){await client.query('ROLLBACK');return json(res,409,{error:lockedGlobalLimit.error,scope:lockedGlobalLimit.scope,kind:lockedGlobalLimit.kind,message:investmentLimitMessage(lockedGlobalLimit,currency)});}
        const candidates=await client.query('SELECT w.id,w.network,w.address,w.label,w.team_id AS "teamId",w.bank_name AS "bankName",w.account_holder AS "accountHolder",w.min_deposit_amount AS "minDepositAmount",w.max_deposit_amount AS "maxDepositAmount",CASE WHEN w.network=\'BANK\' THEN \'TRY\' ELSE \'USDT\' END AS currency FROM wallet_addresses w JOIN team_accounts t ON t.id=w.team_id WHERE w.network=$1 AND w.active=TRUE AND CASE WHEN w.network=\'BANK\' THEN \'TRY\' ELSE \'USDT\' END=$2 AND t.currency=$2 AND t.active=TRUE AND t.deposits_paused=FALSE AND t.collateral_paused=FALSE ORDER BY w.last_used_at NULLS FIRST,w.use_count,w.created_at FOR UPDATE OF w SKIP LOCKED',[network,currency]);
        const remainingByTeam=new Map();for(const candidate of candidates.rows){if(candidate.teamId&&!remainingByTeam.has(String(candidate.teamId))){const capacity=await getTeamInvestmentCapacity(client,candidate.teamId,null,currency);remainingByTeam.set(String(candidate.teamId),capacity.available);}}
        candidates.rows.sort((a,b)=>{if(distribution.routingMode==='preferred'&&distribution.preferredTeamId){const ap=String(a.teamId||'')===distribution.preferredTeamId,bp=String(b.teamId||'')===distribution.preferredTeamId;if(ap!==bp)return ap?-1:1;return (remainingByTeam.get(String(b.teamId||''))||0)-(remainingByTeam.get(String(a.teamId||''))||0)||Number(a.useCount||0)-Number(b.useCount||0);}const wa=distribution.teamLimits?.[String(a.teamId)]?.weight||1,wb=distribution.teamLimits?.[String(b.teamId)]?.weight||1,ua=distributionUsage.teams.get(String(a.teamId))?.dailyCount||0,ub=distributionUsage.teams.get(String(b.teamId))?.dailyCount||0;return ua/wa-ub/wb||Number(a.useCount||0)-Number(b.useCount||0);});
        let distributionBlocked=null;
        for(const candidate of candidates.rows){
          if((candidate.minDepositAmount!==null&&amount<Number(candidate.minDepositAmount))||(candidate.maxDepositAmount!==null&&amount>Number(candidate.maxDepositAmount))){amountLimitBlocked=true;continue;}
          if(candidate.teamId){
            const candidateLimit=investmentLimitError(distribution,distributionUsage,candidate.teamId,amount,currency,{preparing:true});if(candidateLimit){distributionBlocked=distributionBlocked||candidateLimit;continue;}
            const lockedTeam=await client.query('SELECT id,currency,collateral_total AS "collateralTotal",collateral_auto_pause AS "collateralAutoPause",collateral_pause_percent AS "collateralPausePercent",collateral_paused AS "collateralPaused",deposits_paused AS "depositsPaused",active FROM team_accounts WHERE id=$1 FOR UPDATE',[candidate.teamId]),team=lockedTeam.rows[0];if(!team)continue;
            const exposure=await getTeamCollateralExposure(client,candidate.teamId),total=Number(team.collateralTotal||0),threshold=total*Number(team.collateralPausePercent??80)/100,pauseLimit=total>0?(team.collateralAutoPause?threshold:total):Infinity;
            if(team.collateralPaused&&exposure<pauseLimit-1e-8){await syncTeamCollateral({teamId:candidate.teamId,exposure,client,at:now.toISOString()});team.collateralPaused=false;}
            if(team.active===false||team.depositsPaused||team.currency!==currency)continue;
            if(team.collateralPaused){capacityBlocked=true;continue;}
            if(total>0&&exposure+amount>total+1e-8){capacityBlocked=true;continue;}
            const investmentCapacity=await getTeamInvestmentCapacity(client,candidate.teamId,null,currency);if(amount>investmentCapacity.available+1e-8){capacityBlocked=true;continue;}
            if(total>0&&team.collateralAutoPause&&exposure>=threshold-1e-8){await syncTeamCollateral({teamId:candidate.teamId,exposure,client,at:now.toISOString()});capacityBlocked=true;continue;}
          }
          wallet=candidate;break;
        }
        if(!wallet){await client.query('COMMIT');return json(res,409,distributionBlocked?{error:distributionBlocked.error,scope:distributionBlocked.scope,kind:distributionBlocked.kind,message:investmentLimitMessage(distributionBlocked,currency)}:capacityBlocked?{error:'team_collateral_limit_exceeded',message:`Ekip ${currency} yatırım kapasitesi dolu.`}:amountLimitBlocked?{error:'deposit_amount_limits',message:`Tutar bu hesap için belirlenen ${currency} yatırım alt/üst limitlerine uymuyor.`}:{error:'wallet_unavailable'});}
        await client.query('UPDATE wallet_addresses SET use_count=use_count+1,last_used_at=$1,updated_at=$1 WHERE id=$2',[now.toISOString(),wallet.id]);
        intent={id:`DPI-${crypto.randomBytes(12).toString('hex').toUpperCase()}`,userId:uid,walletId:wallet.id,amount,network,currency,companyName:companyName||null,transferAmountTry,paymentAmountUsdt,exchangeRate,createdAt:now.toISOString(),expiresAt};
        await client.query('INSERT INTO deposit_intents (id,user_id,wallet_id,amount,network,currency,company_name,transfer_amount_try,payment_amount_usdt,exchange_rate,created_at,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[intent.id,uid,wallet.id,amount,network,currency,intent.companyName,transferAmountTry,paymentAmountUsdt,exchangeRate,intent.createdAt,intent.expiresAt]);
        if(wallet.teamId){const exposure=await getTeamCollateralExposure(client,wallet.teamId);await syncTeamCollateral({teamId:wallet.teamId,exposure,client,at:now.toISOString()});}
        await client.query('COMMIT');
      }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
    }else{
      const db=readDb(),walletById=new Map((db.walletAddresses||[]).map(item=>[item.id,item])),remainingByTeam=new Map();for(const candidate of available){if(candidate.teamId&&!remainingByTeam.has(String(candidate.teamId))){const metrics=teamCollateralMetrics(candidate.teamId,db.transactions||[],db.walletAddresses||[],db.depositIntents||[],db.teamCapacityAdjustments||[]);remainingByTeam.set(String(candidate.teamId),Math.max(0,metrics.investmentCapacityAvailableRaw));}}const candidates=available.sort((a,b)=>{if(distribution.routingMode==='preferred'&&distribution.preferredTeamId){const ap=String(a.teamId||'')===distribution.preferredTeamId,bp=String(b.teamId||'')===distribution.preferredTeamId;if(ap!==bp)return ap?-1:1;return (remainingByTeam.get(String(b.teamId||''))||0)-(remainingByTeam.get(String(a.teamId||''))||0)||Number(a.useCount||0)-Number(b.useCount||0);}const wa=distribution.teamLimits?.[String(a.teamId)]?.weight||1,wb=distribution.teamLimits?.[String(b.teamId)]?.weight||1,ua=distributionUsage.teams.get(String(a.teamId))?.dailyCount||0,ub=distributionUsage.teams.get(String(b.teamId))?.dailyCount||0;return ua/wa-ub/wb||Number(a.useCount||0)-Number(b.useCount||0)||new Date(a.lastUsedAt||0)-new Date(b.lastUsedAt||0);});let distributionBlocked=null;
      for(const candidate of candidates){
        const latest = walletById.get(candidate.id);
        if (!latest || !latest.active || latest.approvalPending || (latest.revision ?? 0) !== (candidate.revision ?? 0)) continue;
        if((candidate.minDepositAmount!==null&&candidate.minDepositAmount!==undefined&&amount<Number(candidate.minDepositAmount))||(candidate.maxDepositAmount!==null&&candidate.maxDepositAmount!==undefined&&amount>Number(candidate.maxDepositAmount))){amountLimitBlocked=true;continue;}
        if(candidate.teamId){
          const candidateLimit=investmentLimitError(distribution,distributionUsage,candidate.teamId,amount,currency,{preparing:true});if(candidateLimit){distributionBlocked=distributionBlocked||candidateLimit;continue;}
          const team=teamById.get(candidate.teamId);if(!team||team.currency!==currency)continue;
          const exposure=teamCollateralMetrics(candidate.teamId,db.transactions||[],db.walletAddresses||[],db.depositIntents||[]).collateralExposure,total=Number(team.collateralTotal||0),threshold=total*Number(team.collateralPausePercent??80)/100,pauseLimit=total>0?(team.collateralAutoPause?threshold:total):Infinity;
          if(team.collateralPaused&&exposure<pauseLimit-1e-8)await syncTeamCollateral({teamId:candidate.teamId,exposure,dbState:db,at:now.toISOString()});
          if(team.active===false||team.depositsPaused)continue;if(team.collateralPaused){capacityBlocked=true;continue;}if(total>0&&exposure+amount>total+1e-8){capacityBlocked=true;continue;}
          const metrics=teamCollateralMetrics(candidate.teamId,db.transactions||[],db.walletAddresses||[],db.depositIntents||[],db.teamCapacityAdjustments||[]);if(amount>metrics.investmentCapacityAvailableRaw+1e-8){capacityBlocked=true;continue;}
          if(total>0&&team.collateralAutoPause&&exposure>=threshold-1e-8){await syncTeamCollateral({teamId:candidate.teamId,exposure,dbState:db,at:now.toISOString()});capacityBlocked=true;continue;}
        }
        wallet=candidate;break;
      }
      if(!wallet){if(capacityBlocked)writeDb(db);return json(res,409,distributionBlocked?{error:distributionBlocked.error,scope:distributionBlocked.scope,kind:distributionBlocked.kind,message:investmentLimitMessage(distributionBlocked,currency)}:capacityBlocked?{error:'team_collateral_limit_exceeded',message:`Ekip ${currency} yatırım kapasitesi dolu.`}:amountLimitBlocked?{error:'deposit_amount_limits',message:`Tutar bu hesap için belirlenen ${currency} yatırım alt/üst limitlerine uymuyor.`}:{error:'wallet_unavailable'});}
      const saved=walletById.get(wallet.id);saved.useCount=Number(saved.useCount||0)+1;saved.lastUsedAt=now.toISOString();saved.updatedAt=now.toISOString();
      intent={id:`DPI-${crypto.randomBytes(12).toString('hex').toUpperCase()}`,userId:uid,walletId:wallet.id,amount,network,currency,companyName:companyName||null,transferAmountTry,paymentAmountUsdt,exchangeRate,createdAt:now.toISOString(),expiresAt,usedAt:null};db.depositIntents=db.depositIntents||[];db.depositIntents.unshift(intent);
      if(wallet.teamId){const exposure=teamCollateralMetrics(wallet.teamId,db.transactions||[],db.walletAddresses||[],db.depositIntents).collateralExposure;await syncTeamCollateral({teamId:wallet.teamId,exposure,dbState:db,at:now.toISOString()});}writeDb(db);
    }
    const depositSettings=await getDepositSettings(),bankName=wallet.bankName||TurkishBanks.getBank(wallet.address)?.name||null;return json(res,201,{ok:true,intentId:intent.id,amount,currency,network,companyName:intent.companyName||null,address:wallet.address,label:wallet.label,bankName,accountHolder:wallet.accountHolder||null,transferAmountTry,paymentAmountUsdt,exchangeRate,walletId:wallet.id,createdAt:intent.createdAt,expiresAt:intent.expiresAt,requireTxId:network==='BANK'?false:depositSettings.requireTxId});
  }
  if(req.url==='/api/deposits' && req.method==='POST'){
    if(!uid)return json(res,401,{error:'unauthorized'});
    const b=await body(req),amount=Number(b.amount),network=String(b.network||'').toUpperCase(),txHash=String(b.txHash||'').trim(),depositSettings=await getDepositSettings(),currentUser=await findUserById(uid),requestKey=getRequestKey(req,b)||`AUTO-${crypto.randomUUID()}`;
    if(currentUser?.securityStatus==='locked'||currentUser?.securityStatus==='suspended'||currentUser?.depositFrozen)return json(res,403,{error:'deposits_blocked',message:'Yatırım talepleri güvenlik nedeniyle geçici olarak dondurulmuştur.'});
    if(requestKey){const existingKey=(await getTransactionsByUser(uid)).find(x=>x.requestKey===requestKey); if(existingKey)return json(res,200,{ok:true,idempotent:true,transaction:safeTransaction(existingKey)});}
    if(!isValidWalletNetwork(network))return json(res,400,{error:'invalid_network'});
    const intent=await getDepositIntent(String(b.intentId||''),uid);
    const currency=String(intent?.currency||'').toUpperCase();
    if(!intent||intent.usedAt||new Date(intent.expiresAt).getTime()<=Date.now()||Number(intent.amount)!==amount||intent.network!==network||depositCurrencyForNetwork(network)!==currency||(b.currency&&String(b.currency).toUpperCase()!==currency))return json(res,400,{error:'invalid_deposit_intent'});
    const minimum=10;
    if(!Number.isFinite(amount)||amount<minimum)return json(res,400,{error:'invalid_amount',message:`Minimum yatırım ${minimum.toLocaleString('tr-TR',{maximumFractionDigits:2})} ${currency}.`});
    if(!hasDepositAmountPrecision(amount,currency))return json(res,400,{error:'invalid_amount_precision',message:currency==='TRY'?'TRY tutarı en fazla 2 ondalık basamak içerebilir.':'USDT tutarı en fazla 8 ondalık basamak içerebilir.'});
    if(network!=='BANK'&&(depositSettings.requireTxId||txHash)&&txHash.length<16)return json(res,400,{error:'invalid_tx_hash'});
    if(txHash&&txHash.length<16)return json(res,400,{error:'invalid_tx_hash'});
    const wallet=(await getWalletAddresses()).find(w=>w.id===intent.walletId);if(!wallet||wallet.approvalPending||wallet.network!==network||depositCurrencyForNetwork(wallet.network)!==currency)return json(res,400,{error:'wallet_unavailable'});
    if(wallet.teamId){const assignedTeam=(await getTeamAccounts()).find(team=>team.id===wallet.teamId);if(!assignedTeam||assignedTeam.active===false||assignedTeam.depositsPaused||assignedTeam.collateralPaused||assignedTeam.currency!==currency)return json(res,409,{error:'wallet_unavailable',message:`${currency} için atanan ekip artık uygun değil. Yeni bir yatırım adresi alın.`});}
    const existing=txHash?(await getTransactions()).find(x=>x.txHash&&x.txHash.toLowerCase()===txHash.toLowerCase()):null;
    if(existing)return json(res,409,{error:'duplicate_tx_hash',transactionId:existing.id});
    const cooldown=await requestCooldownRemaining(uid,'deposit');
    if(cooldown>0)return json(res,429,{error:'request_cooldown',cooldownSeconds:Math.ceil(cooldown/1000),message:'Yeni yatırım talebi için '+Math.ceil(cooldown/1000)+' saniye beklemelisiniz.'});
    const createdAt=new Date(); const tx={id:makeTxId(),userId:uid,type:'deposit',amount,requestedAmount:amount,receivedAmount:null,currency,network,companyName:intent.companyName||null,status:'pending',createdAt:createdAt.toISOString(),txHash:txHash||null,address:wallet.address,walletId:wallet.id,teamAccountId:wallet.teamId||null,transferAmountTry:intent.transferAmountTry??null,paymentAmountUsdt:intent.paymentAmountUsdt??null,exchangeRate:intent.exchangeRate??null,requestKey,expiresAt:new Date(createdAt.getTime()+TX_CONTROL.autoRejectMinutes*60000).toISOString()};
    if(pool){
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        const adopted=await adoptUserCurrencyForFirstTransaction(uid,currency,{client});
        if(!adopted){await client.query('ROLLBACK');return json(res,409,{error:'user_currency_mismatch',message:`Bu üye hesabı ${currentUser?.balanceCurrency||'USDT'} para birimine bağlı. Farklı para biriminde işlem açılamaz.`});}
        const claimed=await client.query('UPDATE deposit_intents SET used_at=NOW() WHERE id=$1 AND user_id=$2 AND used_at IS NULL AND expires_at>NOW() AND EXISTS (SELECT 1 FROM wallet_addresses w WHERE w.id=deposit_intents.wallet_id AND NOT w.approval_pending) RETURNING id',[intent.id,uid]);
        if(!claimed.rows[0]){await client.query('ROLLBACK');return json(res,400,{error:'invalid_deposit_intent'});}
        await insertTransaction(tx,client);
        await client.query('COMMIT');
      }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
    }else{
      const db=readDb(),row=(db.depositIntents||[]).find(x=>x.id===intent.id&&x.userId===uid);
      if(!row||row.usedAt||!(db.walletAddresses||[]).some(w=>w.id===row.walletId&&!w.approvalPending)||new Date(row.expiresAt).getTime()<=Date.now())return json(res,400,{error:'invalid_deposit_intent'});
      if(!await adoptUserCurrencyForFirstTransaction(uid,currency,{dbState:db}))return json(res,409,{error:'user_currency_mismatch',message:`Bu üye hesabı ${currentUser?.balanceCurrency||'USDT'} para birimine bağlı. Farklı para biriminde işlem açılamaz.`});
      row.usedAt=new Date().toISOString();db.transactions.unshift(tx);writeDb(db);
    }
    await startRequestCooldown(uid,'deposit'); addAudit('deposit_request',uid,{transactionId:tx.id,amount,currency,network});
    return json(res,201,{ok:true,transaction:tx,requestKey,message:'Yatırım talebi alındı. Yeni talep oluşturabilirsiniz; her talep ayrı işlem ID ile kaydedilir.'});
  }
  if(req.url==='/api/investment-companies' && req.method==='GET'){if(!uid)return json(res,401,{error:'unauthorized'});return json(res,200,{companies:await getInvestmentCompanies()});}
  if(req.url==='/api/withdrawal-companies' && req.method==='GET'){
    if(!uid)return json(res,401,{error:'unauthorized'});
    return json(res,200,{companies:await getWithdrawalCompanies()});
  }
  if(req.url==='/api/withdrawals' && req.method==='POST'){
    if(!uid)return json(res,401,{error:'unauthorized'});
    const b=await body(req),amount=Number(b.amount),network=String(b.network||'').toUpperCase(),address=String(b.address||'').trim(),companyName=String(b.companyName||'').trim().slice(0,80),u=await findUserById(uid),currency=u?.balanceCurrency==='TRY'?'TRY':'USDT',requestKey=getRequestKey(req,b)||`AUTO-${crypto.randomUUID()}`;
    if(u?.securityStatus==='locked'||u?.securityStatus==='suspended'||u?.withdrawalFrozen)return json(res,403,{error:'withdrawals_blocked',message:'Çekim talepleri güvenlik nedeniyle geçici olarak dondurulmuştur.'});
    if(requestKey){const existingKey=(await getTransactionsByUser(uid)).find(x=>x.requestKey===requestKey); if(existingKey)return json(res,200,{ok:true,idempotent:true,transaction:safeTransaction(existingKey)});}
    const minimum=10;
    if(!Number.isFinite(amount)||amount<minimum)return json(res,400,{error:'invalid_amount',message:`Minimum çekim ${minimum.toLocaleString('tr-TR',{maximumFractionDigits:2})} ${currency}.`});
    if(currency==='TRY'?network!=='BANK':!isValidNetwork(network))return json(res,400,{error:'invalid_network',message:currency==='TRY'?'TRY bakiyesi banka IBAN’ına çekilebilir.':'USDT bakiyesi için TRC20 veya ERC20 ağı seçin.'});
    if(!isValidAddress(network,address))return json(res,400,{error:network==='BANK'?'invalid_iban':'invalid_address',message:network==='BANK'?'Türkiye IBAN’ını kontrol edin.':'Cüzdan adresi seçilen ağ ile uyumlu değil.'});
    const configuredCompanies=await getWithdrawalCompanies();if(configuredCompanies.length&&!configuredCompanies.includes(companyName))return json(res,400,{error:'invalid_withdrawal_company',message:'Çekim talebi için listeden bir firma seçin.'});
    const createdAt=new Date(); const tx={id:makeTxId(),userId:uid,type:'withdrawal',amount,requestedAmount:amount,receivedAmount:null,currency,network,status:'pending',createdAt:createdAt.toISOString(),txHash:null,address,companyName:companyName||null,requestKey,expiresAt:new Date(createdAt.getTime()+TX_CONTROL.autoRejectMinutes*60000).toISOString()};
    await reserveNewWithdrawal(tx);
    if(pool){
      // Balance, pending total, cooldown and insert run under a row lock on the user so parallel requests cannot overdraw.
      const client=await pool.connect();let early=null;
      try{
        await client.query('BEGIN');
        const locked=await client.query('SELECT balance,security_status AS "securityStatus",withdrawal_frozen AS "withdrawalFrozen" FROM users WHERE id=$1 FOR UPDATE',[uid]);
        const row=locked.rows[0];
        if(!row||row.securityStatus==='locked'||row.securityStatus==='suspended'||row.withdrawalFrozen)early={status:403,payload:{error:'withdrawals_blocked',message:'Çekim talepleri güvenlik nedeniyle geçici olarak dondurulmuştur.'}};
        else{
          const mine=await getTransactionsByUser(uid,client),replay=mine.find(x=>x.requestKey===requestKey),balance=Number(row.balance||0);
          if(replay)early={status:200,payload:{ok:true,idempotent:true,transaction:safeTransaction(replay)}};
          else if(amount>balance)early={status:400,payload:{error:'insufficient_balance'}};
          else{
            const pendingTotal=mine.filter(x=>x.type==='withdrawal'&&x.status==='pending').reduce((a,x)=>a+Number(x.amount||0),0);
            if(amount+pendingTotal>balance)early={status:400,payload:{error:'insufficient_available_balance'}};
            else{
              const cooldown=await requestCooldownRemaining(uid,'withdrawal',mine);
              if(cooldown>0)early={status:429,payload:{error:'request_cooldown',cooldownSeconds:Math.ceil(cooldown/1000),message:'Yeni çekim talebi için '+Math.ceil(cooldown/1000)+' saniye beklemelisiniz.'}};
              else await insertTransaction(tx,client);
            }
          }
        }
        await client.query(early?'ROLLBACK':'COMMIT');
      }catch(error){try{await client.query('ROLLBACK');}catch(_){}throw error;}finally{client.release();}
      if(early)return json(res,early.status,early.payload);
      await startRequestCooldown(uid,'withdrawal');
    }else{
      if(amount>currentBalance(u))return json(res,400,{error:'insufficient_balance'});
      const pending=(await getTransactionsByUser(uid)).filter(x=>x.type==='withdrawal'&&x.status==='pending').reduce((a,x)=>a+Number(x.amount||0),0);
      if(amount+pending>currentBalance(u))return json(res,400,{error:'insufficient_available_balance'});
      const cooldown=await requestCooldownRemaining(uid,'withdrawal');
      if(cooldown>0)return json(res,429,{error:'request_cooldown',cooldownSeconds:Math.ceil(cooldown/1000),message:'Yeni çekim talebi için '+Math.ceil(cooldown/1000)+' saniye beklemelisiniz.'});
      await startRequestCooldown(uid,'withdrawal');
      await insertTransaction(tx);
    }
    addAudit('withdrawal_request',uid,{transactionId:tx.id,amount,network,companyName:companyName||null});
    return json(res,201,{ok:true,transaction:safeTransaction(tx),requestKey,message:'Çekim talebi alındı. Yeni talep oluşturabilirsiniz; her talep ayrı işlem ID ile kaydedilir.'});
  }

  if(req.url==='/api/transactions' && req.method==='GET'){
    if(!uid)return json(res,401,{error:'unauthorized'}); const tx=await getTransactionsByUser(uid); return json(res,200,{transactions:tx.map(safeTransaction)});
  }
  if(req.url==='/api/ledger' && req.method==='GET'){
    if(!uid)return json(res,401,{error:'unauthorized'}); return json(res,200,{ledger:(await getLedger(uid)).map(safeLedgerEntry)});
  }
  if(req.url==='/api/security/2fa/setup' && req.method==='POST'){
    if(!uid)return json(res,401,{error:'unauthorized'}); if(rateLimited(req,res,'2fa',10,900000,uid))return; const u=await findUserById(uid); if(u?.twoFactorEnabled)return json(res,409,{error:'2fa_already_enabled',message:'İki adımlı doğrulama zaten açık. Yeniden kurmak için önce mevcut kodla kapatın.'}); const secret=base32Encode(crypto.randomBytes(20));
    if(pool)await pool.query('UPDATE users SET totp_secret=$1,two_factor_enabled=false WHERE id=$2',[secret,uid]); else{const db=readDb();const x=db.users.find(x=>x.id===uid);if(x){x.totpSecret=secret;x.twoFactorEnabled=false;writeDb(db);}}
    return json(res,200,{ok:true,secret,otpauth:`otpauth://totp/EC%20PAYS:${encodeURIComponent(u.email)}?secret=${secret}&issuer=EC%20PAYS`});
  }
  if(req.url==='/api/security/2fa/verify' && req.method==='POST'){
    if(!uid)return json(res,401,{error:'unauthorized'}); if(rateLimited(req,res,'2fa',10,900000,uid))return; const b=await body(req); const u=await findUserById(uid); if(!u?.totpSecret)return json(res,400,{error:'setup_required'}); if(!verifyTotp(u.totpSecret,b.code))return json(res,400,{error:'invalid_code'});
    if(pool)await pool.query('UPDATE users SET two_factor_enabled=true WHERE id=$1',[uid]); else{const db=readDb();const x=db.users.find(x=>x.id===uid);if(x){x.twoFactorEnabled=true;writeDb(db);}} return json(res,200,{ok:true,enabled:true});
  }
  if(req.url==='/api/security/2fa/disable' && req.method==='POST'){
    if(!uid)return json(res,401,{error:'unauthorized'}); if(rateLimited(req,res,'2fa',10,900000,uid))return; const b=await body(req); const u=await findUserById(uid); if(!u?.totpSecret || !(await consumeLoginTotp(u.totpSecret,'member-disable:'+uid,String(b.code||''))))return json(res,400,{error:'invalid_code'});
    if(pool)await pool.query('UPDATE users SET two_factor_enabled=false WHERE id=$1',[uid]); else{const db=readDb();const x=db.users.find(x=>x.id===uid);if(x){x.twoFactorEnabled=false;writeDb(db);}} return json(res,200,{ok:true,enabled:false});
  }
  if(req.url==='/api/kyc/status' && req.method==='GET'){
    if(!uid)return json(res,401,{error:'unauthorized'}); const u=await findUserById(uid); return json(res,200,{status:u.kycStatus||'not_started',name:u.kycName||null,submittedAt:u.kycSubmittedAt||null});
  }
  if(req.url==='/api/kyc/submit' && req.method==='POST'){
    if(!uid)return json(res,401,{error:'unauthorized'}); const b=await body(req); const name=String(b.fullName||'').trim(); const documentType=String(b.documentType||''); if(name.length<5 || !['identity','passport','driver_license'].includes(documentType))return json(res,400,{error:'invalid_kyc_data'}); const submittedAt=new Date().toISOString();
    if(pool)await pool.query("UPDATE users SET kyc_status='pending',kyc_name=$1,kyc_submitted_at=$2 WHERE id=$3",[name,submittedAt,uid]); else{const db=readDb();const x=db.users.find(x=>x.id===uid);if(x){x.kycStatus='pending';x.kycName=name;x.kycSubmittedAt=submittedAt;writeDb(db);}} return json(res,200,{ok:true,status:'pending',submittedAt});
  }
  if(req.url==='/api/auth/logout' && req.method==='POST'){
    const h=req.headers.authorization||''; if(h.startsWith('Bearer '))await destroyMemberSession(h.slice(7)); return json(res,200,{ok:true});
  }
  return sendFile(req,res);
}
pgInit().then(()=>http.createServer((req,res)=>route(req,res).catch(e=>{console.error(e);if(res.headersSent){try{res.end();}catch(_){}return;}if(e?.message==='support_attachment_invalid')return json(res,400,{error:'support_attachment_invalid',message:'Ek dosya PDF, PNG veya JPG olmalı; toplam boyut en fazla 4 MB olabilir.'});if(e?.statusCode===413)return json(res,413,{error:'payload_too_large',message:'Gönderilen veri boyutu sınırı aşıyor.'});const path=String(req.url||'');if(path.startsWith('/api/support/tickets'))return json(res,500,{error:'support_persistence_failed',message:'Destek mesajı kaydedilemedi. Sunucu bağlantısını kontrol edip tekrar deneyin.'});json(res,500,{error:'server_error'})})).listen(PORT,'0.0.0.0',()=>console.log(`EC PAYS v${PACKAGE_VERSION} running: http://localhost:${PORT}`))).catch(e=>{console.error('DB init failed',e);process.exit(1)});

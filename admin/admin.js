// Admin UI is intentionally dark-only. Lock this before the page body renders.
if(location.pathname.includes('/admin/')){document.documentElement.classList.add('admin-portal','dark-theme');try{localStorage.setItem('safepays-admin-theme','dark');}catch(_){}}
else if(location.pathname.includes('/owner/'))document.documentElement.classList.add('owner-portal');
// Team color preferences are browser-local and apply consistently across team pages.
if(location.pathname.includes('/admin/')&&!location.pathname.includes('/owner/')){
  const teamThemeDefaults={bg:'#071321',surface:'#0d1c2d',surfaceAlt:'#10243c',accent:'#3b9cff',accent2:'#7257ff',text:'#e9f2ff',muted:'#a9bdd1',border:'#244261',positive:'#49d6a0',warning:'#f5c451',negative:'#ff6874'};
  const applyTeamTheme=(draft)=>{
    let palette={...teamThemeDefaults};
    try{const saved=JSON.parse(localStorage.getItem('safepays-team-palette')||'{}');for(const [key,value] of Object.entries(saved))if(key in palette&&/^#[0-9a-f]{6}$/i.test(value))palette[key]=value;}catch(_){}
    for(const [key,value] of Object.entries(draft||{}))if(key in palette&&/^#[0-9a-f]{6}$/i.test(value))palette[key]=value;
    let style=document.getElementById('team-custom-palette');if(!style){style=document.createElement('style');style.id='team-custom-palette';(document.head||document.documentElement).appendChild(style);}
    style.textContent=`html.admin-portal body.admin-body:not(.owner-page){--team-bg:${palette.bg};--team-surface:${palette.surface};--team-surface-alt:${palette.surfaceAlt};--team-accent:${palette.accent};--team-accent-2:${palette.accent2};--team-text:${palette.text};--team-muted:${palette.muted};--team-border:${palette.border};--team-positive:${palette.positive};--team-warning:${palette.warning};--team-negative:${palette.negative};background:${palette.bg}!important;color:${palette.text}!important}html.admin-portal body.admin-body:not(.owner-page) .admin-side{background:linear-gradient(180deg,${palette.surfaceAlt},${palette.bg})!important;border-color:${palette.border}!important}html.admin-portal body.admin-body:not(.owner-page) .admin-main{background:${palette.bg}!important}html.admin-portal body.admin-body:not(.owner-page) .admin-head,html.admin-portal body.admin-body:not(.owner-page) .admin-card,html.admin-portal body.admin-body:not(.owner-page) .qstat,html.admin-portal body.admin-body:not(.owner-page) .detail,html.admin-portal body.admin-body:not(.owner-page) .user-panel,html.admin-portal body.admin-body:not(.owner-page) .content-row,html.admin-portal body.admin-body:not(.owner-page) .team-stat,html.admin-portal body.admin-body:not(.owner-page) .finance-card{background-color:${palette.surface}!important;border-color:${palette.border}!important;color:${palette.text}!important}html.admin-portal body.admin-body:not(.owner-page) .admin-nav a{color:${palette.muted}!important}html.admin-portal body.admin-body:not(.owner-page) .admin-nav a.active,html.admin-portal body.admin-body:not(.owner-page) .admin-nav a:hover{background:${palette.surfaceAlt}!important;border-color:${palette.accent}!important;color:${palette.text}!important}html.admin-portal body.admin-body:not(.owner-page) .admin-nav .nav-icon{color:${palette.accent}!important}html.admin-portal body.admin-body:not(.owner-page) .admin-nav-group-title,html.admin-portal body.admin-body:not(.owner-page) .admin-muted,html.admin-portal body.admin-body:not(.owner-page) .muted,html.admin-portal body.admin-body:not(.owner-page) .sub{color:${palette.muted}!important}html.admin-portal body.admin-body:not(.owner-page) h1,html.admin-portal body.admin-body:not(.owner-page) h2,html.admin-portal body.admin-body:not(.owner-page) h3,html.admin-portal body.admin-body:not(.owner-page) .admin-brand-wordmark{color:${palette.text}!important}html.admin-portal body.admin-body:not(.owner-page) .admin-brand-wordmark>span,html.admin-portal body.admin-body:not(.owner-page) a:not(.admin-btn){color:${palette.accent}!important}html.admin-portal body.admin-body:not(.owner-page) input,html.admin-portal body.admin-body:not(.owner-page) select,html.admin-portal body.admin-body:not(.owner-page) textarea{background:${palette.bg}!important;border-color:${palette.border}!important;color:${palette.text}!important}html.admin-portal body.admin-body:not(.owner-page) .admin-btn.primary,html.admin-portal body.admin-body:not(.owner-page) button.primary{background:linear-gradient(110deg,${palette.accent},${palette.accent2})!important;border-color:transparent!important;color:#fff!important}html.admin-portal body.admin-body:not(.owner-page) .positive,html.admin-portal body.admin-body:not(.owner-page) .status-ok{color:${palette.positive}!important}html.admin-portal body.admin-body:not(.owner-page) .warning{color:${palette.warning}!important}html.admin-portal body.admin-body:not(.owner-page) .negative{color:${palette.negative}!important}html.admin-portal body.admin-body:not(.owner-page) .team-dashboard-page .owner-dashboard-header{border-color:${palette.accent}!important}`;
  };
  window.applyTeamTheme=applyTeamTheme;
  applyTeamTheme();
}
if(location.pathname.includes('/admin/')&&!/\/(?:team-dashboard|login)\.html$/i.test(location.pathname))document.documentElement.classList.add('team-blue-subpage');
if(location.pathname.includes('/admin/')){
  const replaceOwnerLabel=value=>String(value??'').replace(/\bowner\b/gi,'yönetici');
  const updateOwnerLabels=root=>{
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let node;
    while((node=walker.nextNode())){if(node.parentElement?.closest('script,style,noscript'))continue;const next=replaceOwnerLabel(node.nodeValue);if(next!==node.nodeValue)node.nodeValue=next;}
    (root.matches?.('[title],[aria-label],[placeholder]')?[root]:[]).concat(Array.from(root.querySelectorAll?.('[title],[aria-label],[placeholder]')||[])).forEach(element=>{for(const attr of ['title','aria-label','placeholder'])if(element.hasAttribute(attr)){const current=element.getAttribute(attr),next=replaceOwnerLabel(current);if(next!==current)element.setAttribute(attr,next);}});
  };
  const observeOwnerLabels=()=>{const body=document.body;if(!body)return;updateOwnerLabels(body);new MutationObserver(records=>records.forEach(record=>{if(record.type==='characterData')updateOwnerLabels(record.target.parentElement||body);else record.addedNodes.forEach(node=>{if(node.nodeType===Node.ELEMENT_NODE)updateOwnerLabels(node);else if(node.nodeType===Node.TEXT_NODE){const next=replaceOwnerLabel(node.nodeValue);if(next!==node.nodeValue)node.nodeValue=next;}});})).observe(body,{subtree:true,childList:true,characterData:true});};
  if(document.body)observeOwnerLabels();else document.addEventListener('DOMContentLoaded',observeOwnerLabels,{once:true});
}

function formatTime(s){let m=Math.floor(s/60),sec=s%60;return String(m).padStart(2,'0')+':'+String(sec).padStart(2,'0')}
function tick(){document.querySelectorAll('.timer').forEach(el=>{let s=parseInt(el.dataset.seconds||'0');if(s>0)s--;el.dataset.seconds=s;el.textContent=s?formatTime(s):'Otomatik reddediliyor';el.classList.remove('timer-green','timer-yellow','timer-red');if(s>600)el.classList.add('timer-green');else if(s>300)el.classList.add('timer-yellow');else if(s>0)el.classList.add('timer-red');else{el.classList.add('timer-red');if(el.dataset.autored==='1'){el.textContent='Otomatik reddedildi'}}})}
setInterval(tick,1000)

window.transactionNetworkMarkup=function(transaction={}){
  const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const network=String(transaction.network||'').trim().toUpperCase().replace(/[\s_-]/g,'');
  const address=[transaction.address,transaction.destinationAddress,transaction.iban,transaction.bankIban,transaction.accountNumber,transaction.walletAddress,transaction.depositAddress].find(value=>String(value||'').trim())||'';
  const isBank=network==='BANK'||network==='IBAN'||/^TR\d{6,}/i.test(String(address).replace(/[\s-]/g,''));
  if(isBank){
    const directory=window.SafePaysBankDirectory;
    const bank=directory?.getBank(address);
    return bank?directory.logoMarkup(bank,'/assets/bank-logos/'): '<span class="bank-brand bank-brand-unknown"><span class="bank-brand-name">Banka IBAN</span></span>';
  }
  if(network==='TRC20'||network==='ERC20')return `<span class="network-inline ${network==='TRC20'?'trc':'erc'}">${network==='TRC20'?'TRC-20':'ERC-20'}</span>`;
  return `<span class="network-text">${escape(transaction.network||'—')}</span>`;
};

let supportTeamAccountsPromise=null;
window.buildSupportTransactionSummary=function(transaction,user={},team={},assignedTeam=null){
  if(!transaction)return '';
  const value=(...items)=>items.find(item=>item!==undefined&&item!==null&&String(item).trim()!=='')??'—';
  const clean=item=>String(item??'—').replace(/[\r\n|]+/g,' ').replace(/\s+/g,' ').trim()||'—';
  const formatDate=item=>{if(!item||item==='—')return '—';const date=new Date(item);return Number.isNaN(date.getTime())?clean(item):date.toLocaleString('tr-TR',{hour12:false});};
  const firstName=value(user.firstName,transaction.firstName,transaction.userFirstName),lastName=value(user.lastName,transaction.lastName,transaction.userLastName);
  const name=clean([firstName,lastName].filter(part=>part!=='—').join(' ')||value(user.fullName,user.name,transaction.userName,transaction.memberName,transaction.userId,user.id));
  const username=clean(value(user.username,transaction.username,transaction.userUsername)).replace(/^@/,'');
  const currency=String(value(transaction.currency,'USDT')).toUpperCase();
  const amount=Number(transaction.receivedAmount??transaction.approvedAmount??transaction.amount);
  const amountText=`${Number.isFinite(amount)?amount.toFixed(2):'0.00'} ${currency==='TRY'?'₺':currency}`;
  const statusLabel={pending:'Bekliyor',approved:'Onaylandı',rejected:'Reddedildi','auto-rejected':'Süresi doldu',cancelled:'İptal edildi',reversed:'Geri alındı'};
  const status=clean(statusLabel[transaction.status]||value(transaction.status));
  const address=clean(value(transaction.address,transaction.iban,transaction.bankIban,transaction.accountNumber,transaction.walletAddress,transaction.depositAddress,transaction.payoutTxHash,transaction.txHash));
  const directory=window.SafePaysBankDirectory;
  const bank=directory?.getBank(address);
  const rawNetwork=String(transaction.network||'').trim().toUpperCase().replace(/[\s_-]/g,'');
  const bankName=bank?.name==='İş Bankası'?'Türkiye İş Bankası':bank?.name;
  const networkName=rawNetwork==='TRC20'?'TRC-20':rawNetwork==='ERC20'?'ERC-20':rawNetwork==='BANK'||rawNetwork==='IBAN'?'Banka IBAN':value(transaction.network);
  const channel=clean(value(bankName,transaction.bankName,transaction.bank,networkName));
  const company=value(transaction.companyName,transaction.company,transaction.merchantName,user.companyName);
  const isTeamAccount=['Team Admin','team_admin','team'].includes(team.role);
  const teamEmail=value(transaction.teamEmail,transaction.claimedByTeamEmail,assignedTeam?.email,isTeamAccount?team.email:undefined);
  const rawTransactionTeamName=value(transaction.teamDisplayName,transaction.groupName,transaction.teamName);
  const transactionTeamName=['Havuzda','Atanmamış','—'].includes(String(rawTransactionTeamName))||String(rawTransactionTeamName).includes('@')?undefined:rawTransactionTeamName;
  const group=value(transactionTeamName,transaction.claimedByTeamName,assignedTeam?.name,isTeamAccount?team.name:undefined,assignedTeam?.email,teamEmail,assignedTeam?.id,transaction.teamAccountId,transaction.claimedByTeamId);
  const transactionType=transaction.type==='deposit'?'Yatırım':transaction.type==='withdrawal'?'Çekim':value(transaction.type);
  const updatedAt=value(transaction.updatedAt,transaction.decisionAt,transaction.claimedAt,transaction.createdAt);
  return [
    `📎 ID : ${clean(value(transaction.id))}`,
    `👤 Müşteri : ${name}`,
    `✉️ Kullanıcı adı : ${username}`,
    `🌐 Firma : ${company==='—'?'—':'- '+clean(company)}`,
    `🏦 Banka : ${channel}`,
    `👥 Grup : ${group==='—'?'—':'- '+clean(group)}`,
    `💳 Hesap : ${address==='—'?'—':'('+address+')'}`,
    `💰 Miktar : ${amountText}`,
    `📊 İşlem türü : ${transactionType}`,
    `📌 Durum : ${status}`,
    `🕒 Oluşturma : ${formatDate(transaction.createdAt)}`,
    `🔁 Güncelleme : ${formatDate(updatedAt)}`
  ].join('\n');
};
window.copySupportTransactionDetails=async function(transaction,user={},team={}){
  if(!transaction)return false;
  const value=(...items)=>items.find(item=>item!==undefined&&item!==null&&String(item).trim()!=='')??'—';
  const isTeamAccount=['Team Admin','team_admin','team'].includes(team.role);
  const teamId=value(transaction.teamAccountId,transaction.teamId,transaction.claimedByTeamId,isTeamAccount?team.id:undefined);
  let assignedTeam=null;
  if(location.pathname.includes('/owner/')&&teamId!=='—'&&typeof window.adminFetch==='function'){
    try{supportTeamAccountsPromise=supportTeamAccountsPromise||window.adminFetch('/team-accounts').then(data=>Array.isArray(data.accounts)?data.accounts:[]);assignedTeam=(await supportTeamAccountsPromise).find(account=>String(account.id)===String(teamId))||null;}
    catch(_){supportTeamAccountsPromise=null;}
  }
  const summary=window.buildSupportTransactionSummary(transaction,user,team,assignedTeam);
  try{if(navigator.clipboard&&window.isSecureContext)await navigator.clipboard.writeText(summary);else throw new Error('clipboard_unavailable');}
  catch(_){const field=document.createElement('textarea');field.value=summary;field.style.position='fixed';field.style.opacity='0';document.body.appendChild(field);field.select();let copied=false;try{copied=document.execCommand('copy');}catch(__){}finally{field.remove();}if(!copied){if(window.showAppModal)window.showAppModal('Kopyalama yapılamadı','İşlem özeti panoya aktarılamadı. Tarayıcı pano iznini kontrol edin.','error');return false;}}
  return true;
};

// Apply consistent semantic colors to financial values in every staff table.
// Header mapping covers report tables; transaction rows also use their type or
// ledger direction when the amount column itself is generically labeled.
(function installFinancialAmountColors(){
  const normalize=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('tr-TR');
  function category(label){
    const text=normalize(label);
    if(/komisyon|commission|bonus|prim/.test(text))return 'amount-commission';
    if(/yatirim|deposit|gelen tutar|alinan yatirim/.test(text))return 'amount-deposit';
    if(/cekim|withdraw|odenen tutar/.test(text))return 'amount-withdrawal';
    if(/kasa|bakiye|balance|mevcut tutar/.test(text))return 'amount-cash';
    return '';
  }
  function mark(cell,className){if(className&&!cell.classList.contains(className))cell.classList.add(className);}
  function scan(root=document){
    const tables=new Set(root.matches?.('table')?[root]:[]);
    const parentTable=root.closest?.('table');if(parentTable)tables.add(parentTable);
    root.querySelectorAll('table').forEach(table=>tables.add(table));
    tables.forEach(table=>{
      const headers=[...table.querySelectorAll('thead tr:last-child th')];
      if(!headers.length)return;
      const kinds=headers.map(header=>category(header.textContent));
      const amountIndexes=headers.map((header,index)=>/tutar|miktar|amount|usdt/i.test(normalize(header.textContent))?index:-1).filter(index=>index>=0);
      const typeIndex=headers.findIndex(header=>/tur|islem|direction|yon/.test(normalize(header.textContent)));
      table.querySelectorAll('tbody tr').forEach(row=>{
        const cells=[...row.cells];
        kinds.forEach((kind,index)=>{if(kind&&cells[index])mark(cells[index],kind);});
        if(typeIndex<0||!cells[typeIndex])return;
        const type=normalize(cells[typeIndex].textContent);
        const rowKind=/yatirim|deposit|credit|giris/.test(type)?'amount-deposit':/cekim|withdraw|debit|cikis/.test(type)?'amount-withdrawal':'';
        if(rowKind)amountIndexes.forEach(index=>{if(cells[index])mark(cells[index],rowKind);});
      });
    });
  }
  function start(){scan();new MutationObserver(records=>{for(const record of records){for(const node of record.addedNodes){if(node.nodeType!==1)continue;if(node.matches('table'))scan(node.parentElement||document);else scan(node);}}}).observe(document.body,{childList:true,subtree:true});}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
})();

// Add a compact, ID-only copy action beside transaction IDs in every dynamically rendered panel.
(function installTransactionIdCopy(){
  const selector='.txid,.overview-link,#transactionAuditRows td.mono,.finance-table tbody tr td:first-child strong';
  const copyIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
  function attach(root=document){
    const targets=[];
    if(root.matches?.(selector))targets.push(root);
    root.querySelectorAll?.(selector).forEach(target=>targets.push(target));
    targets.forEach(target=>{
      if(target.dataset.idCopyReady==='1')return;
      const id=String(target.dataset.transactionId||target.textContent||'').trim().replace(/^#/,'' );
      if(!id||id==='—')return;
      target.dataset.idCopyReady='1';
      const button=document.createElement('button');
      button.type='button';button.className='transaction-id-copy';button.title='Yalnızca işlem ID’sini kopyala';button.setAttribute('aria-label','Yalnızca işlem ID’sini kopyala');button.dataset.transactionId=id;button.innerHTML=copyIcon;
      target.insertAdjacentElement('afterend',button);
    });
  }
  async function copyId(button){
    const value=button.dataset.transactionId||'';
    if(!value)return;
    try{await navigator.clipboard.writeText(value);}
    catch(_){const input=document.createElement('textarea');input.value=value;input.style.position='fixed';input.style.opacity='0';document.body.appendChild(input);input.select();try{document.execCommand('copy');}finally{input.remove();}}
    const old=button.innerHTML;button.innerHTML='✓';button.classList.add('copied');setTimeout(()=>{button.innerHTML=old;button.classList.remove('copied')},1000);
  }
  function start(){
    attach();
    document.addEventListener('click',event=>{const button=event.target.closest?.('.transaction-id-copy');if(button){event.preventDefault();copyId(button);}});
    new MutationObserver(records=>records.forEach(record=>record.addedNodes.forEach(node=>{if(node.nodeType===1)attach(node);}))).observe(document.body,{childList:true,subtree:true});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
})();

function filterTable(){let q=(document.getElementById('search')?.value||'').toLowerCase();document.querySelectorAll('#requests tr').forEach((r,i)=>{if(i===0)return;r.style.display=r.innerText.toLowerCase().includes(q)?'':'none'})}
function showTeamDepositToggleWarning(message){
  let backdrop=document.getElementById('teamDepositWarningBackdrop');
  if(!backdrop){
    backdrop=document.createElement('div');backdrop.id='teamDepositWarningBackdrop';backdrop.className='team-deposit-warning-backdrop';backdrop.hidden=true;
    backdrop.innerHTML='<section class="team-deposit-warning" role="alertdialog" aria-modal="true" aria-labelledby="teamDepositWarningTitle" aria-describedby="teamDepositWarningMessage"><div class="team-deposit-warning-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M12 3.5 21 20H3L12 3.5Z"/><path d="M12 9v5m0 2.5h.01"/></svg></div><p class="team-deposit-warning-kicker">YATIRIM ALIMI</p><h2 id="teamDepositWarningTitle">Yatırım alımı açılamadı</h2><p id="teamDepositWarningMessage" class="team-deposit-warning-message"></p><button type="button" class="team-deposit-warning-close">Anladım</button></section>';
    document.body.appendChild(backdrop);
    const close=()=>{backdrop.hidden=true;document.getElementById('teamInvestmentToggleShared')?.focus();};
    backdrop.querySelector('.team-deposit-warning-close')?.addEventListener('click',close);
    backdrop.addEventListener('click',event=>{if(event.target===backdrop)close();});
    document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!backdrop.hidden)close();});
  }
  const text=backdrop.querySelector('#teamDepositWarningMessage');if(text)text.textContent=String(message||'Yatırım alımı açılamadı. Lütfen teminat ve kapasite bilgilerinizi kontrol edin.');
  backdrop.hidden=false;backdrop.querySelector('.team-deposit-warning-close')?.focus();
}

function setupSharedProfile(){
  const a=window.SafeAdmin?.current?.();
  if(!a) return;
  const isOwner=a.role==='Super Admin';
  let head=document.querySelector('.admin-head') || document.querySelector('.team-head');
  if(!head){head=document.createElement('div');head.className='admin-head admin-shared-head';document.querySelector('.admin-main')?.prepend(head);}
  if(!head) return;
  if(!isOwner){
    document.querySelectorAll('button').forEach(button=>{
      if(!String(button.id||'').toLowerCase().includes('refresh')&&!button.classList.contains('refresh-button'))return;
      const icon=button.querySelector('svg');
      if(icon){icon.classList.add('team-refresh-icon');return;}
      const mark=document.createElement('span');mark.className='team-refresh-icon';mark.setAttribute('aria-hidden','true');mark.innerHTML='<svg viewBox="0 0 24 24"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.6 9a7 7 0 0 1 11.7-2L20 12M4 12l2.7 5a7 7 0 0 0 11.7-2"/></svg>';
      button.prepend(mark);
    });
  }
  if(!isOwner){
    head.classList.add('admin-shared-head');
    head.querySelectorAll('.admin-muted').forEach(node=>node.remove());
  }

  // Keep one shared profile control set on every staff page.
  // The circular control keeps the header compact while exposing profile actions.
  const legacyUser=head.querySelector('.admin-user');
  if(legacyUser && legacyUser.id!=='adminCurrentUser') legacyUser.remove();

  let box=document.getElementById('adminToolsShared');
  if(!box){
    box=document.createElement('div');
    box.className='admin-tools';
    box.id='adminToolsShared';
    box.innerHTML='<button type="button" class="admin-user-link team-profile-chip" id="adminCurrentUser" aria-label="Hesap menüsünü aç" title="Hesap menüsü"><span class="team-profile-avatar" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.25"></circle><path d="M5.2 20c.55-3.8 2.85-5.8 6.8-5.8s6.25 2 6.8 5.8"></path></svg></span></button>';
    const host = head.classList.contains('team-head') ? (head.querySelector('.team-head > div:last-child') || head) : head;
    const dateCard = host.querySelector('.date-card');
    if(dateCard) host.insertBefore(box,dateCard); else host.appendChild(box);
  }

  if(!isOwner&&!document.getElementById('teamCashShared')){
    const cash=document.createElement('section');cash.id='teamCashShared';cash.className='team-cash-shared';cash.setAttribute('aria-label','Ekip kasası canlı durumu');
    cash.innerHTML='<span class="team-cash-shared-status" id="teamCashSharedStatus"><i></i> Yatırım durumu alınıyor</span><span><small id="teamCashSharedAvailableLabel">Alınabilecek yatırım miktarı</small><b id="teamCashSharedAvailable">—</b><em id="teamCashSharedAvailableNote">Kullanılabilir kapasite</em></span>';
    const tools=document.getElementById('adminToolsShared');if(tools)head.insertBefore(cash,tools);else head.appendChild(cash);
    const refresh=async()=>{try{const r=await fetch('/api/admin/me',{credentials:'include',cache:'no-store'}),d=await r.json();if(!r.ok)throw new Error('unavailable');const x=d.admin||{},currency=x.currency==='TRY'?'TRY':'USDT',money=n=>Number(n||0).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:2})+' '+currency,total=Number(x.collateralTotal||0),unsecured=total<=0,active=x.acceptingDeposits===undefined?x.active!==false&&!x.depositsPaused&&!x.collateralPaused:!!x.acceptingDeposits,status=document.getElementById('teamCashSharedStatus');document.getElementById('teamCashSharedAvailable').textContent=money(unsecured?x.investmentCapacityAvailable:x.collateralAvailable);document.getElementById('teamCashSharedAvailableNote').textContent=unsecured?'Ödenmiş çeklerden kalan tutar':'Kalan teminat';status.dataset.state=active?'active':'paused';status.innerHTML='<i></i> Yatırım alımı '+(active?'aktif':'pasif');const profile=document.getElementById('adminCurrentUser'),label=profile?.querySelector('.team-profile-label b');if(label&&x.displayName){label.textContent=x.displayName;const cached=window.SafeAdmin?.current?.();if(cached)window.SafeAdmin.setSessionProfile({...cached,displayName:x.displayName,name:x.displayName});}}catch(_){const status=document.getElementById('teamCashSharedStatus');if(status){status.dataset.state='stale';status.innerHTML='<i></i> Durum güncellenemedi';}}};
    refresh();window.addEventListener('team-investment-capacity-refresh',refresh);if(!window.__teamCashSharedTimer)window.__teamCashSharedTimer=setInterval(()=>{if(document.visibilityState==='visible')refresh();},3000);
  }

  if(!isOwner){
    let control=document.getElementById('teamInvestmentControlShared');
    if(!control){
      control=document.createElement('div');control.id='teamInvestmentControlShared';control.className='team-investment-control-shared';control.innerHTML='<span>Yatırım alımı</span><button id="teamInvestmentToggleShared" class="team-investment-toggle-shared" type="button" role="switch" aria-checked="false" aria-label="Yatırım alımını aç veya kapat"><i></i></button>';
      const cash=document.getElementById('teamCashShared');if(cash)cash.after(control);else head.appendChild(control);
    }
    const toggle=control.querySelector('button');
    const refreshToggle=async()=>{try{const r=await fetch('/api/admin/me',{credentials:'include',cache:'no-store'}),d=await r.json();if(!r.ok)throw new Error('unavailable');const x=d.admin||{},active=x.acceptingDeposits===undefined?x.active!==false&&!x.depositsPaused&&!x.collateralPaused:!!x.acceptingDeposits;control.hidden=!x.allowSelfDisable;toggle.disabled=!x.allowSelfDisable;toggle.setAttribute('aria-checked',String(active));toggle.title=active?'Yatırım alımını durdur':'Yatırım alımını aç';const legacy=document.getElementById('selfDisableTeam');if(legacy)legacy.setAttribute('aria-checked',String(active));}catch(_){toggle.disabled=true;toggle.title='Durum alınamadı';}};
    if(!toggle.dataset.bound){
      toggle.dataset.bound='1';
      toggle.addEventListener('click',async()=>{toggle.disabled=true;toggle.classList.add('is-loading');toggle.setAttribute('aria-busy','true');const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);try{const r=await fetch('/api/admin/team/self-disable',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({depositsPaused:toggle.getAttribute('aria-checked')==='true'}),signal:controller.signal}),data=await r.json();if(!r.ok)throw new Error(data.message||data.error||'Yatırım alım durumu değiştirilemedi');await refreshToggle();if(data.acceptingDeposits===false&&!data.depositsPaused){showTeamDepositToggleWarning('Yatırım alımı açılamadı. Ekibin kullanılabilir teminat kapasitesi bulunmuyor. Önce çekim ödeyerek kapasite oluşturun.');return;}document.dispatchEvent(new CustomEvent('team-deposit-status-changed',{detail:data}));}catch(error){showTeamDepositToggleWarning(error.name==='AbortError'?'Sunucu yanıtı zaman aşımına uğradı. Yatırım alım durumu değişmemiş olabilir; sayfayı yenileyip yeniden deneyin.':error.message||'Yatırım alım durumu değiştirilemedi.');await refreshToggle();}finally{clearTimeout(timeout);toggle.classList.remove('is-loading');toggle.removeAttribute('aria-busy');toggle.disabled=false;}});
    }
    // Remove the dashboard-only duplicate so the shared control is the single source of truth.
    document.getElementById('selfDisableTeamControl')?.remove();
    refreshToggle();if(!window.__teamInvestmentToggleTimer)window.__teamInvestmentToggleTimer=setInterval(refreshToggle,15000);
  }

  const u=document.getElementById('adminCurrentUser');
  if(u){
    u.type='button';
    u.setAttribute('aria-label','Hesap menüsünü aç');
    u.title='Hesap menüsü';
    const initials=String(a.email||a.name||'EP').split('@')[0].split(/[ ._-]+/).filter(Boolean).slice(0,2).map(part=>part[0].toLocaleUpperCase('tr-TR')).join('')||'EP';
    u.innerHTML=isOwner?'<span class="team-profile-avatar" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.25"></circle><path d="M5.2 20c.55-3.8 2.85-5.8 6.8-5.8s6.25 2 6.8 5.8"></path></svg></span>':'<span class="team-profile-avatar" aria-hidden="true">'+initials+'</span><span class="team-profile-label"><b>'+String(a.displayName||a.name||'Ekip hesabı').replace(/[&<>"']/g,'')+'</b><small>'+String(a.email||'Güvenli oturum').replace(/[&<>"']/g,'')+'</small></span><span class="team-profile-chevron" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"></path></svg></span>';
    if(!u.dataset.dropdownReady){
      u.dataset.dropdownReady='1';
      u.setAttribute('aria-haspopup','menu');
      u.setAttribute('aria-expanded','false');
      u.setAttribute('aria-controls','teamProfileMenu');
      const menu=document.createElement('div');
      menu.className='team-profile-menu';
      menu.id='teamProfileMenu';
      menu.setAttribute('role','menu');
      const profileHref=isOwner?'../owner/profile.html':'profile.html';
      const securityHref=isOwner?'../owner/profile.html#security':'profile.html#security';
      menu.innerHTML=
        '<a href="'+profileHref+'" role="menuitem" class="team-menu-item"><span class="team-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.2"></circle><path d="M5 20c.7-4 3-6 7-6s6.3 2 7 6"></path></svg></span><span>Profilim</span></a>'+
        '<a href="'+securityHref+'" role="menuitem" class="team-menu-item"><span class="team-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3 19 6v5c0 4.5-2.8 7.5-7 10-4.2-2.5-7-5.5-7-10V6l7-3Z"></path><path d="m9 12 2 2 4-4"></path></svg></span><span>Güvenlik</span></a>'+
        '<div class="team-menu-divider"></div>'+
        '<button type="button" role="menuitem" class="team-menu-item team-menu-logout"><span class="team-menu-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9"></path></svg></span><span>Çıkış Yap</span></button>';
      u.parentElement.style.position='relative';
      u.parentElement.appendChild(menu);
      const close=()=>{menu.classList.remove('open');u.setAttribute('aria-expanded','false')};
      u.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();const open=menu.classList.toggle('open');u.setAttribute('aria-expanded',open?'true':'false')});
      menu.addEventListener('click',e=>e.stopPropagation());
      document.addEventListener('click',close);
      document.addEventListener('keydown',event=>{if(event.key==='Escape'&&menu.classList.contains('open')){close();u.focus();}});
      menu.querySelector('.team-menu-logout').addEventListener('click',async()=>{
        const ownerPortal=location.pathname.includes('/owner/');
        try{await fetch(ownerPortal?'../api/owner/logout':'../api/admin/logout',{method:'POST',credentials:'include'});}catch(_){}
        if(window.SafeAdmin?.clearSessionProfile)SafeAdmin.clearSessionProfile();
        localStorage.removeItem('safepays_portal');
        location.href=ownerPortal?'../owner/login.html':'login.html';
      });
    }
  }

  // Team dashboard previously had its own profile block; the shared controls replace it.
  const legacy=head.querySelector('.team-profile');
  if(legacy) legacy.remove();
}
document.addEventListener('DOMContentLoaded',setupSharedProfile);
window.addEventListener('safepays:portal-ready',setupSharedProfile);
/* Separate portal guard and navigation for Team Admin and Owner pages. */
(function(){
  function current(){try{return window.SafeAdmin?.current?.()||null}catch(e){return null}}
  const ownerPortal=location.pathname.includes('/owner/');
  async function verifyPortalSession(){
    try{
      const r=await fetch(ownerPortal?'../api/owner/me':'../api/admin/me',{credentials:'include',cache:'no-store'});
      if(!r.ok) return false;
      const d=await r.json();
      const identity=ownerPortal?d.owner:d.admin;
      if(ownerPortal?identity?.role!=='owner':identity?.role!=='team_admin')return false;
      if(window.SafeAdmin?.setSessionProfile)SafeAdmin.setSessionProfile({...identity,id:identity.id,email:identity.email,role:ownerPortal?'Super Admin':'Team Admin',name:ownerPortal?'Super Admin':identity.displayName||'Admin Ekibi',permissions:identity.permissions});
      return true;
    }catch(e){ return false; }
  }
  async function guard(){
    const path=location.pathname.split('/').pop()||'dashboard.html';
    if(path==='login.html')return true;
    const serverOk=await verifyPortalSession();
    if(!serverOk){
      localStorage.removeItem('safepays_portal');
      if(window.SafeAdmin?.clearSessionProfile)SafeAdmin.clearSessionProfile();
      location.replace('login.html?denied=1');return false;
    }
    window.dispatchEvent(new Event('safepays:portal-ready'));
    return true;
  }
  async function setupNav(){
    let a=current();
    if(!ownerPortal){
      const brand=document.querySelector('.admin-side .logo');
      if(brand){brand.href='team-dashboard.html';brand.innerHTML='<img class="admin-brand-mark" src="../assets/ecpay-mark-admin.svg?v=20261210.4" alt=""><span class="admin-brand-wordmark">EC <span>PAY</span></span>';}
    }
    const icon=(name)=>{const paths={
      home:'<path d="M3 10.8 12 3l9 7.8"/><path d="M5.5 10v10h13V10"/><path d="M9.5 20v-6h5v6"/>',
      clock:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.2 2"/>',
      check:'<circle cx="12" cy="12" r="8.5"/><path d="m8.3 12 2.4 2.4 5-5"/>',
      x:'<circle cx="12" cy="12" r="8.5"/><path d="m9 9 6 6M15 9l-6 6"/>',
      handshake:'<path d="m4 10 3-3 4 3 4-3 3 3"/><path d="M4 10v6l4 3 4-3 4 3 3-3v-6"/><path d="m8 10 4 3 4-3"/>',
      chart:'<path d="M4 19V9M10 19V5M16 19v-7M21 19H3"/>',
      users:'<circle cx="9" cy="8" r="3"/><path d="M3.5 19c.6-3.3 2.5-5 5.5-5s4.9 1.7 5.5 5"/><path d="M15 6.5a3 3 0 0 1 0 5.8M16 14c2.1.4 3.4 2 4 5"/>',
      wallet:'<path d="M4 6.5h13.5A2.5 2.5 0 0 1 20 9v8.5A2.5 2.5 0 0 1 17.5 20H5a2 2 0 0 1-2-2V7.5A1.5 1.5 0 0 1 4.5 6H18"/><path d="M15 12h5v4h-5a2 2 0 1 1 0-4Z"/>',
      coins:'<circle cx="9" cy="9" r="5.5"/><path d="M9 6.5v5M7 8.5c0-1 4-1 4 0s-4 1-4 2 4 1 4 2"/><path d="M14 14a5.5 5.5 0 0 0 4.5 1.5M15 17a5.5 5.5 0 0 0 2.5 2"/>',
      news:'<path d="M5 4h14v16H5z"/><path d="M8 8h8M8 11h8M8 14h5"/>',
      team:'<circle cx="9" cy="8" r="3"/><path d="M3.5 19c.5-3 2.4-4.5 5.5-4.5s5 1.5 5.5 4.5"/><circle cx="17" cy="9" r="2.2"/><path d="M15 14c2.6.2 4.2 1.7 4.7 4"/>',
      shield:'<path d="M12 3 19 6v5c0 4.5-2.8 7.4-7 10-4.2-2.6-7-5.5-7-10V6l7-3Z"/><path d="m9 12 2 2 4-4"/>',
      user:'<circle cx="12" cy="8" r="3.2"/><path d="M5 20c.7-4 3-6 7-6s6.3 2 7 6"/>',
      settings:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-1.8 1.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-2.6V20a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1-1.8-1.8.1-.1A1.7 1.7 0 0 0 8 15a1.7 1.7 0 0 0-1.6-1H6v-2.6h.4A1.7 1.7 0 0 0 8 10a1.7 1.7 0 0 0-.3-1.9l-.1-.1 1.8-1.8.1.1a1.7 1.7 0 0 0 1.9.3 1.7 1.7 0 0 0 1-1.6v-.2h2.6V5a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1 1.8 1.8-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2V14h-.2a1.7 1.7 0 0 0-1.6 1Z"/>',
      lock:'<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
      back:'<path d="M10 6 4 12l6 6"/><path d="M4 12h16"/>'
    };return `<span class="nav-icon nav-icon-${name}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg></span>`};
    const staffItems=[
      ['team-dashboard.html','home','Genel Bakış'],['requests.html','clock','Bekleyen İşlemler'],['requests.html?type=withdrawal','wallet','Çekim Havuzu'],['history.html?status=approved','check','Onaylanan İşlemler'],['history.html?status=rejected','x','Reddedilen İşlemler'],['reconciliation.html','handshake','Mutabakat'],['reports.html','chart','Raporlar'],['wallet-addresses.html','wallet','Cüzdan Hesapları'],['profile.html','user','Profilim'],['profile.html#security','settings','Ayarlar'],['team-theme.html','settings','Tema Renkleri']
    ];
    const ownerItems=[
      ['member-operations.html','user','Kullanıcılar'],
      ['dashboard.html','home','Genel Bakış'],['requests.html','clock','Bekleyen İşlemler'],['withdrawal-pool.html','clock','Çekim Talepleri'],['history.html?status=approved','check','Onaylanan İşlemler'],['history.html?status=rejected','x','Reddedilen İşlemler'],['reconciliation.html','handshake','Mutabakat'],['reports.html','chart','Raporlar'],['wallet-addresses.html','wallet','Cüzdan Hesapları'],['support.html','news','Destek Talepleri'],['content.html','news','Site İçeriği'],['audit.html','shield','Audit Logları'],['settings.html','settings','Ayarlar'],['profile.html','user','Profilim']
    ];
    const staffGroups=[
      ['GENEL',staffItems.slice(0,1)],['İŞLEMLER',staffItems.slice(1,5)],['FİNANS',staffItems.slice(5,8)],['HESAP',staffItems.slice(8)]
    ];
    let isOwner=ownerPortal&&a?.role==='Super Admin';
    const getItems=profile=>isOwner?ownerItems:staffItems.filter(([href])=>{
      const file=href.split('?')[0],permissions=profile?.permissions||{};
      if(['requests.html','withdrawal-pool.html','history.html'].includes(file))return permissions.transactions!==false;
      if(['reconciliation.html','reports.html'].includes(file))return permissions.reports!==false;
      if(file==='wallet-addresses.html')return permissions.wallets!==false;
      return true;
    });
    const renderStaffNav=profile=>{if(ownerPortal)return;document.querySelectorAll('.admin-nav').forEach(nav=>{
      const items=getItems(profile);
      const children=[];
      const testRunId=new URLSearchParams(location.search).get('testRunId');
      staffGroups.forEach(([title,groupItems])=>{
        const visible=groupItems.filter(item=>items.includes(item));if(!visible.length)return;
        const heading=document.createElement('div');heading.className='admin-nav-group-title';heading.textContent=title;children.push(heading);
        visible.forEach(([href,ico,label])=>{const el=document.createElement('a'),target=new URL(href,location.href),file=target.pathname.split('/').pop();if(testRunId&&['team-dashboard.html','requests.html','history.html','reconciliation.html','reports.html','wallet-addresses.html'].includes(file))target.searchParams.set('testRunId',testRunId);el.href=target.href;el.innerHTML=icon(ico)+'<span>'+label+'</span>';children.push(el);});
      });
      nav.replaceChildren(...children);
      const path=location.pathname.split('/').pop()||'dashboard.html';
      const currentUrl=new URL(location.href);
      const routeKey=url=>{
        const file=url.pathname.split('/').pop()||'';
        if(file==='requests.html')return `requests:${url.searchParams.get('type')==='withdrawal'?'withdrawal':'deposit'}`;
        if(file==='history.html')return `history:${url.searchParams.get('status')||'approved'}`;
        if(file==='profile.html')return url.hash==='#security'?'profile:security':'profile:main';
        return file;
      };
      nav.querySelectorAll('a').forEach(el=>{const target=new URL(el.href,location.href),active=routeKey(target)===routeKey(currentUrl);el.classList.toggle('active',active);if(active)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});
    });};
    renderStaffNav(a);
    if(!window.__safeProfileNavHashBound){window.__safeProfileNavHashBound=true;window.addEventListener('hashchange',()=>renderStaffNav(current()));}
    const side=document.querySelector('.admin-side');
    if(side && !document.getElementById('adminMenuToggle')){
      const b=document.createElement('button');b.id='adminMenuToggle';b.className='admin-menu-toggle';b.setAttribute('aria-label','Menüyü aç/kapat');b.innerHTML='☰';document.body.appendChild(b);
      b.onclick=()=>{side.classList.toggle('open');document.body.classList.toggle('admin-nav-open')};
      document.addEventListener('click',e=>{if(document.body.classList.contains('admin-nav-open')&&!side.contains(e.target)&&e.target!==b){side.classList.remove('open');document.body.classList.remove('admin-nav-open')}});
    }
    if(!(await guard())) return;
    a=current();
    isOwner=ownerPortal&&a?.role==='Super Admin';
    try{localStorage.setItem('safepays_portal',isOwner?'owner':'admin')}catch(_){}
    renderStaffNav(a);
    if(location.search.includes('access=denied')){
      const note=document.createElement('div');note.className='owner-access-note';note.textContent='Bu bölüm yalnızca Site Sahibi hesabına açıktır.';document.body.appendChild(note);
    }
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',setupNav);else setupNav();
})();

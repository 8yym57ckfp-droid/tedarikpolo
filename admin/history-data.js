let historyTransactions = [];
let historyUsers = new Map();
let historyTeamCurrency = '';
let typeFilter = new URLSearchParams(location.search).get('type') || 'deposit';
let statusFilter = new URLSearchParams(location.search).get('status') || 'approved';
const requestedUser = new URLSearchParams(location.search).get('user') || '';
const historyTestRunId = new URLSearchParams(location.search).get('testRunId') || '';
const historyPageSize = 40;
let historyPage = 1;
let historyLoadInFlight = false;
const historyById = id => historyTransactions.find(x => String(x.id) === String(id));
const historyMoney = (n,currency='USDT') => Number(n || 0).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: currency==='TRY'?2:8 }) + ' '+currency;
const historyDate = value => value ? new Date(value).toLocaleString('tr-TR') : '—';
const historyEsc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function historyStatus(status) {
  if (status === 'approved') return '<span class="status s-approved">Onaylandı</span>';
  if (status === 'auto-rejected') return '<span class="status s-auto">Oto-red</span>';
  return '<span class="status s-rejected">Reddedildi</span>';
}
function historyNetwork(transaction) { if(historyTeamCurrency==='TRY'&&['TRC20','ERC20'].includes(transaction.network))return '<span class="network-text">Transfer</span>';return window.transactionNetworkMarkup?.(transaction) || `<span class="network-text">${historyEsc(transaction.network||'—')}</span>`; }
function syncHistoryNetworkFilter(){const select=document.getElementById('network');if(!select)return;if(location.pathname.includes('/owner/')){select.hidden=false;return;}if(!historyTeamCurrency)return;select.hidden=false;if(historyTeamCurrency==='TRY'){select.innerHTML='<option value="all">Tüm kanallar</option><option value="BANK">Banka / IBAN</option>';select.value='all';}else{select.innerHTML='<option value="all">Tüm ağlar</option><option value="TRC20">TRC20</option><option value="ERC20">ERC20</option>';}}
function historyStats() {
  document.getElementById('approvedCount').textContent = historyTransactions.filter(x => x.status === 'approved').length;
  document.getElementById('rejectedCount').textContent = historyTransactions.filter(x => ['rejected','auto-rejected'].includes(x.status)).length;
  document.getElementById('autoCount').textContent = historyTransactions.filter(x => x.status === 'auto-rejected').length;
  document.getElementById('depositTotal').textContent = historyTransactions.filter(x => x.type === 'deposit').length;
  document.getElementById('withdrawalTotal').textContent = historyTransactions.filter(x => x.type === 'withdrawal').length;
}
function openHistoryDetails(id) {
  const tx=historyById(id);if(!tx)return;
  const user=historyUsers.get(String(tx.userId))||{},name=[user.firstName,user.lastName].filter(Boolean).join(' ')||user.email||tx.userId||'—';
  const fields=[['İşlem ID',tx.id],['Kullanıcı',name],['E-posta',user.email],['Tür',tx.type==='deposit'?'Yatırım':'Çekim'],['Tutar',historyMoney(tx.amount,tx.currency||'USDT')],['Ağ / Kanal',tx.network],['TX hash',tx.txHash],['Hedef adres',tx.address],['Oluşturulma',historyDate(tx.createdAt)],['Karar zamanı',historyDate(tx.decisionAt)],['Durum',tx.status==='approved'?'Onaylandı':tx.status==='auto-rejected'?'Otomatik reddedildi':'Reddedildi'],['Açıklama',tx.decisionReason||tx.rejectionReason||tx.adminNote]];
  document.getElementById('historyDetailsTitle').textContent=`${tx.type==='deposit'?'Yatırım':'Çekim'} işlemi`;
  document.getElementById('historyDetailsBody').innerHTML=fields.filter(([,value])=>value!==undefined&&value!==null&&String(value).trim()!=='').map(([label,value])=>`<div class="history-detail-field"><span>${historyEsc(label)}</span><strong>${historyEsc(value)}</strong></div>`).join('');
  const dialog=document.getElementById('historyDetailsDialog');dialog.hidden=false;document.getElementById('closeHistoryDetails').focus();
}
function closeHistoryDetails(){document.getElementById('historyDetailsDialog').hidden=true;}
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!document.getElementById('historyDetailsDialog').hidden)closeHistoryDetails();});
async function copyHistoryInfo(id) {
  const tx = historyById(id); if (!tx) return;
  const user = historyUsers.get(String(tx.userId)) || {};
  return window.copySupportTransactionDetails?.(tx,user,window.SafeAdmin?.current?.()||{});
}
async function reopenHistoryTransaction(id) {
  const tx=historyById(id); if(!tx || !['rejected','auto-rejected'].includes(tx.status)) return;
  if(!await SafeDialog.confirm(id+' işlemini bekleyenler panosuna tekrar almak istiyor musunuz?')) return;
  try { await adminFetch('/transactions/reopen',{method:'POST',body:JSON.stringify({transactionId:id})}); location.href='requests.html?type='+encodeURIComponent(tx.type)+'&open='+encodeURIComponent(id)+(historyTestRunId?'&testRunId='+encodeURIComponent(historyTestRunId):''); }
  catch(e) { alert(e.message||'İşlem yeniden açılamadı.'); }
}
function renderHistory() {
  const query=(document.getElementById('search').value||'').toLocaleLowerCase('tr-TR').trim();
  const network=document.getElementById('network').value;
  const filtered=historyTransactions.filter(x => x.type===typeFilter && (statusFilter==='all' ? x.status!=='pending' : statusFilter==='approved' ? x.status==='approved' : ['rejected','auto-rejected'].includes(x.status)) && (network==='all'||x.network===network) && [x.id,x.userId,x.txHash,x.address,historyUsers.get(String(x.userId))?.email,historyUsers.get(String(x.userId))?.firstName,historyUsers.get(String(x.userId))?.lastName].filter(Boolean).join(' ').toLocaleLowerCase('tr-TR').includes(query)).sort((a,b)=>new Date(b.decisionAt||b.createdAt)-new Date(a.decisionAt||a.createdAt));
  const pageCount=Math.max(1,Math.ceil(filtered.length/historyPageSize));historyPage=Math.min(Math.max(1,historyPage),pageCount);
  const first=(historyPage-1)*historyPageSize,last=Math.min(filtered.length,first+historyPageSize),pageRows=filtered.slice(first,last);
  const isTeamPortal=!!historyTeamCurrency;
  document.getElementById('rows').innerHTML=filtered.length?pageRows.map(x=>{const u=historyUsers.get(String(x.userId))||{};const user=[u.firstName,u.lastName].filter(Boolean).join(' ')||u.email||x.userId,username=u.username?'@'+String(u.username).replace(/^@/,''):(u.email||x.userId||'—');return `<tr><td><span class="txid">${historyEsc(x.id)}</span>${x.isTestData?'<small class="synthetic-test-chip">TEST</small>':''}</td><td><span class="history-userline"><b>${historyEsc(user)}</b><small>${historyEsc(username)}</small></span></td>${isTeamPortal?'':`<td>${historyEsc(x.teamName||x.teamDisplayName||x.teamEmail||'—')}</td>`}<td>${x.type==='deposit'?'Yatırım':'Çekim'}</td><td><span class="amount ${x.type==='deposit'?'amount-deposit':'amount-withdrawal'}">${historyMoney(x.amount,x.currency||'USDT')}</span></td><td>${historyNetwork(x)}</td><td><span class="sub">${historyEsc(x.txHash||x.address||'—')}</span></td><td>${historyDate(x.createdAt)}</td><td>${historyDate(x.decisionAt)}</td><td>${historyStatus(x.status)}</td><td style="white-space:nowrap"><button class="mini" type="button" onclick="openHistoryDetails('${historyEsc(x.id)}')">İncele</button> <button class="copy-info" type="button" onclick="copyHistoryInfo('${historyEsc(x.id)}')">Kopyala</button> ${['rejected','auto-rejected'].includes(x.status)?`<button class="requeue-btn" onclick="reopenHistoryTransaction('${historyEsc(x.id)}')">İşlemi panoya tekrar al</button>`:''}</td></tr>`;}).join(''):`<tr><td colspan="${isTeamPortal?10:11}" class="empty">Bu filtreye uygun kayıt bulunamadı.</td></tr>`;
  window.SafePaysBankDirectory?.attachLogoFallback(document.getElementById('rows'));
  const total=filtered.reduce((sum,x)=>sum+Number(x.amount||0),0);
  document.getElementById('totalCount').textContent=filtered.length;
  const currencies=historyTeamCurrency?[historyTeamCurrency]:['USDT','TRY'];
  const byCurrency=currencies.map(currency=>{const amount=filtered.filter(x=>(x.currency||'USDT')===currency).reduce((sum,x)=>sum+Number(x.amount||0),0);return `${historyMoney(amount,currency)}`;}).join(' · ');
  document.getElementById('totalLine').textContent=`Filtrede ${filtered.length} işlem · ${byCurrency} toplam tutar`;
  const pager=document.getElementById('historyPager');
  if(pager){pager.innerHTML='<span>'+(filtered.length?`${first+1}–${last} / ${filtered.length} kayıt`:'0 kayıt')+'</span><div class="requests-pagination__controls"><button type="button" data-history-delta="-1" '+(historyPage<=1?'disabled':'')+'>Önceki</button><span class="requests-pagination__page">'+historyPage+' / '+pageCount+'</span><button type="button" data-history-delta="1" '+(historyPage>=pageCount?'disabled':'')+'>Sonraki</button></div>';pager.querySelectorAll('[data-history-delta]').forEach(button=>button.addEventListener('click',()=>{historyPage+=Number(button.dataset.historyDelta);renderHistory();}));}
  document.querySelectorAll('.type-tab').forEach(button=>button.classList.toggle('active',button.dataset.type===typeFilter));
  document.querySelectorAll('.filter-btn').forEach(button=>button.classList.toggle('active',button.dataset.status===statusFilter));
}
async function loadHistory() {
  if(historyLoadInFlight)return;historyLoadInFlight=true;
  try {
    const tasks=[adminFetch('/transactions'),adminFetch('/users')];if(!location.pathname.includes('/owner/'))tasks.push(adminFetch('/me').catch(()=>null));const [txData,userData,profile]=await Promise.all(tasks);
    const teamProfile=profile?.admin||window.SafeAdmin?.current?.();historyTeamCurrency=location.pathname.includes('/owner/')?'':teamProfile?.currency==='TRY'?'TRY':'USDT';
    const teamHeader=document.getElementById('historyTeamHeader');if(teamHeader)teamHeader.hidden=!!historyTeamCurrency;
    syncHistoryNetworkFilter();
    historyTransactions=(txData.transactions||[]).filter(x=>x.status!=='pending');
    if(historyTeamCurrency)historyTransactions=historyTransactions.filter(x=>(x.currency||'USDT')===historyTeamCurrency);
    historyUsers=new Map((userData.users||[]).map(x=>[String(x.id),x]));
    historyStats();renderHistory();
  } catch(e) { document.getElementById('rows').innerHTML=`<tr><td colspan="11" class="empty">Kayıtlar alınamadı: ${historyEsc(e.message)}</td></tr>`; }
  finally { historyLoadInFlight=false; }
}
document.querySelectorAll('.type-tab').forEach(button=>button.addEventListener('click',()=>{typeFilter=button.dataset.type;historyPage=1;renderHistory();}));
document.querySelectorAll('.filter-btn').forEach(button=>button.addEventListener('click',()=>{statusFilter=button.dataset.status;historyPage=1;renderHistory();}));
document.getElementById('search').addEventListener('input',()=>{historyPage=1;renderHistory();});
document.getElementById('network').addEventListener('change',()=>{historyPage=1;renderHistory();});
if(requestedUser)document.getElementById('search').value=requestedUser;
loadHistory();
setInterval(loadHistory,historyTestRunId?30000:15000);

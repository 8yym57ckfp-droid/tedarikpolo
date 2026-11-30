const $=id=>document.getElementById(id);
const fmt=(n,currency='USDT')=>Number(n||0).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:2})+' '+currency;
const date=v=>v?new Date(v).toLocaleString('tr-TR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
const esc=v=>String(v??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
let wallets=[],transactions=[],teamAccounts=[];
const ownerView=location.pathname.includes('/owner/');
const testRunId=new URLSearchParams(location.search).get('testRunId');
const bankDirectory=window.SafePaysBankDirectory;
if(testRunId){
  const form=document.querySelector('.add-grid');
  if(form){form.style.display='none';const card=form.closest('.admin-card'),heading=card?.querySelector('.section-head h3'),description=card?.querySelector('.section-head .admin-muted');if(heading)heading.textContent='Çalıştırma cüzdanları';if(description)description.textContent='Geçmiş yatırmalar bu pasif adreslere dağıtılır; adresler üyelere açık yatırma rotasyonuna girmez.';}
  const message=$('msg');
  if(message){message.textContent='Bu dokuz pasif örnek adres yalnızca seçili çalıştırmanın yatırma kayıtlarını sınıflandırır; üyelere gösterilmez ve gerçek yatırma adresi değildir.';message.style.color='#d5aa56';}
  const description=document.querySelector('.admin-head>div>.admin-muted:last-child');
  if(description)description.textContent='Batman ekip çalıştırmasındaki yatırımların TRC20 ve ERC20 örnek adreslere dağılımı.';
  const scope=$('walletScope');if(scope)scope.textContent='● Batman · Filtreli çalışma';
}

async function loadWalletData(){
  const tasks=[
    adminFetch('/wallet-addresses'),
    adminFetch('/transactions')
  ];
  if(ownerView)tasks.push(adminFetch('/team-accounts'));
  const [w,t,teams]=await Promise.allSettled(tasks);
  if(w.status==='rejected')throw w.reason;
  wallets=w.value.wallets||[];
  transactions=t.status==='fulfilled'?(t.value.transactions||[]):[];
  teamAccounts=ownerView&&teams?.status==='fulfilled'?(teams.value.accounts||[]):[];
  const teamSelect=$('teamAssign');
  if(teamSelect){const selected=teamSelect.value;teamSelect.innerHTML='<option value="">Sahipsiz / ortak rotasyon</option>'+teamAccounts.map(team=>`<option value="${esc(team.id)}">${esc(team.email)}${team.walletLimit?` · ${team.walletLimit} cüzdan sınırı`:''}</option>`).join('');teamSelect.value=teamAccounts.some(team=>team.id===selected)?selected:'';}
  renderWalletData();
  const msg=$('loadMsg');
  if(msg&&t.status==='rejected'){
    msg.textContent='Cüzdanlar yüklendi; işlem özeti alınamadı.';
    msg.style.color='#b7791f';
  }
}
function renderWalletData(){
  $('totalIn').classList.add('amount-deposit');$('totalOut').classList.add('amount-withdrawal');
  $('trcActive').textContent=wallets.filter(w=>w.network==='TRC20'&&w.active).length;
  $('ercActive').textContent=wallets.filter(w=>w.network==='ERC20'&&w.active).length;
  $('bankActive').textContent=wallets.filter(w=>w.network==='BANK'&&w.active).length;
  const total=(type,currency)=>transactions.filter(x=>x.type===type&&x.status==='approved'&&(x.currency||'USDT')===currency).reduce((sum,x)=>sum+Number(x.amount||0),0);
  $('totalIn').textContent=`${fmt(total('deposit','USDT'),'USDT')} · ${fmt(total('deposit','TRY'),'TRY')}`;
  $('totalOut').textContent=`${fmt(total('withdrawal','USDT'),'USDT')} · ${fmt(total('withdrawal','TRY'),'TRY')}`;
  $('walletRows').innerHTML=wallets.map(w=>{
    const tx=transactions.filter(x=>x.walletId===w.id),currency=teamAccounts.find(team=>team.id===w.teamId)?.currency==='TRY'?'TRY':'USDT',ins=tx.filter(x=>x.type==='deposit'&&x.status==='approved').reduce((s,x)=>s+Number(x.amount||0),0),outs=tx.filter(x=>x.type==='withdrawal'&&x.status==='approved').reduce((s,x)=>s+Number(x.amount||0),0),net=ins-outs;
    const teamCell=ownerView?(w.isSynthetic?esc(teamAccounts.find(team=>team.id===w.teamId)?.email||'Batman ekip hesabı'):`<select class="wallet-team-select" aria-label="${esc(w.label)} ekibini seç" onchange="assignWalletTeam('${esc(w.id)}',this.value)"><option value="">Ortak</option>${teamAccounts.map(team=>`<option value="${esc(team.id)}" ${team.id===w.teamId?'selected':''}>${esc(team.email)}</option>`).join('')}</select>`):'';
    const limit=walletLimitText(w);
    const actions=w.isSynthetic?'<span class="synthetic-test-chip">Yalnızca kayıt eşlemesi</span>':`<button class="mini toggle" onclick="toggleWallet('${esc(w.id)}',${!w.active})">${w.active?'Pasif Yap':'Aktif Yap'}</button><button class="mini edit" onclick="editWallet('${esc(w.id)}')">Düzenle</button><button class="mini del" onclick="removeWallet('${esc(w.id)}')">Sil</button>`;
    const bank=w.network==='BANK'?bankDirectory?.getBank(w.address):null;
    const networkCell=bank?bankDirectory.logoMarkup(bank,'../assets/bank-logos/'):w.network==='BANK'?'<span class="network bank">Banka IBAN</span>':`<span class="network ${w.network==='TRC20'?'trc':'erc'}">${esc(w.network)}</span>`;
    const displayAddress=w.network==='BANK'?(bankDirectory?.formatIban(w.address)||w.address):w.address;
    return `<tr><td><span class="label">${esc(w.label)}${w.isSynthetic?'<span class="synthetic-test-chip">ÇALIŞTIRMA</span>':''}</span><span class="sub">${esc(w.id)}</span><span class="wallet-limit-note">${esc(limit)}</span></td><td>${networkCell}</td><td><div class="address">${esc(displayAddress)}</div></td><td>${esc(w.accountHolder||'—')}</td>${ownerView?`<td>${teamCell}</td>`:''}<td><span class="badge ${w.active?'on':'off'}">● ${w.active?'Aktif':'Pasif'}</span></td><td><b>${Number(w.useCount||0)}</b></td><td class="money amount-deposit">${fmt(ins,currency)}</td><td class="money amount-withdrawal">${fmt(outs,currency)}</td><td class="money amount-cash ${net>=0?'netpos':'netneg'}">${fmt(net,currency)}</td><td>${date(w.lastUsedAt)}</td><td class="actions">${actions}</td></tr>`;
  }).join('')||`<tr><td colspan="${ownerView?12:11}" class="empty">Henüz yatırım hesabı eklenmedi.</td></tr>`;
  bankDirectory?.attachLogoFallback($('walletRows'));
}
function walletLimitText(wallet){
  const currency=teamAccounts.find(team=>team.id===wallet.teamId)?.currency==='TRY'?'TRY':'USDT';
  const min=wallet.minDepositAmount==null?'Yok':fmt(wallet.minDepositAmount,currency),max=wallet.maxDepositAmount==null?'Yok':fmt(wallet.maxDepositAmount,currency);
  const managed=wallet.minDepositOwnerSet||wallet.maxDepositOwnerSet;
  return `Alt ${min} · Üst ${max}${managed?' · Yönetici sabitledi':''}`;
}
async function addAddress(){
  const button=document.querySelector('.add-grid button');button.disabled=true;
  const network=$('newNetwork').value,address=$('newAddress').value.trim(),bank=network==='BANK'?bankDirectory?.getBank(address):null;
  try{const data=await adminFetch('/wallet-addresses',{method:'POST',body:JSON.stringify({action:'add',network,label:$('newLabel').value.trim()||(bank?.name||''),address,accountHolder:$('newAccountHolder')?.value.trim()||'',active:$('newActive').checked,teamId:$('teamAssign')?.value||null,minDepositAmount:$('newMinDeposit')?.value??'',maxDepositAmount:$('newMaxDeposit')?.value??''})});$('msg').textContent=(data.wallet.bankName||data.wallet.network)+' hesabı sunucuya kaydedildi.';$('msg').style.color='#138654';$('newLabel').value='';$('newAddress').value='';if($('newAccountHolder'))$('newAccountHolder').value='';if($('newMinDeposit'))$('newMinDeposit').value='';if($('newMaxDeposit'))$('newMaxDeposit').value='';if($('teamAssign'))$('teamAssign').value='';updateWalletForm();await refreshWalletDataAfterWrite();}
  catch(e){$('msg').textContent=e.message==='wallet_exists'?'Bu IBAN veya adres zaten kayıtlı.':e.message==='invalid_iban'?'Türkiye IBAN’ı geçersiz veya banka kodu tanınmıyor.':e.message==='invalid_address'?'Adres biçimi seçilen ağla uyuşmuyor.':e.message==='account_holder_required'?'Banka hesap sahibinin adını girin.':e.message==='team_wallet_limit_reached'?'Bu ekibin cüzdan sınırına ulaşıldı.':'Kayıt yapılamadı: '+e.message;$('msg').style.color='#d74754';}
  finally{button.disabled=false;}
}
async function refreshWalletDataAfterWrite(){try{await loadWalletData()}catch(e){const msg=$('loadMsg');if(msg){msg.textContent='İşlem kaydedildi; cüzdan listesi yenilenemedi: '+e.message;msg.style.color='#b7791f';}}}
async function updateWallet(id,payload){await adminFetch('/wallet-addresses',{method:'POST',body:JSON.stringify({action:'update',id,...payload})});await refreshWalletDataAfterWrite();}
async function assignWalletTeam(id,teamId){try{await updateWallet(id,{teamId:teamId||null});const msg=$('msg');if(msg){msg.textContent='Cüzdan ekibi güncellendi.';msg.style.color='#138654';}}catch(error){const message=error.message==='team_wallet_limit_reached'?'Bu ekibin cüzdan sınırına ulaşıldı.':'Cüzdan ekibi güncellenemedi: '+error.message;if(window.showAppModal)showAppModal('Cüzdan ekibi güncellenemedi',message,'error');else alert(message);await loadWalletData().catch(()=>{});}}
async function toggleWallet(id,active){try{await updateWallet(id,{active});const msg=$('msg');if(msg){msg.textContent=active?'Cüzdan aktif edildi.':'Cüzdan pasife alındı.';msg.style.color='#138654';}}catch(e){const message=e.message==='invalid_deposit_limits'?'Alt ve üst yatırım limitleri geçersiz görünüyor. Owner panelindeki Düzenle bölümünden iki sınırı güncelleyin.':'Adres durumu güncellenemedi: '+e.message;if(window.showAppModal)showAppModal('Adres durumu güncellenemedi',message,'error');else alert(message);}}
async function editWallet(id){
  const w=wallets.find(x=>x.id===id);if(!w)return;
  const currency=teamAccounts.find(team=>team.id===w.teamId)?.currency==='TRY'?'TRY':'USDT';
  const label=await SafeDialog.prompt('Hesap adı:',w.label);if(label===null)return;
  const address=await SafeDialog.prompt(w.network==='BANK'?'Banka IBAN’ı:':'Cüzdan adresi:',w.address);if(address===null)return;
  const payload={label:label.trim(),address:address.trim()};
  if(w.network==='BANK'){const accountHolder=await SafeDialog.prompt('Banka hesap sahibinin adı:',w.accountHolder||'');if(accountHolder===null)return;payload.accountHolder=accountHolder.trim();}
  const locked=[];
  for(const [key,ownerKey,title] of [['minDepositAmount','minDepositOwnerSet','Alt yatırım limiti'],['maxDepositAmount','maxDepositOwnerSet','Üst yatırım limiti']]){
    if(ownerView||!w[ownerKey]){
      const value=await SafeDialog.prompt(`${title} (${currency}; boş bırakılırsa limitsiz):`,w[key]??'');if(value===null)return;payload[key]=value.trim();
    }else locked.push(title.toLocaleLowerCase('tr-TR'));
  }
  try{
    await updateWallet(id,payload);
    if(locked.length)alert(`Yönetici ${locked.join(' ve ')} alanını sabitledi. Değiştirmek için lütfen yöneticinizle iletişime geçin.`);
  }catch(e){
    const message=e.message==='wallet_deposit_limits_owner_managed'?'Yönetici alt/üst yatırım limitlerini sabitledi. Değiştirmek için lütfen yöneticinizle iletişime geçin.':e.message==='invalid_deposit_limits'?'Alt ve üst yatırım limitlerini kontrol edin. Boş değer limitsizdir; alt limit üst limiti aşamaz.':`Adres güncellenemedi: ${e.message}`;
    if(window.showAppModal)showAppModal('Cüzdan güncellenemedi',message,'error');else alert(message);
  }
}
function updateWalletForm(){
  const isBank=$('newNetwork')?.value==='BANK',address=$('newAddress')?.value||'',bank=isBank?bankDirectory?.getBank(address):null,preview=$('newBankPreview'),addressInput=$('newAddress'),holder=$('newAccountHolder'),label=$('newLabel');
  const currency=teamAccounts.find(team=>team.id===$('teamAssign')?.value)?.currency==='TRY'?'TRY':'USDT';
  if($('newMinDeposit'))$('newMinDeposit').placeholder=`Alt yatırım limiti (${currency})`;
  if($('newMaxDeposit'))$('newMaxDeposit').placeholder=`Üst yatırım limiti (${currency})`;
  if(addressInput)addressInput.placeholder=isBank?'Türkiye IBAN’ı · TR00 0001 …':'Cüzdan adresi';
  if(holder){holder.hidden=!isBank;holder.required=isBank;holder.placeholder='Banka hesap sahibi adı';}
  if(preview){preview.hidden=!isBank||!bank;preview.innerHTML=bank?bankDirectory.logoMarkup(bank,'../assets/bank-logos/'):'';bankDirectory?.attachLogoFallback(preview);}
  if(label&&isBank&&bank&&(!label.value||label.dataset.autoBankLabel==='true')){label.value=bank.name;label.dataset.autoBankLabel='true';}
  if(label&&(!isBank||!bank)&&label.dataset.autoBankLabel==='true'){label.value='';delete label.dataset.autoBankLabel;}
}
async function removeWallet(id){const w=wallets.find(x=>x.id===id);if(!w||!await SafeDialog.confirm(`${w.label} kaldırılsın mı? Geçmiş işlemlerde kullanılan adres pasif yapılır.`))return;try{await adminFetch('/wallet-addresses',{method:'POST',body:JSON.stringify({action:'delete',id})});await refreshWalletDataAfterWrite();}catch(e){alert('Adres kaldırılamadı: '+e.message);}}
window.addAddress=addAddress;window.toggleWallet=toggleWallet;window.editWallet=editWallet;window.removeWallet=removeWallet;window.assignWalletTeam=assignWalletTeam;
document.getElementById('newNetwork')?.addEventListener('change',updateWalletForm);
document.getElementById('newAddress')?.addEventListener('input',updateWalletForm);
document.getElementById('teamAssign')?.addEventListener('change',updateWalletForm);
document.getElementById('newLabel')?.addEventListener('input',event=>{if(event.target.value)delete event.target.dataset.autoBankLabel;});
updateWalletForm();
loadWalletData().catch(e=>{const msg=$('msg');if(msg){msg.textContent='Sunucu verileri yüklenemedi: '+e.message;msg.style.color='#d74754';}});
setInterval(()=>loadWalletData().catch(()=>{}),15000);

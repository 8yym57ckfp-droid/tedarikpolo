const $=id=>document.getElementById(id);
const fmt=(n,currency='USDT')=>Number(n||0).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:2})+' '+currency;
const date=v=>v?new Date(v).toLocaleString('tr-TR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
const esc=v=>String(v??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const formatAccountHolder=value=>String(value??'').trim().toLocaleLowerCase('tr-TR').replace(/(^|[\s-])([a-zçğıöşü])/giu,(_,space,letter)=>space+letter.toLocaleUpperCase('tr-TR'));
let wallets=[],transactions=[],teamAccounts=[],teamSettings={},walletSearchTerm='';
const ownerView=location.pathname.includes('/owner/');
const testRunId=new URLSearchParams(location.search).get('testRunId');
const bankDirectory=window.SafePaysBankDirectory;
if(!ownerView&&window.SafeAdmin?.current?.()?.currency==='TRY')document.querySelectorAll('.admin-grid>.card:nth-child(-n+2)').forEach(card=>card.hidden=true);
const walletCurrency=wallet=>wallet?.network==='BANK'?'TRY':(ownerView?teamAccounts.find(team=>String(team.id)===String(wallet?.teamId))?.currency:teamSettings.currency)==='TRY'?'TRY':'USDT';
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
  if(ownerView)tasks.push(adminFetch('/team-accounts'));else tasks.push(adminFetch('/me'));
  const [w,t,teams]=await Promise.allSettled(tasks);
  if(w.status==='rejected')throw w.reason;
  if(!ownerView&&teams?.status==='rejected')throw teams.reason;
  wallets=w.value.wallets||[];
  wallets=wallets.map(wallet=>({...wallet,id:String(wallet.id)}));
  transactions=t.status==='fulfilled'?(t.value.transactions||[]):[];
  transactions=transactions.map(item=>({...item,walletId:item.walletId==null?null:String(item.walletId),payoutWalletId:item.payoutWalletId==null?(item.payout_wallet_id==null?null:String(item.payout_wallet_id)):String(item.payoutWalletId)}));
  teamAccounts=ownerView&&teams?.status==='fulfilled'?(teams.value.accounts||[]):[];
  teamSettings=!ownerView&&teams?.status==='fulfilled'?(teams.value.admin||{}):{};
  if(!ownerView&&teamSettings.currency==='TRY'){wallets=wallets.filter(wallet=>wallet.network==='BANK');transactions=transactions.filter(item=>(item.currency||'USDT')==='TRY');}
  const teamSelect=$('teamAssign');
  if(teamSelect){const selected=teamSelect.value;teamSelect.innerHTML='<option value="">Sahipsiz / ortak rotasyon</option>'+teamAccounts.map(team=>`<option value="${esc(team.id)}">${esc(team.email)} · ${team.currency==='TRY'?'TRY':'USDT'}${team.walletLimit?` · ${team.walletLimit} cüzdan sınırı`:''}</option>`).join('');teamSelect.value=teamAccounts.some(team=>String(team.id)===String(selected))?selected:'';}
  updateWalletForm();
  const addForm=$('walletAddForm');if(addForm)addForm.style.visibility='visible';
  renderWalletData();
  const msg=$('loadMsg');
  if(msg&&t.status==='rejected'){
    msg.textContent='Cüzdanlar yüklendi; işlem özeti alınamadı.';
    msg.style.color='#b7791f';
  }
}
function renderWalletData(){
  const teamTry=!ownerView&&teamSettings.currency==='TRY';
  $('totalIn').classList.add('amount-deposit');$('totalOut').classList.add('amount-withdrawal');
  $('trcActive').textContent=wallets.filter(w=>w.network==='TRC20'&&w.active).length;
  $('ercActive').textContent=wallets.filter(w=>w.network==='ERC20'&&w.active).length;
  $('bankActive').textContent=wallets.filter(w=>w.network==='BANK'&&w.active).length;
  const total=(type,currency)=>transactions.filter(x=>x.type===type&&x.status==='approved'&&(x.currency||'USDT')===currency).reduce((sum,x)=>sum+Number(x.amount||0),0);
  if(teamTry){$('totalIn').textContent=fmt(total('deposit','TRY'),'TRY');$('totalOut').textContent=fmt(total('withdrawal','TRY'),'TRY');}
  else{window.SafePaysCurrencyPair?.set($('totalIn'),{TRY:total('deposit','TRY'),USDT:total('deposit','USDT')});window.SafePaysCurrencyPair?.set($('totalOut'),{TRY:total('withdrawal','TRY'),USDT:total('withdrawal','USDT')});}
  if(teamTry){document.querySelectorAll('.admin-grid>.card:nth-child(-n+2)').forEach(card=>card.hidden=true);const intro=document.querySelector('.admin-head>div>.admin-muted:last-child');if(intro)intro.textContent='TRY yatırım hesaplarını ve IBAN kullanımını yönetin.';const select=$('newNetwork');if(select){select.querySelectorAll('option[value="TRC20"],option[value="ERC20"]').forEach(option=>option.remove());select.value='BANK';}}
  const visibleWallets=wallets.filter(walletMatchesSearch);
  const searchCount=$('walletSearchCount');if(searchCount)searchCount.textContent=walletSearchTerm?`${visibleWallets.length} / ${wallets.length} cüzdan gösteriliyor`:`${wallets.length} cüzdan`;
  $('walletRows').innerHTML=visibleWallets.map(w=>{
    const tx=transactions.filter(x=>x.walletId===w.id||(x.type==='withdrawal'&&x.payoutWalletId===w.id)),currency=walletCurrency(w),ins=tx.filter(x=>x.type==='deposit'&&x.status==='approved').reduce((s,x)=>s+Number(x.amount||0),0),outs=tx.filter(x=>x.type==='withdrawal'&&x.status==='approved').reduce((s,x)=>s+Number(x.amount||0),0),net=ins-outs;
    const walletTeams=teamAccounts.filter(team=>w.network!=='BANK'||team.currency==='TRY'||String(team.id)===String(w.teamId));
    const currentTeam=teamAccounts.find(team=>String(team.id)===String(w.teamId)),currentTeamEmail=w.teamId?(currentTeam?.displayName||currentTeam?.email||'Ekip hesabı'):'Ortak rotasyon';
    const teamCell=ownerView?(w.isSynthetic?esc(currentTeam?.displayName||currentTeam?.email||'Batman ekip hesabı'):`<div class="wallet-team-assignment"><span class="wallet-team-email" title="${esc(currentTeamEmail)}">${esc(currentTeamEmail)}</span><button class="wallet-team-edit" type="button" aria-label="${esc(currentTeamEmail)} ekibini değiştir" title="Ekip atamasını değiştir" onclick="openWalletTeamPicker(this)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/></svg></button><select class="wallet-team-select" aria-label="${esc(w.label)} ekibini seç" hidden onchange="assignWalletTeam('${esc(w.id)}',this.value)"><option value="" ${w.teamId?'':'selected'}>Ortak rotasyon</option>${walletTeams.map(team=>`<option value="${esc(team.id)}" ${String(team.id)===String(w.teamId)?'selected':''}>${esc(team.displayName||team.email)} · ${team.currency==='TRY'?'TRY':'USDT'}</option>`).join('')}</select></div>`):'';
    const limit=walletLimitText(w);
    let activationAction = '';
    if (w.approvalPending) {
      if (ownerView) activationAction = `<button class="mini toggle make-active" type="button" onclick="approveWallet('${esc(w.id)}',${Number(w.revision || 0)},this)">Onayla</button>`;
    } else {
      activationAction = `<button class="mini toggle ${w.active?'make-inactive':'make-active'}" type="button" title="${w.active?'Yeni yatırımlara kapat':'Yeni yatırımlara aç'}" onclick="toggleWallet('${esc(w.id)}',${!w.active})">${w.active?'Pasif yap':'Aktif et'}</button>`;
    }
    const status = w.approvalPending ? 'Onay bekliyor' : w.active ? 'Aktif' : 'Pasif';
    const badge = w.approvalPending ? 'pending' : w.active ? 'on' : 'off';
    const actions=w.isSynthetic?'<span class="synthetic-test-chip">Yalnızca kayıt eşlemesi</span>':`${activationAction}<button class="mini edit" type="button" title="Adres ve hesap bilgilerini düzenle" onclick="editWallet('${esc(w.id)}')">Düzenle</button><button class="mini del" type="button" title="Hesabı kaldır" onclick="removeWallet('${esc(w.id)}')">Kaldır</button>`;
    const bank=w.network==='BANK'?bankDirectory?.getBank(w.address):null;
    const networkCell=bank?bankDirectory.logoMarkup(bank,'../assets/bank-logos/'):w.network==='BANK'?'<span class="bank-brand bank-brand-unknown" role="img" title="Banka IBAN" aria-label="Banka IBAN"><span class="bank-brand-name">Banka IBAN</span></span>':`<span class="network-inline ${w.network==='TRC20'?'trc':'erc'}">${w.network==='TRC20'?'TRC-20':'ERC-20'}</span>`;
    const displayAddress=w.network==='BANK'?(bankDirectory?.formatIban(w.address)||w.address):w.address;
    return `<tr><td><span class="label">${esc(w.label)}${w.isSynthetic?'<span class="synthetic-test-chip">ÇALIŞTIRMA</span>':''}</span><span class="sub">${esc(w.id)}</span><span class="wallet-limit-note">${esc(limit)}</span></td><td>${networkCell}</td><td><div class="address">${esc(displayAddress)}</div></td><td><span class="wallet-account-holder">${esc(w.accountHolder?formatAccountHolder(w.accountHolder):'Hesap sahibi belirtilmedi')}</span></td>${ownerView?`<td>${teamCell}</td>`:''}<td><span class="badge ${badge}">● ${status}</span></td><td class="wallet-number"><b>${Number(w.useCount||0)}</b></td><td class="money amount-deposit">${fmt(ins,currency)}</td><td class="money amount-withdrawal">${fmt(outs,currency)}</td><td class="money amount-cash ${net>=0?'netpos':'netneg'}">${fmt(net,currency)}</td><td class="wallet-last-used">${date(w.lastUsedAt)}</td><td class="actions wallet-actions-cell"><div class="wallet-actions">${actions}</div></td></tr>`;
  }).join('')||`<tr><td colspan="${ownerView?12:11}" class="empty">${walletSearchTerm?'Aramanızla eşleşen cüzdan bulunamadı.':'Henüz yatırım hesabı eklenmedi.'}</td></tr>`;
  bankDirectory?.attachLogoFallback($('walletRows'));
}
function walletMatchesSearch(wallet){
  if(!walletSearchTerm)return true;
  const team=teamAccounts.find(account=>String(account.id)===String(wallet.teamId)),bank=wallet.network==='BANK'?bankDirectory?.getBank(wallet.address):null;
  const haystack=[wallet.label,wallet.id,wallet.address,wallet.accountHolder,wallet.network,wallet.bankName,bank?.name,team?.displayName,team?.email].filter(Boolean).join(' ').toLocaleLowerCase('tr-TR');
  return haystack.includes(walletSearchTerm);
}
function ensureWalletSearch(){
  if(!ownerView||$('walletSearch'))return;
  const wrap=document.querySelector('.wallet-table-wrap');if(!wrap?.parentElement)return;
  const row=document.createElement('div');row.className='wallet-search-row';row.innerHTML='<label for="walletSearch">Cüzdan ara</label><div class="wallet-search-control"><input id="walletSearch" type="search" placeholder="Etiket, adres, IBAN, banka veya ekip ara" autocomplete="off"><button id="walletSearchClear" type="button" aria-label="Cüzdan aramasını temizle">Temizle</button></div><span id="walletSearchCount" class="wallet-search-count" aria-live="polite"></span>';
  wrap.parentElement.insertBefore(row,wrap);
  const input=$('walletSearch'),clear=$('walletSearchClear');input.addEventListener('input',event=>{walletSearchTerm=String(event.target.value||'').trim().toLocaleLowerCase('tr-TR');renderWalletData();});clear.addEventListener('click',()=>{input.value='';walletSearchTerm='';input.focus();renderWalletData();});
}
function walletLimitText(wallet){
  const currency=walletCurrency(wallet);
  const min=wallet.minDepositAmount==null?'Yok':fmt(wallet.minDepositAmount,currency),max=wallet.maxDepositAmount==null?'Yok':fmt(wallet.maxDepositAmount,currency);
  const managed=wallet.minDepositOwnerSet||wallet.maxDepositOwnerSet;
  return `Alt ${min} · Üst ${max}${managed?' · Yönetici sabitledi':''}`;
}
async function addAddress(){
  const button=document.querySelector('.add-grid button');button.disabled=true;
  const network=$('newNetwork').value,address=$('newAddress').value.trim(),bank=network==='BANK'?bankDirectory?.getBank(address):null;
  const teamId=$('teamAssign')?.value||null,assignedTeam=teamAccounts.find(team=>String(team.id)===String(teamId));
  const targetCurrency=ownerView?(teamId?assignedTeam?.currency:'TRY'):teamSettings.currency;
  if(network==='BANK'&&targetCurrency!=='TRY'){$('msg').textContent='Bu hesap USDT kullanıyor. IBAN eklemek için TRY para birimli ekip gerekir.';$('msg').style.color='#d74754';button.disabled=false;return;}
  try{const data=await adminFetch('/wallet-addresses',{method:'POST',body:JSON.stringify({action:'add',network,label:$('newLabel').value.trim()||(bank?.name||''),address,accountHolder:formatAccountHolder($('newAccountHolder')?.value||''),active:$('newActive').checked,teamId,minDepositAmount:$('newMinDeposit')?.value??'',maxDepositAmount:$('newMaxDeposit')?.value??''})});$('msg').textContent=data.wallet.approvalPending?'Hesap yönetici onayına gönderildi.':(data.wallet.bankName||data.wallet.network)+' hesabı kaydedildi.';$('msg').style.color='#138654';$('newLabel').value='';$('newAddress').value='';if($('newAccountHolder'))$('newAccountHolder').value='';if($('newMinDeposit'))$('newMinDeposit').value='';if($('newMaxDeposit'))$('newMaxDeposit').value='';if($('teamAssign'))$('teamAssign').value='';updateWalletForm();await refreshWalletDataAfterWrite();}
  catch(e){$('msg').textContent=e.message==='wallet_exists'?'Bu IBAN veya adres zaten kayıtlı.':e.message==='invalid_iban'?'Türkiye IBAN’ı geçersiz veya banka kodu tanınmıyor.':e.message==='invalid_address'?'Adres biçimi seçilen ağla uyuşmuyor.':e.message==='account_holder_required'?'Banka hesap sahibinin adını girin.':e.message==='team_wallet_limit_reached'?'Bu ekibin cüzdan sınırına ulaşıldı.':e.message==='wallet_currency_mismatch'?'Banka IBAN’ı yalnızca TRY para birimli ekibe bağlanabilir.':e.message==='team_wallet_limits_disabled'?'Owner bu ekibin limit değiştirme iznini kapattı.':'Kayıt yapılamadı: '+e.message;$('msg').style.color='#d74754';}
  finally{button.disabled=false;}
}
async function refreshWalletDataAfterWrite(){try{await loadWalletData()}catch(e){const msg=$('loadMsg');if(msg){msg.textContent='İşlem kaydedildi; cüzdan listesi yenilenemedi: '+e.message;msg.style.color='#b7791f';}}}
async function updateWallet(id,payload){const result=await adminFetch('/wallet-addresses',{method:'POST',body:JSON.stringify({action:'update',id,...payload})});await refreshWalletDataAfterWrite();return result.wallet;}
async function approveWallet(id, revision, button) {
  const message = $('walletActionMessage');
  button.disabled = true;
  try {
    await adminFetch('/wallet-addresses', {method:'POST', body:JSON.stringify({action:'approve',id,revision})});
    message.textContent = 'Hesap onaylandı. Ekip artık hesabı aktif edebilir.';
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
    await refreshWalletDataAfterWrite();
  }
}
function openWalletTeamPicker(button){const select=button?.closest('.wallet-team-assignment')?.querySelector('select');if(!select)return;button.hidden=true;select.hidden=false;select.focus();try{if(typeof select.showPicker==='function')select.showPicker();else select.click();}catch(_){select.focus();}}
async function assignWalletTeam(id,teamId){try{await updateWallet(id,{teamId:teamId||null});const msg=$('msg');if(msg){msg.textContent='Cüzdan ekibi güncellendi.';msg.style.color='#138654';}}catch(error){const message=error.message==='team_wallet_limit_reached'?'Bu ekibin cüzdan sınırına ulaşıldı.':error.message==='wallet_currency_mismatch'?'Banka IBAN’ı TRY para birimli bir ekibe bağlayın.':'Cüzdan ekibi güncellenemedi: '+error.message;if(window.showAppModal)showAppModal('Cüzdan ekibi güncellenemedi',message,'error');else alert(message);await loadWalletData().catch(()=>{});}}
async function toggleWallet(id,active){try{await updateWallet(id,{active});const msg=$('walletActionMessage');if(msg){msg.textContent=active?'Cüzdan aktif edildi.':'Cüzdan pasife alındı.';msg.style.color='#138654';}}catch(e){const message=e.message==='invalid_deposit_limits'?'Alt ve üst yatırım limitleri geçersiz görünüyor. Owner panelindeki Düzenle bölümünden iki sınırı güncelleyin.':'Adres durumu güncellenemedi: '+e.message;if(window.showAppModal)showAppModal('Adres durumu güncellenemedi',message,'error');else alert(message);}}
function ensureWalletEditor(){
  let backdrop=$('walletEditorBackdrop');if(backdrop)return backdrop;
  const style=document.createElement('style');style.id='walletEditorStyles';style.textContent=`
    .wallet-editor-backdrop{position:fixed;inset:0;z-index:10020;display:grid;place-items:center;padding:18px;background:rgba(2,9,18,.78);backdrop-filter:blur(8px)}
    .wallet-editor-backdrop[hidden]{display:none}.wallet-editor{width:min(760px,100%);max-height:min(92vh,850px);overflow:auto;padding:24px;border:1px solid #274565;border-radius:20px;background:linear-gradient(155deg,#0d2136,#081525);color:#eaf2fa;box-shadow:0 25px 90px rgba(0,0,0,.55)}
    .wallet-editor-head{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;margin-bottom:20px}.wallet-editor h2{margin:0;font-size:22px}.wallet-editor p{margin:7px 0 0;color:#9bb1c8;font-size:12px;line-height:1.5}.wallet-editor-close{width:36px;height:36px;border:1px solid #34516f;border-radius:50%;background:#112a43;color:#dbeafa;font-size:22px;cursor:pointer}
    .wallet-editor-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.wallet-editor-field{display:grid;gap:7px;min-width:0}.wallet-editor-field.wide{grid-column:1/-1}.wallet-editor-field>span{font-size:12px;font-weight:800;color:#cbd8e6}.wallet-editor-field input,.wallet-editor-field select{width:100%;min-width:0;box-sizing:border-box;height:44px;padding:0 12px;border:1px solid #2b4967;border-radius:10px;background:#08192b;color:#eff6fd;font:inherit}.wallet-editor-field input:disabled{opacity:.62}.wallet-editor-network{display:inline-flex;align-items:center;min-height:42px;padding:0 12px;border:1px solid #2b4967;border-radius:10px;background:#091a2d;color:#a9ccf0;font-weight:850}.wallet-editor-address{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:10px}.wallet-editor-bank{min-width:120px;display:flex;justify-content:center}.wallet-editor-help{color:#90a8c0;font-size:11px;line-height:1.45}.wallet-editor-limits{display:grid;grid-template-columns:1fr 1fr;gap:12px}.wallet-editor-switch{display:flex;align-items:center;gap:10px;min-height:44px;padding:10px 12px;border:1px solid #294867;border-radius:10px;background:#091a2b;color:#dceafa;font-size:12px;font-weight:800}.wallet-editor-switch input{width:18px;height:18px;accent-color:#2f94ff}.wallet-editor-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}.wallet-editor-actions button{min-height:42px;padding:0 17px;border:1px solid #34516f;border-radius:10px;background:#112a43;color:#dceafa;font-weight:850;cursor:pointer}.wallet-editor-actions button.primary{border-color:#287bd0;background:linear-gradient(110deg,#168cff,#2862bd);color:#fff}.wallet-editor-actions button:disabled{opacity:.6;cursor:wait}.owner-portal .wallet-editor{border-color:#58347d;background:linear-gradient(155deg,#1a0e2b,#10071c)}.owner-portal .wallet-editor-field input,.owner-portal .wallet-editor-field select,.owner-portal .wallet-editor-network,.owner-portal .wallet-editor-switch{border-color:#55376f;background:#100b18}.owner-portal .wallet-editor-actions button{border-color:#68478a;background:#241630;color:#f3e9fb}.owner-portal .wallet-editor-actions button.primary{border-color:#943df0;background:linear-gradient(110deg,#7028d8,#a03ff4)}
    @media(max-width:600px){.wallet-editor{padding:18px}.wallet-editor-grid,.wallet-editor-limits{grid-template-columns:1fr}.wallet-editor-field.wide{grid-column:auto}.wallet-editor-address{grid-template-columns:1fr}.wallet-editor-bank{justify-content:flex-start}.wallet-editor-actions{display:grid;grid-template-columns:1fr 1fr}}
  `;document.head.appendChild(style);
  backdrop=document.createElement('div');backdrop.id='walletEditorBackdrop';backdrop.className='wallet-editor-backdrop';backdrop.hidden=true;
  backdrop.innerHTML=`<form class="wallet-editor" id="walletEditorForm" role="dialog" aria-modal="true" aria-labelledby="walletEditorTitle">
    <div class="wallet-editor-head"><div><h2 id="walletEditorTitle">Cüzdan hesabını düzenle</h2><p>Adres, hesap adı, limitler ve durum tek ekranda güncellenir.</p></div><button class="wallet-editor-close" type="button" data-close-wallet-editor aria-label="Pencereyi kapat">×</button></div>
    <div class="wallet-editor-grid">
      <label class="wallet-editor-field"><span>Hesap adı</span><input name="label" maxlength="80" required></label>
      <label class="wallet-editor-field"><span>Ağ / banka</span><span class="wallet-editor-network" id="walletEditorNetwork"></span></label>
      <label class="wallet-editor-field wide"><span id="walletEditorAddressLabel">Adres / IBAN</span><span class="wallet-editor-address"><input name="address" type="text" required autocomplete="off" spellcheck="false"><span class="wallet-editor-bank" id="walletEditorBank"></span></span></label>
      <label class="wallet-editor-field wide" id="walletEditorHolderField"><span>Hesap sahibi</span><input name="accountHolder" maxlength="120"></label>
      <div class="wallet-editor-field wide"><span>Yatırım limitleri</span><div class="wallet-editor-limits"><label class="wallet-editor-field"><span>Alt limit (<b data-editor-currency></b>)</span><input name="minDepositAmount" type="text" data-money-input data-money-digits="8" min="0" placeholder="Limitsiz"></label><label class="wallet-editor-field"><span>Üst limit (<b data-editor-currency></b>)</span><input name="maxDepositAmount" type="text" data-money-input data-money-digits="8" min="0.00000001" placeholder="Limitsiz"></label></div><small class="wallet-editor-help" id="walletEditorLimitHelp">Boş bırakırsanız o sınır uygulanmaz.</small></div>
      <label class="wallet-editor-field wide" id="walletEditorTeamField"><span>İlgili ekip</span><select name="teamId"></select></label>
      <label class="wallet-editor-switch wide"><input name="active" type="checkbox"><span>Bu hesabı yatırım alımında aktif kullan</span></label>
    </div>
    <div class="wallet-editor-actions"><button type="button" data-close-wallet-editor>Vazgeç</button><button class="primary" type="submit" id="walletEditorSave">Değişiklikleri kaydet</button></div>
  </form>`;
  document.body.appendChild(backdrop);
  backdrop.addEventListener('click',event=>{if(event.target===backdrop||event.target.closest('[data-close-wallet-editor]'))closeWalletEditor();});
  backdrop.querySelector('input[name="address"]').addEventListener('input',updateEditorBankPreview);
  backdrop.querySelector('form').addEventListener('submit',saveWalletEditor);
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!backdrop.hidden)closeWalletEditor();});
  return backdrop;
}
function closeWalletEditor(){const backdrop=$('walletEditorBackdrop');if(backdrop)backdrop.hidden=true;}
function updateEditorBankPreview(){const backdrop=$('walletEditorBackdrop'),input=backdrop?.querySelector('[name="address"]'),preview=$('walletEditorBank'),network=backdrop?.dataset.network,bank=network==='BANK'?bankDirectory?.getBank(input?.value||''):null;if(!preview)return;preview.innerHTML=bank?bankDirectory.logoMarkup(bank,'../assets/bank-logos/'):'<span class="wallet-editor-help">Banka logosu</span>';bankDirectory?.attachLogoFallback(preview);}
async function editWallet(id){
  const w=wallets.find(x=>x.id===id);if(!w)return;
  const backdrop=ensureWalletEditor(),form=$('walletEditorForm'),currency=walletCurrency(w);
  form.elements.minDepositAmount.dataset.moneyDigits=currency==='TRY'?'2':'8';form.elements.maxDepositAmount.dataset.moneyDigits=currency==='TRY'?'2':'8';
  backdrop.dataset.walletId=id;backdrop.dataset.network=w.network;form.elements.label.value=w.label||'';form.elements.address.value=w.network==='BANK'?(bankDirectory?.formatIban(w.address)||w.address):w.address||'';form.elements.accountHolder.value=w.accountHolder||'';form.elements.active.checked=!w.approvalPending&&w.active!==false;form.elements.active.disabled=!!w.approvalPending;
  form.elements.active.nextElementSibling.textContent=w.approvalPending?'Hesabı aktif etmek için yönetici onayı bekleniyor.':'Bu hesabı yatırım alımında aktif kullan';
  $('walletEditorNetwork').textContent=w.network==='BANK'?(bankDirectory?.getBank(w.address)?.name||'Banka IBAN'):w.network;
  $('walletEditorAddressLabel').textContent=w.network==='BANK'?'Banka IBAN’ı':'Cüzdan adresi';$('walletEditorHolderField').hidden=w.network!=='BANK';form.elements.accountHolder.required=w.network==='BANK';
  backdrop.querySelectorAll('[data-editor-currency]').forEach(node=>node.textContent=currency);
  form.elements.minDepositAmount.value=w.minDepositAmount??'';form.elements.maxDepositAmount.value=w.maxDepositAmount??'';
  const canEditTeamLimits=ownerView||teamSettings.allowTeamWalletLimitChanges!==false;
  const canEditMin=ownerView||(canEditTeamLimits&&!w.minDepositOwnerSet),canEditMax=ownerView||(canEditTeamLimits&&!w.maxDepositOwnerSet);
  form.elements.minDepositAmount.disabled=!canEditMin;form.elements.maxDepositAmount.disabled=!canEditMax;
  $('walletEditorLimitHelp').textContent=!canEditTeamLimits?'Owner bu ekip için limit değiştirme iznini kapattı.':(!canEditMin||!canEditMax)?'Owner tarafından sabitlenen limit alanları değiştirilemez. Boş bırakılan diğer sınır limitsizdir.':'Boş bırakırsanız o sınır uygulanmaz; alt sınır üst sınırı geçemez.';
  const teamField=$('walletEditorTeamField');teamField.hidden=!ownerView;
  if(ownerView){form.elements.teamId.innerHTML='<option value="">Ortak rotasyon</option>'+teamAccounts.map(account=>`<option value="${esc(account.id)}" ${String(account.id)===String(w.teamId)?'selected':''}>${esc(account.email)} · ${account.currency==='TRY'?'TRY':'USDT'}</option>`).join('');if(w.network==='BANK'){for(const option of form.elements.teamId.options){const account=teamAccounts.find(item=>String(item.id)===String(option.value));if(account&&account.currency!=='TRY'&&String(account.id)!==String(w.teamId))option.disabled=true;}}}
  form.elements.address.dataset.ibanMode=w.network==='BANK'?'true':'false';if(w.network==='BANK')bankDirectory?.bindIbanInput(form.elements.address);updateEditorBankPreview();backdrop.hidden=false;form.querySelector('[name="label"]').focus();
}
async function saveWalletEditor(event){
  event.preventDefault();const backdrop=$('walletEditorBackdrop'),form=$('walletEditorForm'),id=backdrop?.dataset.walletId;if(!id)return;
  const payload={label:form.elements.label.value.trim(),address:form.elements.address.value.trim(),accountHolder:formatAccountHolder(form.elements.accountHolder.value),active:form.elements.active.checked};
  if(!form.elements.minDepositAmount.disabled)payload.minDepositAmount=form.elements.minDepositAmount.value.trim();
  if(!form.elements.maxDepositAmount.disabled)payload.maxDepositAmount=form.elements.maxDepositAmount.value.trim();
  if(ownerView)payload.teamId=form.elements.teamId.value||null;
  const button=$('walletEditorSave');button.disabled=true;
  try{const wallet=await updateWallet(id,payload);closeWalletEditor();const msg=$('walletActionMessage');if(msg){msg.textContent=wallet.approvalPending?'Hesap güncellendi ve yönetici onayı bekliyor.':'Cüzdan bilgileri güncellendi.';msg.style.color='#138654';}}
  catch(error){const message=error.message==='wallet_deposit_limits_owner_managed'?'Owner bu alt veya üst yatırım limitini sabitledi.':error.message==='team_wallet_limits_disabled'?'Owner ekibin limit değiştirme iznini kapattı.':error.message==='invalid_deposit_limits'?'Alt ve üst limitleri kontrol edin; alt limit üst limitten büyük olamaz.':`Cüzdan güncellenemedi: ${error.message}`;if(window.showAppModal)showAppModal('Cüzdan güncellenemedi',message,'error');else alert(message);}
  finally{button.disabled=false;}
}
function updateWalletForm(){
  if(!ownerView&&!teamSettings.currency)return;
  const isBank=$('newNetwork')?.value==='BANK',address=$('newAddress')?.value||'',bank=isBank?bankDirectory?.getBank(address):null,preview=$('newBankPreview'),addressInput=$('newAddress'),holder=$('newAccountHolder'),label=$('newLabel');
  const networkSelect=$('newNetwork');if(networkSelect){networkSelect.hidden=!ownerView&&!teamSettings.currency;if(!ownerView&&teamSettings.currency==='TRY'){networkSelect.querySelectorAll('option[value="TRC20"],option[value="ERC20"]').forEach(option=>option.remove());networkSelect.value='BANK';}}
  if(addressInput){addressInput.dataset.ibanMode=isBank?'true':'false';if(isBank)bankDirectory?.bindIbanInput(addressInput);}
  const currency=$('newNetwork')?.value==='BANK'?'TRY':(teamAccounts.find(team=>String(team.id)===String($('teamAssign')?.value))?.currency||teamSettings.currency)==='TRY'?'TRY':'USDT';
  const canSetLimits=ownerView||teamSettings.allowTeamWalletLimitChanges!==false,limitNote=$('newWalletLimitNote');
  for(const input of [$('newMinDeposit'),$('newMaxDeposit')])if(input){input.disabled=!canSetLimits;if(!canSetLimits)input.value='';input.title=canSetLimits?'':'Owner ekip için alt/üst yatırım limiti değiştirme iznini kapattı.';}
  if(limitNote)limitNote.hidden=canSetLimits;
  const teamSelect=$('teamAssign');if(teamSelect){const assigned=teamAccounts.find(team=>String(team.id)===String(teamSelect.value));for(const option of teamSelect.options){const account=teamAccounts.find(team=>String(team.id)===String(option.value)),disallowed=!!(isBank&&account&&account.currency!=='TRY');option.hidden=disallowed;option.disabled=disallowed;}if(isBank&&assigned&&assigned.currency!=='TRY')teamSelect.value='';teamSelect.setAttribute('aria-label',isBank?'IBAN için TRY para birimli ekip seçin':'Cüzdan için ekip seçin');}
  const teamNote=$('walletTeamNote');if(teamNote){teamNote.hidden=!isBank;teamNote.textContent=!ownerView&&teamSettings.currency!=='TRY'?'Bu ekip hesabı USDT kullanıyor; banka IBAN’ı eklemek için owner tarafından TRY para birimli ekip hesabı oluşturulmalı.':'IBAN yalnızca TRY para birimli ekiplerle eşleşir. Ortak rotasyondaki IBAN’lar yalnızca TRY yatırım taleplerinde kullanılır.';}
  if($('newMinDeposit'))$('newMinDeposit').placeholder=`Alt yatırım limiti (${currency})`;
  if($('newMaxDeposit'))$('newMaxDeposit').placeholder=`Üst yatırım limiti (${currency})`;
  if(addressInput)addressInput.placeholder=isBank?'Türkiye IBAN’ı · TR00 0001 …':'Cüzdan adresi';
  if(holder){holder.hidden=!isBank;holder.required=isBank;holder.placeholder='Banka hesap sahibi adı';}
  if(preview){preview.hidden=!isBank||!bank;preview.innerHTML=bank?bankDirectory.logoMarkup(bank,'../assets/bank-logos/'):'';bankDirectory?.attachLogoFallback(preview);}
  if(label){label.readOnly=isBank;label.title=isBank?'Banka adı IBAN’dan otomatik belirlenir.':'Cüzdan etiketi düzenlenebilir.';}
  if(label&&isBank&&bank){label.value=bank.name;label.dataset.autoBankLabel='true';}
  if(label&&(!isBank||!bank)&&label.dataset.autoBankLabel==='true'){label.value='';delete label.dataset.autoBankLabel;}
}
async function removeWallet(id){const w=wallets.find(x=>x.id===id);if(!w||!await SafeDialog.confirm(`${w.label} kaldırılsın mı? Geçmiş işlemlerde kullanılan adres pasif yapılır.`))return;try{await adminFetch('/wallet-addresses',{method:'POST',body:JSON.stringify({action:'delete',id})});await refreshWalletDataAfterWrite();}catch(e){alert('Adres kaldırılamadı: '+e.message);}}
window.addAddress=addAddress;window.toggleWallet=toggleWallet;window.editWallet=editWallet;window.removeWallet=removeWallet;window.assignWalletTeam=assignWalletTeam;window.openWalletTeamPicker=openWalletTeamPicker;
document.getElementById('newNetwork')?.addEventListener('change',()=>{const address=$('newAddress');if(address)address.value='';updateWalletForm();});
document.getElementById('newAddress')?.addEventListener('input',updateWalletForm);
document.getElementById('newAccountHolder')?.addEventListener('blur',event=>{event.target.value=formatAccountHolder(event.target.value);});
document.getElementById('teamAssign')?.addEventListener('change',updateWalletForm);
document.getElementById('newLabel')?.addEventListener('input',event=>{if(event.target.value)delete event.target.dataset.autoBankLabel;});
updateWalletForm();
ensureWalletSearch();
loadWalletData().catch(e=>{const msg=$('msg');if(msg){msg.textContent='Sunucu verileri yüklenemedi: '+e.message;msg.style.color='#d74754';}});
setInterval(()=>loadWalletData().catch(()=>{}),15000);

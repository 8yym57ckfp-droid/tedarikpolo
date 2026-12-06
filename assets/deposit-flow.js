let selectedNetwork='TRC20';
let selectedCurrency='USDT';
let availableCurrencies=[];
let investmentCompanies=[];
let depositUserId=null;
let timerHandle=null;
let visibilityPollHandle=null;
let SESSION_KEY='';
let exchangeRate=null;
const bankDirectory=window.SafePaysBankDirectory;
const apiToken=()=>localStorage.getItem('safepays_api_token')||'';
const apiHeaders=()=>({'Content-Type':'application/json',Authorization:'Bearer '+apiToken()});
const session=()=>{try{return JSON.parse(localStorage.getItem(SESSION_KEY)||'null')}catch(_){return null}};
function saveSession(value){localStorage.setItem(SESSION_KEY,JSON.stringify(value));}
function clearSession(){if(SESSION_KEY)localStorage.removeItem(SESSION_KEY);if(timerHandle){clearInterval(timerHandle);timerHandle=null;}if(visibilityPollHandle){clearInterval(visibilityPollHandle);visibilityPollHandle=null;}}
function money(value,currency=selectedCurrency){return `${Number(value||0).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:currency==='TRY'?2:8})} ${currency}`;}
function setAmount(value){document.getElementById('amount').value=value;updateAmountQuote();}
function closeDepositConfirm(){const modal=document.getElementById('depositConfirmModal');if(modal){modal.classList.remove('open');modal.setAttribute('aria-hidden','true');}}
function openNoWalletModal(message){const modal=document.getElementById('noWalletModal'),text=document.getElementById('noWalletText');if(text)text.textContent=message||'Yatırım işlemi şu anda gerçekleştirilemiyor.';if(modal){modal.classList.add('open');modal.setAttribute('aria-hidden','false');}}
function closeNoWalletModal(){const modal=document.getElementById('noWalletModal');if(modal){modal.classList.remove('open');modal.setAttribute('aria-hidden','true');}}
function currencyMinimum(){return selectedCurrency==='TRY'&&exchangeRate?exchangeRate*10:10;}
function chooseCurrency(currency){
  if(!availableCurrencies.some(item=>item.currency===currency))return;
  selectedCurrency=currency;renderCurrencyOptions();renderNetworkOptions();updateAmountQuote();
}
function chooseNetwork(network){
  if(availableCurrencies.length&&!availableCurrencies.find(item=>item.currency===selectedCurrency)?.methods.includes(network))return;
  selectedNetwork=network;document.querySelectorAll('#networkTabs .network-tab').forEach(button=>button.classList.toggle('active',button.dataset.network===network));
}
function renderCurrencyOptions(){
  const field=document.getElementById('currencyField'),tabs=document.getElementById('currencyTabs');if(!field||!tabs)return;
  field.hidden=availableCurrencies.length<2;
  tabs.innerHTML=availableCurrencies.map(item=>`<button type="button" class="network-tab ${item.currency===selectedCurrency?'active':''}" onclick="chooseCurrency('${item.currency}')">${item.currency==='TRY'?'Türk lirası · TRY':'USDT'}</button>`).join('');
}
function renderNetworkOptions(){
  const row=availableCurrencies.find(item=>item.currency===selectedCurrency),tabs=document.getElementById('networkTabs');if(!tabs)return;
  const methods=row?.methods||[];if(!methods.includes(selectedNetwork))selectedNetwork=methods[0]||'TRC20';
  const labels={TRC20:'USDT TRC20',ERC20:'USDT ERC20',BANK:'Banka IBAN'};
  tabs.innerHTML=methods.map(network=>`<button type="button" class="network-tab ${selectedNetwork===network?'active':''}" data-network="${network}" onclick="chooseNetwork('${network}')"><span class="network-label">${network==='TRC20'?'<span class="network-icon trc" aria-hidden="true">T</span>':network==='ERC20'?'<span class="network-icon erc" aria-hidden="true">Ξ</span>':'<span class="network-icon bank" aria-hidden="true">₺</span>'}${labels[network]||network}</span></button>`).join('');
}
function updateAmountQuote(){
  const label=document.getElementById('amountLabel'),input=document.getElementById('amount'),quote=document.getElementById('depositQuote'),minimum=currencyMinimum();
  if(label)label.textContent=`Yatırım Tutarı (${selectedCurrency})`;
  if(input){input.min=String(minimum);input.step=selectedCurrency==='TRY'?'.01':'.00000001';input.placeholder=`Minimum ${Number(minimum||10).toLocaleString('tr-TR',{maximumFractionDigits:2})} ${selectedCurrency}`;}
  const amount=(window.SafePaysMoney?.parse(input?.value)||0);
  if(!quote)return;
  if(!amount||!exchangeRate){quote.textContent='';return;}
  quote.textContent=selectedCurrency==='TRY'?`Tahmini kripto karşılığı: ${money(amount/exchangeRate,'USDT')}`:`Yaklaşık banka transferi: ${money(amount*exchangeRate,'TRY')}`;
}
async function loadDepositOptions(){
  const response=await fetch('/api/deposits/options',{headers:apiHeaders(),cache:'no-store'}),data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.message||'Yatırım yöntemleri yüklenemedi.');
  availableCurrencies=Array.isArray(data.currencies)?data.currencies:[];
  const preferred=availableCurrencies.find(item=>item.currency===data.accountCurrency);
  selectedCurrency=preferred?.currency||availableCurrencies[0]?.currency||'USDT';
  renderCurrencyOptions();renderNetworkOptions();
  if(!availableCurrencies.length)openNoWalletModal('Seçtiğiniz para birimi için şu anda aktif yatırım yöntemi bulunmuyor.');
}
async function loadRate(){
  try{const response=await fetch('/api/rates',{headers:apiHeaders(),cache:'no-store'}),data=await response.json();if(response.ok)exchangeRate=Number(data.safepaysRate||0)||null;}catch(_){}
  updateAmountQuote();
}
function showPaymentAddress(){
  const amount=window.SafePaysMoney?.parse(document.getElementById('amount').value),minimum=currencyMinimum();
  if(!Number.isFinite(amount)||amount<minimum){openNoWalletModal(`Minimum yatırım ${Number(minimum||10).toLocaleString('tr-TR',{maximumFractionDigits:2})} ${selectedCurrency}.`);return;}
  document.getElementById('confirmAmount').textContent=money(amount,selectedCurrency);
  document.getElementById('confirmNetwork').textContent=selectedNetwork;
  const modal=document.getElementById('depositConfirmModal');if(!modal){openNoWalletModal('Onay penceresi yüklenemedi.');return;}modal.classList.add('open');modal.setAttribute('aria-hidden','false');
}
async function loadInvestmentCompanies(){
  try{
    const response=await fetch('/api/investment-companies',{headers:apiHeaders(),cache:'no-store'});
    if(!response.ok)throw new Error('Firmalar yüklenemedi');
    const data=await response.json();investmentCompanies=Array.isArray(data.companies)?data.companies:[];
    const field=document.getElementById('investmentCompanyField'),select=document.getElementById('investmentCompany');
    if(!field||!select)return;
    select.replaceChildren(new Option('Firma seçin',''));
    investmentCompanies.forEach(name=>{const option=document.createElement('option');option.value=name;option.textContent=name;select.appendChild(option);});
    field.hidden=!investmentCompanies.length;
  }catch(_){const field=document.getElementById('investmentCompanyField');if(field)field.hidden=true;}
}
async function confirmDepositStart(){
  closeDepositConfirm();const amount=window.SafePaysMoney?.parse(document.getElementById('amount').value),minimum=currencyMinimum();
  if(!Number.isFinite(amount)||amount<minimum){openNoWalletModal(`Minimum yatırım ${Number(minimum||10).toLocaleString('tr-TR',{maximumFractionDigits:2})} ${selectedCurrency}.`);return;}
  const companyName=document.getElementById('investmentCompany')?.value.trim()||'';
  if(investmentCompanies.length&&!companyName){openNoWalletModal('İlgili birim / firma seçin.');return;}
  try{
    const response=await fetch('/api/deposits/prepare',{method:'POST',headers:apiHeaders(),body:JSON.stringify({amount,network:selectedNetwork,currency:selectedCurrency,companyName})});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.message||({unauthorized:'Oturumunuz sona ermiş. Tekrar giriş yapın.',wallet_unavailable:'Bu para birimi ve ödeme yöntemi için aktif bir hesap yok.',deposits_blocked:'Yatırım işlemleri hesabınız için durdurulmuş.',user_currency_mismatch:'Bu üye hesabı geçmiş işlem para birimine bağlı.'}[data.error]||'Yatırım adresi alınamadı.'));
    const state={userId:depositUserId,intentId:data.intentId,amount:data.amount,currency:data.currency||selectedCurrency,network:data.network,address:data.address,label:data.label,bankName:data.bankName,accountHolder:data.accountHolder,transferAmountTry:data.transferAmountTry,paymentAmountUsdt:data.paymentAmountUsdt,exchangeRate:data.exchangeRate,walletId:data.walletId,requireTxId:data.requireTxId!==false,createdAt:Date.parse(data.createdAt),expiresAt:Date.parse(data.expiresAt)};
    saveSession(state);showPreparedDeposit(state);
  }catch(error){openNoWalletModal(error.message);}
}
function showPreparedDeposit(state){
  selectedNetwork=state.network;selectedCurrency=state.currency||'USDT';
  const bank=state.network==='BANK',brand=document.getElementById('bankDepositBrand'),details=document.getElementById('bankDepositDetails'),iban=bankDirectory?.formatIban(state.address)||state.address;
  document.getElementById('net').textContent=state.network==='BANK'?(state.bankName||'Banka IBAN'):state.network;
  document.getElementById('addr').textContent=bank?iban:state.address;
  if(details){details.hidden=!bank;if(bank){brand.innerHTML=bankDirectory?.logoMarkup(state.address,'assets/bank-logos/')||`<strong>${state.bankName||'Banka hesabı'}</strong>`;document.getElementById('bankDepositHolder').textContent=state.accountHolder||'—';document.getElementById('bankDepositIban').textContent=iban;document.getElementById('bankDepositAmount').textContent=money(state.transferAmountTry, 'TRY');bankDirectory?.attachLogoFallback(brand);}}
  const label=document.querySelector('label[for="txHashInput"]'),hint=document.getElementById('txHashHint'),input=document.getElementById('txHashInput');
  if(label)label.textContent=bank?'Banka dekont / açıklama referansı (isteğe bağlı)':state.requireTxId===false?"İşlem Hash'i (isteğe bağlı)":"İşlem Hash'i (TX Hash) · zorunlu";
  if(input){input.hidden=bank;input.placeholder=bank?'Banka transferi için zorunlu değil':'Gönderdiğiniz transferin TX hash\'ini yapıştırın';}
  if(hint){hint.hidden=bank;hint.textContent=state.requireTxId===false?'TX hash girmeden talep oluşturabilirsiniz. Hash eklerseniz ekip işlem kaydında görür.':'Cüzdanınızdaki/borsadaki gönderim işleminin TX hash\'ini (en az 16 karakter) buraya yapıştırın. Bu, ekibimizin ödemenizi doğrulamasını sağlar.';}
  const timerNote=document.getElementById('timerNote');if(timerNote)timerNote.textContent=bank?'Havale/EFT transferinizi 60 dakika içinde tamamlayın.':`Bu adres için 20 dakikanız var. ${selectedCurrency==='TRY'?`Hesaba ${money(state.amount,'TRY')} geçmesi için yaklaşık ${money(state.paymentAmountUsdt,'USDT')} gönderin.`:''} Süre dolmadan transferinizi yapın.`;
  document.getElementById('setupCard').style.display='none';document.getElementById('paymentCard').style.display='block';
  document.getElementById('step1dot').classList.add('active');document.getElementById('step2dot').classList.add('active');startTimer(state);
  if(visibilityPollHandle)clearInterval(visibilityPollHandle);visibilityPollHandle=setInterval(()=>validatePreparedIntent(state),5000);
}
async function copyBankDepositIban(){
  const text=document.getElementById('bankDepositIban')?.textContent||'';
  try{await navigator.clipboard.writeText(text.replace(/\s/g,''));const button=document.getElementById('copyBankIban');if(button){button.textContent='IBAN Kopyalandı';setTimeout(()=>button.textContent='IBAN’ı Kopyala',1800);}}
  catch(_){openNoWalletModal('IBAN kopyalanamadı. IBAN’ı seçip kopyalayabilirsiniz.');}
}
async function validatePreparedIntent(state){
  try{const response=await fetch('/api/deposits/intent-status?intentId='+encodeURIComponent(state.intentId),{headers:apiHeaders(),cache:'no-store'});if(!response.ok)return true;const data=await response.json();if(!data.eligible){await fetch('/api/deposits/intent/cancel',{method:'POST',headers:apiHeaders(),body:JSON.stringify({intentId:state.intentId})}).catch(()=>{});clearSession();document.getElementById('paymentCard').style.display='none';document.getElementById('setupCard').style.display='block';openNoWalletModal('Bu yatırım adresi artık aktif değil. Aktif bir ekip/cüzdan seçerek yeniden başlayın.');return false;}state.requireTxId=data.requireTxId!==false;saveSession(state);return true;}catch(_){return true;}
}
function startTimer(state){
  if(timerHandle)clearInterval(timerHandle);
  const tick=()=>{const seconds=Math.max(0,Math.ceil((state.expiresAt-Date.now())/1000)),minutes=Math.floor(seconds/60),remainder=seconds%60,timer=document.getElementById('countdown');if(timer)timer.textContent=String(minutes).padStart(2,'0')+':'+String(remainder).padStart(2,'0');if(seconds<=0){clearInterval(timerHandle);timerHandle=null;const button=document.getElementById('paidBtn');if(button){button.disabled=true;button.textContent='Süre Doldu';}const note=document.getElementById('timerNote');if(note)note.textContent='Ödeme süresi doldu. Yeni bir ödeme adresi alın.';}};
  tick();timerHandle=setInterval(tick,1000);
}
async function confirmPaid(){
  const state=session();if(!state||state.userId!==depositUserId){openNoWalletModal('Aktif ödeme oturumu bulunamadı. Yeni adres alın.');return;}
  if(Date.now()>=state.expiresAt){openNoWalletModal('Ödeme süresi doldu. Yeni adres alın.');clearSession();return;}
  const txHash=String(document.getElementById('txHashInput')?.value||'').trim(),bank=state.network==='BANK';
  if(!bank&&(state.requireTxId!==false&&!txHash||txHash&&txHash.length<16)){openNoWalletModal('Lütfen geçerli bir TX hash girin (en az 16 karakter).');return;}
  const button=document.getElementById('paidBtn');if(button){button.disabled=true;button.textContent='Gönderiliyor…';}
  try{
    const response=await fetch('/api/deposits',{method:'POST',headers:apiHeaders(),body:JSON.stringify({intentId:state.intentId,amount:state.amount,currency:state.currency,network:state.network,txHash:txHash||undefined})});
    const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.message||({invalid_deposit_intent:'Ödeme adresinin süresi dolmuş veya adres kullanılmış. Yeni adres alın.',duplicate_tx_hash:'Bu işlem hash’i daha önce bildirilmiş.',invalid_tx_hash:'TX hash biçimi geçersiz.',request_cooldown:`Yeni talep için ${data.cooldownSeconds||0} saniye bekleyin.`,user_currency_mismatch:'Üye hesabının para birimi geçmiş işlemler nedeniyle değiştirilemedi.',unauthorized:'Oturumunuz sona ermiş. Tekrar giriş yapın.'}[data.error]||'Talep sunucuya kaydedilemedi.'));
    document.getElementById('paymentCard').style.display='none';document.getElementById('submittedCard').style.display='block';document.getElementById('submittedId').textContent=data.transaction.id;document.getElementById('step3dot').classList.add('active');clearSession();
  }catch(error){openNoWalletModal(error.message);}
  finally{if(button){button.disabled=false;button.textContent='Ödemeyi Yaptım';}}
}
async function cancelPreparedDeposit(){
  const state=session();if(!state)return;
  if(!await SafeDialog.confirm('Henüz transfer göndermediyseniz bu adresi kapatıp yatırım akışını iptal edin. Transfer gönderdiyseniz iptal etmeyin. Vazgeçmek istiyor musunuz?'))return;
  try{const response=await fetch('/api/deposits/intent/cancel',{method:'POST',headers:apiHeaders(),body:JSON.stringify({intentId:state.intentId})});if(!response.ok)throw new Error('Yatırım adresi iptal edilemedi.');clearSession();document.getElementById('paymentCard').style.display='none';document.getElementById('setupCard').style.display='block';document.getElementById('txHashInput').value='';document.getElementById('step2dot').classList.remove('active');}catch(error){openNoWalletModal(error.message);}
}
async function initializeDepositPage(){
  loadInvestmentCompanies();
  const token=apiToken();if(!token){location.replace('login.html');return;}
  try{
    const response=await fetch('/api/auth/me',{headers:apiHeaders(),cache:'no-store'});if(!response.ok)throw new Error('unauthorized');const data=await response.json();depositUserId=String(data.user.id);SESSION_KEY='safepays_deposit_session_'+depositUserId;
    await Promise.all([loadDepositOptions(),loadRate()]);
    const preferred=new URLSearchParams(location.search).get('network');if(['TRC20','ERC20','BANK'].includes(preferred))chooseNetwork(preferred);
    const saved=session();if(saved&&saved.userId===depositUserId&&saved.expiresAt>Date.now()){const valid=await validatePreparedIntent(saved);if(valid)showPreparedDeposit(saved);}else if(saved)clearSession();
  }catch(_){localStorage.removeItem('safepays_api_token');localStorage.removeItem('safepays_current_user');location.replace('login.html');}
}
window.setAmount=setAmount;window.chooseCurrency=chooseCurrency;window.chooseNetwork=chooseNetwork;window.showPaymentAddress=showPaymentAddress;window.closeDepositConfirm=closeDepositConfirm;window.confirmDepositStart=confirmDepositStart;window.confirmPaid=confirmPaid;window.cancelPreparedDeposit=cancelPreparedDeposit;window.openNoWalletModal=openNoWalletModal;window.closeNoWalletModal=closeNoWalletModal;window.copyBankDepositIban=copyBankDepositIban;
document.getElementById('amount')?.addEventListener('input',updateAmountQuote);
document.addEventListener('DOMContentLoaded',initializeDepositPage,{once:true});

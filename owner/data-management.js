const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[char]));
const money = (value,currency='USDT') => Number(value || 0).toLocaleString('tr-TR', {minimumFractionDigits:2, maximumFractionDigits:currency==='TRY'?2:8}) + ' '+currency;
const dateTime = value => value ? new Date(value).toLocaleString('tr-TR') : '—';
const fields = [
  ['firstName','Ad'],['lastName','Soyad'],['email','E-posta'],['username','Kullanıcı adı'],['phone','Telefon'],['balance','Hedef bakiye'],['currency','Para birimi'],
  ['transactionDate','İşlem tarihi'],['transactionType','İşlem türü'],['transactionAmount','İşlem tutarı'],['transactionStatus','İşlem durumu'],['network','Ağ'],['teamEmail','Ekip e-postası'],['password','Şifre']
];
const aliases = {
  firstName:['ad','isim','firstname','givenname'],lastName:['soyad','soyisim','lastname','surname'],email:['email','eposta','mail','e-mail'],
  username:['username','kullaniciadi','uyeadi'],phone:['phone','telefon','telefonno','tel','gsm','phonenumber','telefonnumarasi'],balance:['balance','bakiye','bakiyeusdt','bakiyetry','mevcuttutar'],currency:['currency','parabirimi','doviz','birim'],
  transactionDate:['transactiondate','islemtarihi','tarih','date'],transactionType:['transactiontype','islemturu','tur','type'],
  transactionAmount:['transactionamount','islemtutari','amount','tutar'],transactionStatus:['transactionstatus','islemdurumu','status','durum'],
  network:['network','ag','ağ'],teamEmail:['teamemail','ekipepostasi','ekipmail'],password:['password','sifre']
};
let parsedHeaders=[],parsedRows=[],mapping={},users=[],selectedUser=null,selectedTransactions=[],generatedCredentials=[],credentialUrl='',withdrawalCompanies=[],investmentCompanies=[],teamAccounts=[],walletAddresses=[],lastCreatedEmail='';

function setMessage(id,message,error=false){const el=$(id);el.textContent=message;el.dataset.state=error?'error':'success';}
function normalizeHeader(value){return String(value||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'');}
function autoMapping(headers){const normalized=headers.map(normalizeHeader),next={};for(const [field] of fields){const found=normalized.findIndex(value=>(aliases[field]||[]).map(normalizeHeader).includes(value));next[field]=found>=0?String(found):'';}return next;}
function selectedRow(row){const out={};for(const [field] of fields){const index=mapping[field];out[field]=index===''||index===undefined?'':String(row[Number(index)]??'').trim();}return out;}
function renderMapping(){
  const grid=$('mappingGrid');grid.innerHTML=fields.map(([field,label])=>`<label>${esc(label)}<select data-map="${field}"><option value="">— Seçme —</option>${parsedHeaders.map((header,index)=>`<option value="${index}" ${mapping[field]===String(index)?'selected':''}>${esc(header||`Sütun ${index+1}`)}</option>`).join('')}</select></label>`).join('');
  grid.querySelectorAll('[data-map]').forEach(select=>select.addEventListener('change',()=>{mapping[select.dataset.map]=select.value;renderPreview();}));renderPreview();
}
function renderPreview(){
  const rows=parsedRows.slice(0,30).map(selectedRow);
  $('previewRows').innerHTML=rows.map(row=>`<tr><td>${esc([row.firstName,row.lastName].filter(Boolean).join(' '))}</td><td>${esc(row.email)}</td><td>${esc(row.username)}</td><td>${esc(row.phone)}</td><td>${esc(row.balance)} ${esc(row.currency||'USDT')}</td><td>${esc([row.transactionType,row.transactionAmount].filter(Boolean).join(' · '))} ${esc(row.currency||'USDT')}</td><td>${esc(row.transactionDate)}</td></tr>`).join('');
  $('importSummary').textContent=`${parsedRows.length} satır bulundu. Önizlemede ilk ${Math.min(parsedRows.length,30)} satır gösteriliyor. Boş sütun eşleştirmeleri aktarılmaz.`;
}
function csvCell(value){let text=String(value??'');if(/^[=+\-@]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';}
function showCredentials(credentials){
  generatedCredentials=Array.isArray(credentials)?credentials:[];if(!generatedCredentials.length){$('credentialsPanel').classList.add('dm-hidden');return;}
  $('credentialsText').textContent=generatedCredentials.map(item=>`${item.email}\t${item.password}`).join('\n');
  $('credentialsPanel').classList.remove('dm-hidden');
  if(credentialUrl)URL.revokeObjectURL(credentialUrl);
  const csv=['E-posta,Geçici şifre',...generatedCredentials.map(item=>`${csvCell(item.email)},${csvCell(item.password)}`)].join('\r\n');credentialUrl=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));
}
async function submitImport(rows,updateExisting=false,applyHistory=false,skipExistingRows=false){
  if(!rows.length)throw new Error('Aktarılacak satır yok.');
  const result=await adminFetch('/data-tools/import',{method:'POST',body:JSON.stringify({rows,updateExisting,skipExistingRows,applyTransactionsToBalance:applyHistory})});
  showCredentials(result.generatedCredentials);
  return result;
}
async function readFile(){
  const file=$('importFile').files[0];if(!file){setMessage('importMessage','Önce bir dosya seçin.',true);return;}
  if(file.size>8*1024*1024){setMessage('importMessage','Dosya en fazla 8 MB olabilir.',true);return;}
  parsedRows=[];parsedHeaders=[];mapping={};$('mappingPanel').classList.add('dm-hidden');$('fileName').textContent=file.name;$('parseFile').disabled=true;setMessage('importMessage','Dosya okunuyor...');
  try{
    const fileBase64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error('Dosya okunamadı.'));reader.onload=()=>resolve(reader.result);reader.readAsDataURL(file);});
    const result=await adminFetch('/data-tools/parse',{method:'POST',body:JSON.stringify({fileName:file.name,fileBase64})});
    parsedHeaders=result.headers||[];parsedRows=result.rows||[];mapping=autoMapping(parsedHeaders);renderMapping();$('mappingPanel').classList.remove('dm-hidden');setMessage('importMessage','Dosya çözümlendi. Sütunları kontrol edip önizlemeyi onaylayın.');
  }catch(error){setMessage('importMessage',error.message||'Dosya okunamadı.',true);}finally{$('parseFile').disabled=false;}
}
async function applyPreview(){
  const rows=parsedRows.map(selectedRow).filter(row=>row.email);
  if(!rows.length){setMessage('importMessage','E-posta sütununu eşleştirin ve en az bir satır seçin.',true);return;}
  if(rows.length!==parsedRows.filter(row=>String(row[Number(mapping.email)]??'').trim()).length){setMessage('importMessage','Bazı satırlarda e-posta boş. Aktarım için her satıra e-posta ekleyin.',true);return;}
  $('applyImport').disabled=true;setMessage('importMessage','Kontrol ediliyor ve kaydediliyor...');
  try{const result=await submitImport(rows,$('updateExisting').checked,$('applyHistory').checked);setMessage('importMessage',`Tamamlandı: ${result.created} yeni üye, ${result.updated} profil güncellemesi, ${result.skipped} mevcut üyede profil korundu, ${result.transactions} işlem ve ${result.balanceAdjustments} bakiye düzeltmesi.`);await loadUsers();}
  catch(error){setMessage('importMessage',error.message||'Aktarım tamamlanamadı.',true);}finally{$('applyImport').disabled=false;}
}
function randomHex(length=8){const bytes=new Uint8Array(Math.ceil(length/2));crypto.getRandomValues(bytes);return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('').slice(0,length);}
function randomItem(items){return items[Math.floor(Math.random()*items.length)];}
function createRandomUser(){
  lastCreatedEmail='';$('copyCreatedEmail').hidden=true;
  const firstNames=['Ahmet','Mehmet','Mustafa','Emre','Burak','Kerem','Can','Mert','Onur','Eren','Yusuf','Ömer','Ali','Deniz','Arda','Ece','Elif','Zeynep','Ayşe','Büşra','Esra','Ceren','Derya','Merve','Selin','Melis','Sude','İrem','Defne','Aslı'];
  const lastNames=['Yılmaz','Kaya','Demir','Çelik','Şahin','Yıldız','Yıldırım','Öztürk','Aydın','Özdemir','Arslan','Doğan','Kılıç','Aslan','Çetin','Kara','Koç','Kurt','Polat','Acar','Aksoy','Bulut','Keskin','Güneş','Tekin'];
  const firstName=randomItem(firstNames),lastName=randomItem(lastNames);
  const slug=value=>value.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').replace(/ı/g,'i').replace(/[^a-z0-9]+/g,'');
  const first=slug(firstName),last=slug(lastName);
  const digits=length=>String(Math.floor(Math.random()*Math.pow(10,length))).padStart(length,'0');
  const firstPart=first.slice(0,Math.min(first.length,randomItem([3,4,5,6])));
  const lastPart=last.slice(0,Math.min(last.length,randomItem([3,4,5,6])));
  const usernameFormats=[
    () => first+last+digits(2),
    () => first+'.'+last+digits(3),
    () => firstPart+'.'+last+digits(2),
    () => first+digits(2)+last,
    () => firstPart+digits(2),
    () => firstPart+'.'+lastPart+digits(2),
    () => first+lastPart+digits(2),
    () => firstPart+digits(2)+lastPart
  ];
  const form=$('createUserForm');
  form.elements.firstName.value=firstName;
  form.elements.lastName.value=lastName;
  form.elements.username.value=randomItem(usernameFormats)();
  form.elements.email.value=first+'.'+last+Math.floor(Math.random()*10)+'@gmail.com';
  lastCreatedEmail=form.elements.email.value;$('copyCreatedEmail').hidden=false;
  form.elements.phone.value='0500'+String(Math.floor(Math.random()*10000000)).padStart(7,'0');
  form.elements.balance.value='0';
  form.elements.password.value='';
}
async function createUser(event){
  event.preventDefault();const form=event.currentTarget,data=new FormData(form),row=Object.fromEntries(data.entries());row.balance=row.balance===''?null:row.balance;
  $('createUserForm').querySelector('button[type="submit"]').disabled=true;setMessage('createMessage','Üye oluşturuluyor...');
  try{const result=await submitImport([row],false,false,true);if(result.created!==1)throw new Error('Bu e-posta zaten kayıtlı. Üyeyi listeden açıp bilgilerini yönetin.');lastCreatedEmail=row.email;setMessage('createMessage',`Üye oluşturuldu: ${row.email}.`);form.reset();form.elements.email.value=lastCreatedEmail;$('copyCreatedEmail').hidden=false;form.querySelector('[name="balance"]').value='0';await loadUsers();}
  catch(error){setMessage('createMessage',error.message||'Üye oluşturulamadı.',true);}finally{$('createUserForm').querySelector('button[type="submit"]').disabled=false;}
}
function renderWithdrawalCompanies(){
 const list=$('withdrawalCompanyList');if(!list)return;
 list.innerHTML=withdrawalCompanies.length?withdrawalCompanies.map(name=>'<div class="dm-history-row"><div><strong>'+esc(name)+'</strong></div><button class="dm-reverse" type="button" data-remove-company="'+esc(name)+'">Sil</button></div>').join(''):'<div class="dm-empty">Henüz firma eklenmedi.</div>';
 const select=$('transactionForm')?.elements.withdrawalCompany;if(select){const selected=select.value;select.innerHTML='<option value="">Firma seçin</option>'+withdrawalCompanies.map(name=>'<option value="'+esc(name)+'">'+esc(name)+'</option>').join('');select.value=withdrawalCompanies.includes(selected)?selected:'';}
 toggleManualWithdrawalFields();
}
function renderInvestmentCompanies(){
 const list=$('investmentCompanyList');if(list)list.innerHTML=investmentCompanies.length?investmentCompanies.map(name=>'<div class="dm-history-row"><div><strong>'+esc(name)+'</strong></div><button class="dm-reverse" type="button" data-remove-investment-company="'+esc(name)+'">Sil</button></div>').join(''):'<div class="dm-empty">Henüz yatırım firması eklenmedi.</div>';
 const select=$('transactionForm')?.elements.investmentCompany;if(select){const selected=select.value;select.innerHTML='<option value="">Firma seçin (isteğe bağlı)</option>'+investmentCompanies.map(name=>'<option value="'+esc(name)+'">'+esc(name)+'</option>').join('');select.value=investmentCompanies.includes(selected)?selected:'';}
 toggleManualWithdrawalFields();
}
async function saveInvestmentCompanies(next){const data=await adminFetch('/data-tools/investment-companies',{method:'POST',body:JSON.stringify({companies:next})});investmentCompanies=data.companies||[];renderInvestmentCompanies();setMessage('investmentCompaniesMessage','Yatırım firmaları kaydedildi.');}
async function loadInvestmentCompanies(){try{const data=await adminFetch('/data-tools/investment-companies');investmentCompanies=data.companies||[];renderInvestmentCompanies();}catch(e){setMessage('investmentCompaniesMessage',e.message||'Yatırım firmaları yüklenemedi.',true);}}
async function addInvestmentCompany(event){event.preventDefault();const input=$('newInvestmentCompany'),name=String(input.value||'').trim().replace(/\s+/g,' ');if(!name)return;if(investmentCompanies.length>=30||investmentCompanies.some(x=>x.toLocaleLowerCase('tr')===name.toLocaleLowerCase('tr'))){setMessage('investmentCompaniesMessage','Firma zaten ekli veya 30 firma sınırına ulaşıldı.',true);return;}try{await saveInvestmentCompanies([...investmentCompanies,name]);input.value='';}catch(e){setMessage('investmentCompaniesMessage',e.message||'Firma eklenemedi.',true);}}
async function removeInvestmentCompany(name){if(!await SafeDialog.confirm('"'+name+'" yatırım firmasını silmek istiyor musunuz?'))return;await saveInvestmentCompanies(investmentCompanies.filter(x=>x!==name));}
async function loadWithdrawalCompanies(){try{const data=await adminFetch('/data-tools/withdrawal-companies');withdrawalCompanies=Array.isArray(data.companies)?data.companies:[];renderWithdrawalCompanies();}catch(error){setMessage('withdrawalCompaniesMessage',error.message||'Firma listesi yüklenemedi.',true);}}
async function saveWithdrawalCompanies(next){const data=await adminFetch('/data-tools/withdrawal-companies',{method:'POST',body:JSON.stringify({companies:next})});withdrawalCompanies=Array.isArray(data.companies)?data.companies:[];renderWithdrawalCompanies();setMessage('withdrawalCompaniesMessage','Firma listesi kaydedildi.');}
async function addWithdrawalCompany(event){event.preventDefault();const input=$('newWithdrawalCompany'),name=String(input.value||'').trim().replace(/\s+/g,' ');if(!name)return;if(withdrawalCompanies.length>=30){setMessage('withdrawalCompaniesMessage','En fazla 30 firma ekleyebilirsiniz.',true);return;}if(withdrawalCompanies.some(item=>item.toLocaleLowerCase('tr')===name.toLocaleLowerCase('tr'))){setMessage('withdrawalCompaniesMessage','Bu firma zaten listede.',true);return;}try{await saveWithdrawalCompanies([...withdrawalCompanies,name]);input.value='';}catch(error){setMessage('withdrawalCompaniesMessage',error.message||'Firma eklenemedi.',true);}}
async function removeWithdrawalCompany(name){if(!await SafeDialog.confirm('"'+name+'" firmasını listeden kaldırmak istiyor musunuz?'))return;try{await saveWithdrawalCompanies(withdrawalCompanies.filter(item=>item!==name));}catch(error){setMessage('withdrawalCompaniesMessage',error.message||'Firma silinemedi.',true);}}
async function loadUsers(){
  $('userRows').innerHTML='<tr><td colspan="5">Üyeler yükleniyor...</td></tr>';
  try{const data=await adminFetch('/data-tools/users?q='+encodeURIComponent($('userSearch').value||''));users=data.users||[];$('userRows').innerHTML=users.length?users.map(user=>`<tr><td><span class="dm-user-name">${esc([user.firstName,user.lastName].filter(Boolean).join(' ')||'İsimsiz')}</span><span class="dm-user-sub">${esc(user.email)} · ${esc(user.id)}</span></td><td>${esc(user.username||'—')}</td><td>${esc(user.phone||'—')}</td><td>${money(user.balance,user.balanceCurrency||'USDT')}</td><td><button class="dm-open-user" type="button" data-open-user="${esc(user.id)}">Yönet</button></td></tr>`).join(''):'<tr><td colspan="5">Üye bulunamadı.</td></tr>';}
  catch(error){$('userRows').innerHTML=`<tr><td colspan="5">${esc(error.message||'Üyeler yüklenemedi.')}</td></tr>`;}
}
function statusLabel(status){return ({approved:'Onaylı',pending:'Bekliyor',rejected:'Reddedildi',reversed:'Geri alındı',cancelled:'İptal edildi'})[status]||status||'—';}
async function openUser(id){
  try{const data=await adminFetch('/user/'+encodeURIComponent(id));selectedUser=data.user;selectedTransactions=data.transactions||[];const currency=selectedUser.balanceCurrency==='TRY'?'TRY':'USDT';$('selectedName').textContent=[selectedUser.firstName,selectedUser.lastName].filter(Boolean).join(' ')||'Üye';$('selectedIdentity').textContent=`${selectedUser.email} · ${selectedUser.id} · Bakiye ${money(selectedUser.balance,currency)}`;$('balanceCurrencyLabel').textContent=currency;$('balanceForm').elements.targetBalance.step=currency==='TRY'?'0.01':'0.00000001';$('balanceForm').elements.targetBalance.dataset.moneyDigits=currency==='TRY'?'2':'8';$('balanceForm').elements.targetBalance.value=Number(selectedUser.balance||0);renderTransactions();$('memberPanel').classList.remove('dm-hidden');}
  catch(error){window.alert(error.message||'Üye bilgileri yüklenemedi.');}
}
function renderTransactions(){
  $('memberTransactions').innerHTML=selectedTransactions.length?selectedTransactions.slice(0,50).map(tx=>`<div class="dm-history-row"><div><strong>${tx.type==='deposit'?'Yatırım':'Çekim'} · ${money(tx.amount,tx.currency||selectedUser?.balanceCurrency||'USDT')} · ${esc(statusLabel(tx.status))}</strong><small>${esc(tx.id)} · ${esc(dateTime(tx.createdAt))} · ${esc(tx.network||'Ağ belirtilmemiş')}</small></div>${['pending','approved','rejected'].includes(tx.status)?`<button class="dm-reverse" type="button" data-close-tx="${esc(tx.id)}">${tx.status==='approved'?'Geri al':'İptal et'}</button>`:''}</div>`).join(''):'<div class="dm-empty">Bu üyede işlem geçmişi yok.</div>';
}
async function adjustBalance(event){
  event.preventDefault();if(!selectedUser)return;const data=new FormData(event.currentTarget);const button=event.currentTarget.querySelector('button');button.disabled=true;
  try{await adminFetch('/data-tools/balance',{method:'POST',body:JSON.stringify({userId:selectedUser.id,targetBalance:data.get('targetBalance'),currency:selectedUser.balanceCurrency||'USDT',reason:data.get('reason')})});setMessage('createMessage','');await openUser(selectedUser.id);await loadUsers();window.alert('Bakiye düzeltildi ve deftere kaydedildi.');}
  catch(error){window.alert(error.message||'Bakiye düzeltilemedi.');}finally{button.disabled=false;}
}
async function addTransaction(event){
 event.preventDefault();const form=event.currentTarget,data=new FormData(form),createdAt=data.get('createdAt')?new Date(data.get('createdAt')).toISOString():'',type=String(data.get('type')||'deposit'),button=form.querySelector('button[type="submit"]');button.disabled=true;setMessage('transactionMessage','İşlem kaydediliyor...');
 try{
  const withdrawal=type==='withdrawal',network=data.get(withdrawal?'withdrawalNetwork':'depositNetwork'),address=data.get(withdrawal?'withdrawalAddress':'depositAddress'),companyName=data.get(withdrawal?'withdrawalCompany':'investmentCompany');
  form.dataset.requestKey=form.dataset.requestKey||('OWNER-'+(crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random().toString(16).slice(2)));
  await adminFetch('/data-tools/transaction',{method:'POST',body:JSON.stringify({email:data.get('userKey'),type,amount:data.get('amount'),currency:data.get('currency'),status:data.get('status'),createdAt,teamEmail:data.get('teamEmail'),walletId:withdrawal?'':data.get('walletId'),network,address,companyName,applyToBalance:data.get('applyToBalance')==='on',requestKey:form.dataset.requestKey})});
  setMessage('transactionMessage','Geçmiş işlem kaydedildi.');const user=users.find(item=>item.id===data.get('userKey')||item.email.toLowerCase()===String(data.get('userKey')).toLowerCase());if(user)await openUser(user.id);form.reset();syncTransactionCurrency();renderDepositWalletOptions();delete form.dataset.requestKey;
 }catch(error){setMessage('transactionMessage',error.message||'İşlem eklenemedi.',true);}finally{button.disabled=false;}
}
function renderTeamOptions(){const select=$('transactionForm')?.elements.teamEmail;if(!select)return;const selected=select.value;select.innerHTML='<option value="">Ekip seçin (isteğe bağlı)</option>'+teamAccounts.map(account=>`<option value="${esc(account.email)}" data-team-id="${esc(account.id)}">${esc(account.email)} · ${esc(account.id)}</option>`).join('');select.value=teamAccounts.some(account=>account.email===selected)?selected:'';renderDepositWalletOptions();}
function updateCurrencyLabels(currency){
 const unit=currency==='TRY'?'TRY':'USDT',form=$('transactionForm'),amount=form?.elements.amount,newBalance=$('createUserForm')?.elements.balance;
 document.querySelectorAll('[data-currency-label="new-user"],[data-currency-label="transaction"]').forEach(el=>el.textContent=unit);
 if(newBalance){newBalance.step=unit==='TRY'?'0.01':'0.00000001';newBalance.dataset.moneyDigits=unit==='TRY'?'2':'8';}
 if(amount){amount.step=unit==='TRY'?'0.01':'0.00000001';amount.min=unit==='TRY'?'0.01':'0.00000001';amount.dataset.moneyDigits=unit==='TRY'?'2':'8';amount.placeholder=unit==='TRY'?'Tutarı TRY olarak girin':'Tutarı USDT olarak girin';}
 const depositNetwork=form?.elements.depositNetwork,withdrawalNetwork=form?.elements.withdrawalNetwork,depositBank=depositNetwork?.querySelector('option[value="BANK"]'),withdrawalBank=withdrawalNetwork?.querySelector('option[value="BANK"]');
 if(depositBank)depositBank.hidden=unit!=='TRY';if(depositNetwork&&unit!=='TRY'&&depositNetwork.value==='BANK')depositNetwork.value='TRC20';
 if(withdrawalBank)withdrawalBank.hidden=unit!=='TRY';if(withdrawalNetwork){if(unit==='TRY')withdrawalNetwork.value='BANK';else if(withdrawalNetwork.value==='BANK')withdrawalNetwork.value='TRC20';}
 const depositAddress=form?.elements.depositAddress,withdrawalAddress=form?.elements.withdrawalAddress,depositLabel=$('manualDepositAddressLabel')?.querySelector('.dm-label-title'),withdrawalLabel=$('manualAddressLabel')?.querySelector('.dm-label-title');
 if(depositAddress){depositAddress.dataset.ibanMode=depositNetwork?.value==='BANK'?'true':'false';depositAddress.placeholder=depositNetwork?.value==='BANK'?'TR IBAN numaralarını yazın':'Yatırım kripto cüzdan adresi';if(depositAddress.dataset.ibanMode==='true'&&window.SafePaysBankDirectory)depositAddress.value=SafePaysBankDirectory.formatIbanInput(depositAddress.value);}
 if(withdrawalAddress){withdrawalAddress.dataset.ibanMode=withdrawalNetwork?.value==='BANK'?'true':'false';withdrawalAddress.placeholder=withdrawalNetwork?.value==='BANK'?'TR IBAN numaralarını yazın':'Üyenin TRC20/ERC20 çekim cüzdan adresi';if(withdrawalAddress.dataset.ibanMode==='true'&&window.SafePaysBankDirectory)withdrawalAddress.value=SafePaysBankDirectory.formatIbanInput(withdrawalAddress.value);}
 if(depositLabel)depositLabel.textContent=depositNetwork?.value==='BANK'?'Yatırım IBAN’ı':'Yatırım kripto cüzdan adresi';if(withdrawalLabel)withdrawalLabel.textContent=withdrawalNetwork?.value==='BANK'?'Üyenin çekim IBAN’ı':'Üyenin çekim cüzdan adresi';updateDepositBankPreview();
}
function renderDepositWalletOptions(){
 const form=$('transactionForm'),select=form?.elements.walletId;if(!select)return;const selected=select.value,teamId=form.elements.teamEmail.selectedOptions[0]?.dataset.teamId||'',currency=form.elements.currency.value==='TRY'?'TRY':'USDT';
 const available=walletAddresses.filter(wallet=>{const account=teamAccounts.find(item=>String(item.id)===String(wallet.teamId)),walletCurrency=wallet.network==='BANK'?'TRY':account?.currency==='TRY'?'TRY':'USDT';return walletCurrency===currency&&(!teamId||!wallet.teamId||String(wallet.teamId)===String(teamId));});
 select.innerHTML='<option value="">Kayıtlı cüzdan seçin</option>'+available.map(wallet=>{const team=teamAccounts.find(account=>String(account.id)===String(wallet.teamId)),teamName=team?` · ${team.email}`:' · Ortak',title=wallet.network==='BANK'?(wallet.bankName||'Banka IBAN’ı'):wallet.label||wallet.network||'Kripto cüzdanı';return `<option value="${esc(wallet.id)}">${esc(title)} · ${esc(wallet.address||'Adres yok')}${esc(teamName)}</option>`;}).join('');select.value=available.some(wallet=>wallet.id===selected)?selected:'';
}
function updateDepositBankPreview(){
 const form=$('transactionForm'),directory=window.SafePaysBankDirectory;if(!form||!directory)return;
 for(const [networkName,addressName,previewId] of [['depositNetwork','depositAddress','depositBankPreview'],['withdrawalNetwork','withdrawalAddress','withdrawalBankPreview']]){
  const preview=$(previewId),network=form.elements[networkName],address=form.elements[addressName]?.value;if(!preview)continue;const bank=network?.value==='BANK'?directory.getBank(address):null;preview.hidden=!bank;
  if(!bank){preview.replaceChildren();continue;}preview.innerHTML=directory.logoMarkup(bank,'../assets/bank-logos/');directory.attachLogoFallback(preview);
 }
}
function syncTransactionCurrency(){const form=$('transactionForm');if(!form)return;const selectedTeam=form.elements.teamEmail.selectedOptions[0]?.dataset.teamId||'',team=teamAccounts.find(item=>String(item.id)===String(selectedTeam));if(team){form.elements.currency.value=team.currency==='TRY'?'TRY':'USDT';form.elements.currency.disabled=true;}else{form.elements.currency.disabled=false;const key=String(form.elements.userKey.value||'').trim().toLowerCase(),user=users.find(item=>String(item.id)===key||String(item.email||'').toLowerCase()===key);if(user)form.elements.currency.value=user.balanceCurrency==='TRY'?'TRY':'USDT';}updateCurrencyLabels(form.elements.currency.value);renderDepositWalletOptions();toggleManualWithdrawalFields();}
async function syncCurrencyFromUser(){const form=$('transactionForm'),key=String(form?.elements.userKey.value||'').trim();if(!key||form.elements.teamEmail.value)return;let user=users.find(item=>String(item.id)===key||String(item.email||'').toLowerCase()===key.toLowerCase());if(!user){try{const data=await adminFetch('/data-tools/users?q='+encodeURIComponent(key));user=(data.users||[]).find(item=>String(item.id)===key||String(item.email||'').toLowerCase()===key.toLowerCase());}catch(_){}}if(user){form.elements.currency.value=user.balanceCurrency==='TRY'?'TRY':'USDT';updateCurrencyLabels(form.elements.currency.value);renderDepositWalletOptions();toggleManualWithdrawalFields();}}
async function loadTeamAccounts(){try{const data=await adminFetch('/team-accounts');teamAccounts=Array.isArray(data.accounts)?data.accounts:[];renderTeamOptions();}catch(error){setMessage('transactionMessage','Ekip listesi alınamadı: '+(error.message||'Sunucu bağlantısını kontrol edin.'),true);}}
async function loadWalletAddresses(){try{const data=await adminFetch('/wallet-addresses');walletAddresses=Array.isArray(data.wallets)?data.wallets:[];renderDepositWalletOptions();}catch(error){setMessage('transactionMessage','Cüzdan listesi alınamadı: '+(error.message||'Sunucu bağlantısını kontrol edin.'),true);}}
function toggleManualWithdrawalFields(){
 const form=$('transactionForm'),fields=$('manualWithdrawalFields'),deposits=$('manualDepositFields');if(!form||!fields||!deposits)return;const withdrawal=form.elements.type.value==='withdrawal';fields.hidden=!withdrawal;deposits.hidden=withdrawal;
 form.elements.withdrawalNetwork.required=withdrawal;form.elements.withdrawalAddress.required=withdrawal;form.elements.withdrawalCompany.required=withdrawal&&withdrawalCompanies.length>0;form.elements.investmentCompany.required=!withdrawal&&investmentCompanies.length>0;
 updateCurrencyLabels(form.elements.currency.value);renderDepositWalletOptions();
}
async function copyTextToClipboard(value){if(navigator.clipboard?.writeText){try{await navigator.clipboard.writeText(value);return;}catch(_){}}const field=document.createElement('textarea');field.value=value;field.style.position='fixed';field.style.opacity='0';document.body.appendChild(field);field.select();let ok=false;try{ok=document.execCommand('copy');}finally{field.remove();}if(!ok)throw new Error('Panoya kopyalanamadı.');}
async function copyCreatedUserEmail(){if(!lastCreatedEmail)return;try{await copyTextToClipboard(lastCreatedEmail);setMessage('createMessage','E-posta panoya kopyalandı.');}catch(error){setMessage('createMessage',error.message||'E-posta kopyalanamadı.',true);}}
async function pasteUserKey(){try{if(!navigator.clipboard?.readText)throw new Error('Panoya erişim kullanılamıyor. E-posta veya üye ID’sini alana yapıştırabilirsiniz.');const value=String(await navigator.clipboard.readText()||'').trim();if(!value)throw new Error('Panoda yapıştırılacak metin bulunamadı.');$('transactionForm').elements.userKey.value=value;$('transactionForm').elements.userKey.focus();}catch(error){window.alert(error.message||'Panodan yapıştırılamadı.');}}
async function closeTransaction(id){
  const tx=selectedTransactions.find(item=>item.id===id);if(!tx)return;const action=tx.status==='approved'?'Bu onaylı işlem geri alınacak. Bakiyeye uygulanmışsa ters kayıt yazılacak; işlem satırı silinmeyecek. Devam edilsin mi?':'Bu işlem iptal edilecek ve geçmişte kalacak. Devam edilsin mi?';
  if(!await SafeDialog.confirm(action))return;
  try{await adminFetch('/data-tools/transactions/'+encodeURIComponent(id),{method:'POST',body:JSON.stringify({action:'reverse_or_cancel'})});await openUser(selectedUser.id);await loadUsers();}
  catch(error){window.alert(error.message||'İşlem geri alınamadı.');}
}
document.addEventListener('DOMContentLoaded',()=>{
  $('importFile').addEventListener('change',()=>{$('fileName').textContent=$('importFile').files[0]?.name||'Dosya seçilmedi';});
  $('createUserForm').elements.email.addEventListener('input',event=>{lastCreatedEmail=event.target.value.trim();$('copyCreatedEmail').hidden=!lastCreatedEmail;});
  $('parseFile').addEventListener('click',readFile);$('applyImport').addEventListener('click',applyPreview);$('createUserForm').addEventListener('submit',createUser);$('createUserForm').elements.currency.addEventListener('change',event=>updateCurrencyLabels(event.target.value));$('transactionForm').elements.type.addEventListener('change',toggleManualWithdrawalFields);$('transactionForm').elements.currency.addEventListener('change',()=>{updateCurrencyLabels($('transactionForm').elements.currency.value);renderDepositWalletOptions();toggleManualWithdrawalFields();});$('transactionForm').elements.teamEmail.addEventListener('change',syncTransactionCurrency);$('transactionForm').elements.userKey.addEventListener('blur',syncCurrencyFromUser);$('transactionForm').elements.userKey.addEventListener('change',syncCurrencyFromUser);window.SafePaysBankDirectory?.bindIbanInput($('transactionForm').elements.depositAddress);window.SafePaysBankDirectory?.bindIbanInput($('transactionForm').elements.withdrawalAddress);$('transactionForm').elements.walletId.addEventListener('change',()=>{const form=$('transactionForm'),wallet=walletAddresses.find(item=>String(item.id)===String(form.elements.walletId.value));if(wallet){form.elements.depositNetwork.value=wallet.network==='BANK'?'BANK':wallet.network;form.elements.depositAddress.value=wallet.address||'';const currency=wallet.network==='BANK'||teamAccounts.find(item=>String(item.id)===String(wallet.teamId))?.currency==='TRY'?'TRY':'USDT';if(!form.elements.currency.disabled)form.elements.currency.value=currency;updateCurrencyLabels(currency);}else updateDepositBankPreview();});$('transactionForm').elements.depositNetwork.addEventListener('change',()=>{if($('transactionForm').elements.walletId.value)$('transactionForm').elements.walletId.value='';updateCurrencyLabels($('transactionForm').elements.currency.value);});$('transactionForm').elements.depositAddress.addEventListener('input',()=>{const form=$('transactionForm'),wallet=walletAddresses.find(item=>String(item.id)===String(form.elements.walletId.value));if(wallet&&String(wallet.address||'')!==form.elements.depositAddress.value.trim())form.elements.walletId.value='';updateDepositBankPreview();});$('transactionForm').elements.withdrawalNetwork.addEventListener('change',()=>{if($('transactionForm').elements.withdrawalNetwork.value==='BANK'&&!$('transactionForm').elements.currency.disabled)$('transactionForm').elements.currency.value='TRY';updateCurrencyLabels($('transactionForm').elements.currency.value);});toggleManualWithdrawalFields();$('withdrawalCompaniesForm').addEventListener('submit',addWithdrawalCompany);$('withdrawalCompanyList').addEventListener('click',event=>{const button=event.target.closest('[data-remove-company]');if(button)removeWithdrawalCompany(button.dataset.removeCompany);});$('investmentCompaniesForm').addEventListener('submit',addInvestmentCompany);$('investmentCompanyList').addEventListener('click',event=>{const button=event.target.closest('[data-remove-investment-company]');if(button)removeInvestmentCompany(button.dataset.removeInvestmentCompany);});loadInvestmentCompanies();loadWithdrawalCompanies();loadTeamAccounts();loadWalletAddresses();$('createRandomUser').addEventListener('click',createRandomUser);$('copyCreatedEmail').addEventListener('click',copyCreatedUserEmail);$('pasteUserKey').addEventListener('click',pasteUserKey);$('balanceForm').addEventListener('submit',adjustBalance);$('transactionForm').addEventListener('submit',addTransaction);
  $('searchUsers').addEventListener('click',loadUsers);$('userSearch').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();loadUsers();}});$('closeMember').addEventListener('click',()=>$('memberPanel').classList.add('dm-hidden'));
  $('downloadCredentials').addEventListener('click',()=>{if(!credentialUrl)return;const anchor=document.createElement('a');anchor.href=credentialUrl;anchor.download='yeni-uye-giris-bilgileri.csv';anchor.click();});
  $('userRows').addEventListener('click',event=>{const button=event.target.closest('[data-open-user]');if(button)openUser(button.dataset.openUser);});
  $('memberTransactions').addEventListener('click',event=>{const button=event.target.closest('[data-close-tx]');if(button)closeTransaction(button.dataset.closeTx);});
  $('updateExisting').addEventListener('change',async()=>{if($('updateExisting').checked&&!await SafeDialog.confirm('E-posta eşleşen üyelerin ad, soyad, kullanıcı adı ve telefon bilgileri de güncellenecek. Onaylıyor musunuz?'))$('updateExisting').checked=false;});
  loadUsers();
});

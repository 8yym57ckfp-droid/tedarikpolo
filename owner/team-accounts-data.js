(()=>{
  const $=id=>document.getElementById(id),target=$('teamAccountContent'),form=$('teamAccountForm');
  if(!target||!form)return;
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const permissionLabels={transactions:'Talepler',reports:'Raporlar',wallets:'Cüzdanlar',support:'Destek'},supportTeamChoices=$('supportTeamChoices'),supportCanApproveDepositIncreases=$('supportCanApproveDepositIncreases');
  const actionBackdrop=$('teamActionBackdrop'),actionTitle=$('teamActionTitle'),actionDescription=$('teamActionDescription'),actionTotp=$('teamActionTotpCode'),actionStatus=$('teamActionStatus'),actionSubmit=$('teamActionSubmit');
  const cashAdjustmentBackdrop=$('teamCashAdjustmentBackdrop'),cashAdjustmentForm=$('teamCashAdjustmentForm'),cashAdjustmentAmount=$('teamCashAdjustmentAmount'),cashAdjustmentCommission=$('teamCashAdjustmentCommission'),cashAdjustmentReason=$('teamCashAdjustmentReason'),cashAdjustmentPreview=$('teamCashAdjustmentPreview'),cashAdjustmentStatus=$('teamCashAdjustmentStatus'),accountTotpBackdrop=$('teamAccountTotpBackdrop'),accountTotpForm=$('teamAccountTotpForm'),accountTotpTitle=$('teamAccountTotpTitle'),accountTotpDescription=$('teamAccountTotpDescription'),accountTotpLabel=$('teamAccountTotpLabel'),accountTotpCode=$('teamAccountTotpCode'),accountTeamTotpLabel=$('teamAccountTeamTotpLabel'),accountTeamTotpCode=$('teamAccountTeamTotpCode'),accountTotpStatus=$('teamAccountTotpStatus'),accountTotpSubmit=$('teamAccountTotpSubmit');
  let accounts=[];
  let pendingTeamAction=null;
  let pendingAccountSave=null;
  let pendingTwoFactorVerification=null;
  let pendingTeamDelete=null;
  let pendingTeamCashAdjustment=null;
  let accountSaveInProgress=false;
  let ownerActionTotpIsRequired=true;
  async function syncOwnerTotpRequirement(){try{if(typeof window.ownerActionTotpRequired==='function')ownerActionTotpIsRequired=await window.ownerActionTotpRequired();}catch(_){ownerActionTotpIsRequired=true;}const actionLabel=actionTotp.closest('label');if(actionLabel)actionLabel.hidden=!ownerActionTotpIsRequired;accountTotpLabel.hidden=!ownerActionTotpIsRequired;accountTotpCode.required=ownerActionTotpIsRequired;}
  async function promptOwnerCode(title='Yönetici doğrulaması'){if(typeof window.promptOwnerActionTotp==='function')return window.promptOwnerActionTotp(title);return SafeDialog.prompt('Yönetici doğrulayıcı uygulamasındaki 6 haneli kodu girin:','',{title,inputMode:'numeric',maxLength:6,autocomplete:'one-time-code'});}
  function permissions(){return {dashboard:true,transactions:$('permTransactions').checked,reports:$('permReports').checked,wallets:$('permWallets').checked,support:$('permSupport').checked};}
  function setPermissions(value={}){$('permTransactions').checked=value.transactions!==false;$('permReports').checked=value.reports!==false;$('permWallets').checked=value.wallets!==false;$('permSupport').checked=value.support!==false;}
  function selectedSupportTeamIds(){return [...(supportTeamChoices?.querySelectorAll('input[type="checkbox"]')||[])].filter(input=>input.checked).map(input=>input.value);}
  function renderSupportTeamChoices(selected=[]){if(!supportTeamChoices)return;const ids=new Set((Array.isArray(selected)?selected:[]).map(String)),teams=accounts.filter(account=>account.accessRole==='team_admin'&&account.active!==false&&!account.deletedAt);supportTeamChoices.innerHTML=teams.length?teams.map(account=>`<label><input type="checkbox" value="${esc(account.id)}" ${ids.has(String(account.id))?'checked':''}><span>${esc(account.displayName||account.id)} <small>${esc(account.email)}</small></span></label>`).join(''):'<div class="empty">Önce en az bir normal admin ekibi oluşturun.</div>';}
  function syncAccessRole(){const support=$('teamAccessRole').value==='support_staff';document.querySelectorAll('[data-team-access-only]').forEach(node=>node.hidden=support);$('supportAccessPanel').hidden=!support;renderSupportTeamChoices(selectedSupportTeamIds());$('teamAccessRoleHelp').textContent=support?'Destek hesabında yalnızca gerekli giriş bilgileri ve ekip atamaları gerekir. KYC veya üye doğrulama bilgileri istenmez.':'Normal ekip hesabı için para birimi, cüzdan, teminat ve işlem izinlerini belirleyin.';}
  $('teamAccessRole').addEventListener('change',syncAccessRole);
  function syncCollateralMode(){const paid=$('teamPaidChecksCapacity').checked,panel=$('teamCollateralSettings'),autoPauseSetting=$('teamCollateralAutoPauseSetting');if(panel)panel.hidden=paid;if(autoPauseSetting)autoPauseSetting.hidden=paid;if(paid)$('teamCollateralAutoPause').checked=false;}
  function controls(){const paid=$('teamPaidChecksCapacity').checked;return {currency:$('teamCurrency').value==='TRY'?'TRY':'USDT',walletLimit:Number($('teamWalletLimit').value||0),collateralTotal:paid?0:(window.SafePaysMoney?.parse($('teamCollateralTotal').value)||0),commissionPercent:Number($('teamCommissionPercent').value||0),collateralPausePercent:paid?0:Number($('teamCollateralPausePercent').value||0),allowSelfDisable:$('teamAllowSelfDisable').checked,allowTeamWalletLimitChanges:$('teamAllowWalletLimitChanges').checked,collateralAutoPause:paid?false:$('teamCollateralAutoPause').checked};}
  function setControls(account={}){$('teamCurrency').value=account.currency==='TRY'?'TRY':'USDT';$('teamWalletLimit').value=Number(account.walletLimit||0);$('teamPaidChecksCapacity').checked=Number(account.collateralTotal||0)<=0;$('teamCollateralTotal').value=Number(account.collateralTotal||0);$('teamCollateralBalance').value=Number(account.collateralExposure||0);$('teamCommissionPercent').value=Number(account.commissionPercent??3);$('teamCollateralPausePercent').value=Number(account.collateralPausePercent??80);$('teamAllowSelfDisable').checked=!!account.allowSelfDisable;$('teamAllowWalletLimitChanges').checked=account.allowTeamWalletLimitChanges!==false;$('teamCollateralAutoPause').checked=!!account.collateralAutoPause;syncCollateralMode();}
  $('teamPaidChecksCapacity').addEventListener('change',syncCollateralMode);
  $('teamCollateralTotal').addEventListener('input',()=>{if((window.SafePaysMoney?.parse($('teamCollateralTotal').value)||0)===0){$('teamPaidChecksCapacity').checked=true;syncCollateralMode();}});
  function syncSaveButton(){const id=$('teamAccountId').value,email=$('teamEmail').value.trim(),name=$('teamDisplayName').value.trim(),password=$('teamPassword').value;const ready=$('teamEmail').validity.valid&&!!name&&(!!id||password.length>=12)&&(!password||password.length>=12);$('saveTeamAccount').classList.toggle('is-ready',ready);}
  function makeTeamTotpSecret(){const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=crypto.getRandomValues(new Uint8Array(20));let bits=0,value=0,out='';for(const byte of bytes){value=(value<<8)|byte;bits+=8;while(bits>=5){out+=alphabet[(value>>(bits-5))&31];bits-=5;}}if(bits)out+=alphabet[(value<<(5-bits))&31];return out;}
  function syncTeamTwoFactorFields(){const enabled=$('teamRequireTwoFactor').checked;$('teamTotpSecretControls').hidden=!enabled;if(!enabled)$('teamTotpSecret').value='';}
  $('teamRequireTwoFactor').addEventListener('change',syncTeamTwoFactorFields);
  $('generateTeamTotpSecret').addEventListener('click',()=>{$('teamTotpSecret').value=makeTeamTotpSecret();$('teamAccountMessage').textContent='Yeni 2FA anahtarı oluşturuldu. Hesabı kaydettiğinizde bu anahtar ekiple paylaşılmaya hazır olacak.';});
  ['teamDisplayName','teamEmail','teamPassword'].forEach(id=>{const field=$(id);field.addEventListener('input',syncSaveButton);field.addEventListener('change',syncSaveButton);});
  function closeAccountTotp(){if(accountSaveInProgress)return;accountTotpBackdrop.hidden=true;pendingAccountSave=null;pendingTwoFactorVerification=null;pendingTeamDelete=null;pendingTeamCashAdjustment=null;accountTotpCode.value='';accountTeamTotpCode.value='';accountTeamTotpLabel.hidden=true;accountTotpStatus.textContent='';accountTotpStatus.className='team-action-dialog-status';accountTotpSubmit.disabled=false;accountTotpSubmit.textContent='Onayla ve kaydet';$('teamAccountTotpCancel').disabled=false;$('saveTeamAccount').disabled=false;}
  $('teamAccountTotpCancel').addEventListener('click',closeAccountTotp);
  accountTotpBackdrop.addEventListener('click',event=>{if(event.target===accountTotpBackdrop)closeAccountTotp();});
  accountTotpBackdrop.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();closeAccountTotp();}});
  accountTotpForm.addEventListener('submit',async event=>{
    event.preventDefault();const ownerCode=accountTotpCode.value.trim();
    if(ownerActionTotpIsRequired&&!/^\d{6}$/.test(ownerCode)){accountTotpStatus.textContent='Yönetici doğrulayıcı uygulamasındaki 6 haneli kodu gir.';accountTotpStatus.classList.add('is-error');accountTotpCode.focus();return;}
    if(pendingTwoFactorVerification&&!/^\d{6}$/.test(accountTeamTotpCode.value.trim())){accountTotpStatus.textContent='Ekip doğrulayıcı uygulamasındaki 6 haneli kodu gir.';accountTotpStatus.classList.add('is-error');accountTeamTotpCode.focus();return;}
    accountTotpSubmit.disabled=true;accountTotpStatus.textContent='Sunucuya kaydediliyor…';accountTotpStatus.className='team-action-dialog-status';
    try{
      if(pendingAccountSave){await pendingAccountSave(ownerCode);closeAccountTotp();return;}
      if(pendingTeamDelete){const id=pendingTeamDelete;const result=await request('/'+encodeURIComponent(id),{action:'delete',ownerTotpCode:ownerCode});await load();$('teamAccountMessage').textContent=result.archived?'Ekip hesabı aktif listeden kaldırıldı ve arşivlendi; işlem geçmişi ile kasa hareketleri korundu.':result.deleted?'Ekip hesabı silindi.':result.message||'Ekip hesabı silme isteği tamamlandı.';$('teamAccountMessage').classList.remove('is-error');$('teamAccountMessage').scrollIntoView({behavior:'smooth',block:'center'});closeAccountTotp();return;}
      if(pendingTeamCashAdjustment){const state=pendingTeamCashAdjustment;await request('/'+encodeURIComponent(state.id),{action:'adjust_cash',amount:state.amount,currency:state.currency,reason:state.reason,applyCommission:state.applyCommission,applyToInvestmentCapacity:state.applyToInvestmentCapacity,ownerTotpCode:ownerCode});await load();const fee=state.applyCommission?` Komisyon: ${state.commissionAmount.toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:4})} ${state.currency} (%${state.commissionPercent}).`:'';$('teamAccountMessage').textContent=`${state.amount>0?'Ekip kasasına':'Ekip kasasından'} ${Math.abs(state.amount).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:4})} ${state.currency} ${state.amount>0?'eklendi':'çıkarıldı'}.${fee} Net kasa etkisi: ${(state.amount-state.commissionAmount).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:4})} ${state.currency}.${state.applyToInvestmentCapacity?` Yatırım/teminat kapasitesi de ${(state.amount-state.commissionAmount)>=0?'artırıldı':'azaltıldı'}: ${(state.amount-state.commissionAmount).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:4})} ${state.currency}.`:''}`;$('teamAccountMessage').classList.remove('is-error');$('teamAccountMessage').scrollIntoView({behavior:'smooth',block:'center'});closeAccountTotp();return;}
      if(pendingTwoFactorVerification){const state=pendingTwoFactorVerification;await request('/'+encodeURIComponent(state.id),{action:'verify_2fa',teamTotpCode:accountTeamTotpCode.value.trim(),ownerTotpCode:ownerCode});await load();$('teamAccountMessage').textContent='Ekip 2FA kodu doğrulandı.';closeAccountTotp();}
    }catch(error){accountTotpStatus.textContent=error.code==='invalid_team_2fa_code'?'Ekip kodu, sunucuda kayıtlı güncel anahtarla eşleşmedi. Ekip doğrulayıcı uygulamasını en son gösterilen anahtarla yeniden kurup yeni kodu deneyin.':error.code==='invalid_2fa_code'?'Yönetici doğrulama kodu hatalı veya süresi dolmuş. Güncel kodu girin.':error.message||'İşlem tamamlanamadı.';accountTotpStatus.classList.add('is-error');accountTotpSubmit.disabled=false;if(error.code==='invalid_team_2fa_code')accountTeamTotpCode.focus();else if(error.code==='invalid_2fa_code')accountTotpCode.focus();}
  });
  function openTwoFactorVerification(id){const account=accounts.find(item=>item.id===id);if(!account)return;pendingTwoFactorVerification={id};accountTotpTitle.textContent='Ekip 2FA doğrulaması';accountTotpDescription.textContent=`${account.email} hesabı için ekip ve Owner doğrulayıcı uygulamalarındaki güncel 6 haneli kodları girin. Kodlar ayrı ayrı kontrol edilir; ekip anahtarı yeni değiştirildiyse yalnızca sayfada en son gösterilen anahtarı kullanın.`;accountTeamTotpLabel.hidden=false;accountTeamTotpCode.value='';accountTotpLabel.firstChild.textContent='Yönetici doğrulama kodu';accountTotpCode.value='';accountTotpStatus.textContent='';accountTotpStatus.className='team-action-dialog-status';accountTotpSubmit.disabled=false;accountTotpSubmit.textContent='Doğrula ve tamamla';accountTotpBackdrop.hidden=false;accountTeamTotpCode.focus();}
  async function request(url,body){
    const response=await fetch('../api/owner/team-accounts'+url,{method:body?'POST':'GET',credentials:'include',cache:'no-store',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
    const data=await response.json().catch(()=>({error:'invalid_response'}));
    const messages={invalid_team_account:'Ekip hesabı bulunamadı. Listeyi yenileyip yeniden deneyin.',invalid_team_aqccount:'Ekip hesabı bulunamadı. Listeyi yenileyip yeniden deneyin.',invalid_2fa_code:'Yönetici doğrulama kodu kabul edilmedi. yönetici hesabındaki doğrulayıcı kodunu süresi dolmadan yeniden girin.',invalid_team_2fa_code:'Ekip doğrulama kodu hatalı. Ekip doğrulayıcı uygulamasındaki güncel kodu kontrol edin.',invalid_team_totp_secret:'2FA anahtarı geçerli Base32 biçiminde değil.',team_email_in_use:'Bu e-posta başka bir ekip hesabında kullanılıyor.',team_account_not_found:'Ekip hesabı bulunamadı veya silinmiş.',team_email_matches_owner:'Ekip hesabı e-postası Owner hesabından farklı olmalı.',team_password_matches_owner:'Ekip hesabı parolası Owner parolasından farklı olmalı.',team_currency_in_use:'Bu ekipte işlem veya atanmış cüzdan bulunduğu için para birimi değiştirilemez.',invalid_team_settings:'Cüzdan sınırı, teminat ve otomatik duraklatma değerlerini kontrol edin.',team_wallet_limits_disabled:'Ekip alt ve üst yatırım limitlerini değiştiremez; Owner iznini kontrol edin.'};
    if(!response.ok){const error=new Error(data.message||messages[data.error]||data.error||'Ekip hesabı işlemi tamamlanamadı.');error.code=data.error;throw error;}
    return data;
  }
  function render(){
    const activeAccounts=accounts.filter(account=>!account.deletedAt),archivedAccounts=accounts.filter(account=>!!account.deletedAt);
    if(!accounts.length){target.className='team-account-state';target.textContent='Henüz ekip hesabı eklenmemiş.';return;}
    target.className='team-account-table-wrap';
    const activeTable=activeAccounts.length?'<table class="team-account-table"><thead><tr><th>Hesap adı</th><th>E-posta</th><th>Birim</th><th>2FA</th><th>Cüzdan</th><th>Teminat kullanımı</th><th>Alınabilecek yatırım</th><th>Kasa bakiyesi</th><th>Komisyon</th><th>Durum</th><th>Zincir kontrolü</th><th>Erişimler</th><th>İşlemler</th></tr></thead><tbody>'+activeAccounts.map(account=>{
      const access=(Object.entries(permissionLabels).filter(([key])=>account.permissions?.[key]).map(([,label])=>`<span>${label}</span>`).join('')||'<span>Yok</span>')+(account.accessRole==='support_staff'?`<span>${(account.permissions?.supportTeamIds||[]).length} atanmış ekip</span><span>${account.permissions?.supportCanApproveDepositIncreases?'Yatırım artışı ikinci onayı açık':'Salt okunur'}</span>`:'');
      const collateralTotal=Number(account.collateralTotal||0),collateralExposure=Number(account.collateralExposure||0),threshold=Number(account.collateralPausePercent||80),commissionPercent=Number(account.commissionPercent??3);
      const currency=account.currency==='TRY'?'TRY':'USDT',unsecured=collateralTotal<=0,paidChecks=Number(account.paidChecks||0),invested=Number(account.investmentsReceived||0)+Number(account.pendingInvestments||0),collateral=unsecured?`<span class="team-account-badge is-warning">Teminatsız</span><small class="team-account-sub">Ödenen çek: ${paidChecks.toLocaleString('tr-TR')} ${currency}</small><small class="team-account-sub">Yatırım kullanımı: ${invested.toLocaleString('tr-TR')} ${currency}</small>`:`<b>${collateralExposure.toLocaleString('tr-TR')} / ${collateralTotal.toLocaleString('tr-TR')} ${currency}</b><small class="team-account-sub">Kalan teminat: ${Number(account.collateralAvailable||0).toLocaleString('tr-TR')} ${currency}</small>`,capacityAvailable=unsecured?Number(account.investmentCapacityAvailable||0):Number(account.collateralAvailable||0);
      const twoFactor=account.twoFactorEnabled?'Açık':account.twoFactorSetupPending?'Kurulum bekliyor':'Kapalı';
      const accepting=account.acceptingDeposits===undefined?account.active&&!account.depositsPaused&&!account.collateralPaused:!!account.acceptingDeposits;
      const chainRequired=account.requireChainVerification!==false;
      const stateLabel=accepting?'Yatırım aktif':account.collateralPaused?'Teminat eşiği':account.investmentCapacityPaused?'Yatırım kapasitesi doldu':account.depositsPaused?'Yatırım duraklatıldı':'Yönetici duraklattı';
      return `<tr><td class="team-account-name">${esc(account.displayName||account.id)}<small class="team-account-sub">${esc(account.id)}</small></td><td class="team-account-email">${esc(account.email)}</td><td class="team-status-cell"><span class="team-account-badge">${currency}</span></td><td class="team-status-cell">${twoFactor}</td><td class="team-status-cell">${Number(account.walletLimit||0)||'Sınırsız'}</td><td>${collateral}${account.collateralAutoPause?`<small class="team-account-sub">Otomatik durma eşiği: %${threshold}</small>`:''}${account.collateralPaused?'<small class="team-account-sub is-error">Yatırım duraklatıldı</small>':''}</td><td class="team-status-cell"><b>${capacityAvailable.toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:4})} ${currency}</b></td><td class="team-cash-cell"><b>${Number(account.cashBalance||0).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:4})} ${currency}</b><button class="team-row-action" type="button" title="Yönetici doğrulaması ve açıklamayla ekip kasasına tutar ekle veya çıkar." onclick="adjustTeamCash('${esc(account.id)}')">Kasayı düzenle</button></td><td class="team-status-cell"><b>%${commissionPercent.toLocaleString('tr-TR',{maximumFractionDigits:2})}</b></td><td class="team-status-cell"><span class="team-account-badge ${accepting?'':'is-error'}">${stateLabel}</span></td><td class="team-chain-setting"><span class="team-account-badge ${chainRequired?'':'is-off'}">${chainRequired?'Zorunlu':'Kapalı'}</span><button class="team-row-action ${chainRequired?'danger':''}" type="button" onclick="toggleTeamChainVerification('${esc(account.id)}')">${chainRequired?'Doğrulamayı kapat':'Doğrulamayı aç'}</button></td><td><div class="team-account-permission-list">${access}</div></td><td class="team-account-actions-cell"><div class="team-account-actions-grid"><button class="team-row-action" type="button" onclick="editTeamAccount('${esc(account.id)}')">Düzenle</button><button class="team-row-action ${accepting?'danger':''}" type="button" onclick="toggleTeamAccount('${esc(account.id)}')">${accepting?'Yatırımı durdur':'Yatırımı aç'}</button><button class="team-row-action" type="button" onclick="toggleTeamTwoFactor('${esc(account.id)}')">${account.twoFactorEnabled?'2FA kapat':account.twoFactorSetupPending?'2FA doğrula':'2FA kur'}</button><button class="team-row-action" type="button" onclick="rotateTeamTwoFactor('${esc(account.id)}')">2FA kodunu değiştir</button><button class="team-row-action danger" type="button" onclick="deleteTeamAccount('${esc(account.id)}')">Sil</button></div></td></tr>`;
    }).join('')+'</tbody></table>':'<div class="team-account-state">Aktif ekip hesabı yok.</div>';
    const archive=archivedAccounts.length?`<details class="team-archive-list"><summary>Arşivlenen ekipler (${archivedAccounts.length})</summary><div>${archivedAccounts.map(account=>`<article><span><b>${esc(account.displayName||account.id)}</b><small>${esc(account.email)} · ${account.deletedAt?new Date(account.deletedAt).toLocaleString('tr-TR'):''}</small></span><button class="team-row-action" type="button" onclick="restoreTeamAccount('${esc(account.id)}')">Geri yükle</button></article>`).join('')}</div></details>`:'';
    target.innerHTML=activeTable+archive;
  }
  async function load(){
    target.textContent='Ekip hesapları yükleniyor…';
    try{await syncOwnerTotpRequirement();const data=await request('',null);accounts=Array.isArray(data.accounts)?data.accounts:[];renderSupportTeamChoices(selectedSupportTeamIds());render();}
    catch(error){target.textContent=error.message||'Ekip hesapları alınamadı.';}
  }
  function closeTeamAction(){actionBackdrop.hidden=true;pendingTeamAction=null;actionTotp.value='';actionStatus.textContent='';actionStatus.className='team-action-dialog-status';}
  function openTeamAction(id,active){
    const account=accounts.find(item=>item.id===id);if(!account)return;
    pendingTeamAction={id,active};actionTotp.value='';actionStatus.textContent='';actionStatus.className='team-action-dialog-status';
    actionTitle.textContent=active?'Yatırım alımını aç':'Yatırım alımını durdur';
    actionDescription.textContent=`${account.email} hesabında yatırım alımı ${active?'açılacak':'durdurulacak'}. Ekip hesabı giriş yapmaya ve çekim ödemeye devam eder.${ownerActionTotpIsRequired?' Yönetici doğrulama kodunu girip kaydet.':''}`;
    actionSubmit.textContent=active?'Yatırımı aç':'Yatırımı durdur';actionBackdrop.hidden=false;if(ownerActionTotpIsRequired)actionTotp.focus();
  }
  function openTeamLimitAction(id,enabled){const account=accounts.find(item=>item.id===id);if(!account)return;pendingTeamAction={id,limitPermission:enabled};actionTotp.value='';actionStatus.textContent='';actionStatus.className='team-action-dialog-status';actionTitle.textContent=enabled?'Ekip limit değiştirme yetkisini aç':'Ekip limit değiştirme yetkisini kapat';actionDescription.textContent=enabled?`${account.email} ekibi kendi cüzdanlarındaki alt ve üst yatırım limitlerini değiştirebilir.`:`${account.email} ekibi cüzdan alt ve üst yatırım limitlerini değiştiremez. yönetici cüzdan düzenlemeye devam eder.`;actionSubmit.textContent=enabled?'Limit yetkisini aç':'Limit yetkisini kapat';actionBackdrop.hidden=false;actionTotp.focus();}
  window.toggleTeamWalletLimit=id=>{const account=accounts.find(item=>item.id===id);if(account)openTeamLimitAction(id,account.allowTeamWalletLimitChanges===false);};
  function openTeamChainAction(id,requireChainVerification){
    const account=accounts.find(item=>item.id===id);if(!account)return;
    pendingTeamAction={id,requireChainVerification};actionTotp.value='';actionStatus.textContent='';actionStatus.className='team-action-dialog-status';
    actionTitle.textContent=requireChainVerification?'Zincir doğrulamasını aç':'Zincir doğrulamasını kapat';
    actionDescription.textContent=requireChainVerification?`${account.email} ekibinin yatırım ve çekim onaylarında blokzincir doğrulaması yeniden zorunlu olacak.`:`${account.email} ekibinin işlemleri blokzincirde doğrulanmadan onaylanabilecek. Bu ayar yalnızca bu ekibe uygulanır ve işlem audit kaydına yazılır.`;
    actionSubmit.textContent=requireChainVerification?'Doğrulamayı aç':'Doğrulamayı kapat';actionBackdrop.hidden=false;actionTotp.focus();
  }
  $('teamActionCancel').addEventListener('click',closeTeamAction);
  actionBackdrop.addEventListener('click',event=>{if(event.target===actionBackdrop)closeTeamAction();});
  actionBackdrop.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();closeTeamAction();}else if(event.key==='Enter'&&event.target===actionTotp){event.preventDefault();actionSubmit.click();}});
  actionSubmit.addEventListener('click',async()=>{
    if(!pendingTeamAction)return;
    const ownerTotpCode=actionTotp.value.trim();if(ownerActionTotpIsRequired&&!/^\d{6}$/.test(ownerTotpCode)){actionStatus.textContent='6 haneli Yönetici doğrulama kodunu gir.';actionStatus.classList.add('is-error');actionTotp.focus();return;}
    const {id,active,requireChainVerification,limitPermission}=pendingTeamAction;actionSubmit.disabled=true;actionStatus.textContent='Sunucuya kaydediliyor…';actionStatus.className='team-action-dialog-status';
    try{
      if(limitPermission!==undefined){await request('/'+encodeURIComponent(id),{action:'set_wallet_limit_permission',enabled:limitPermission,ownerTotpCode});await load();$('teamAccountMessage').textContent=limitPermission?'Ekip alt/üst yatırım limitlerini değiştirebilir.':'Ekip alt/üst yatırım limitlerini değiştirme yetkisi kapatıldı.';closeTeamAction();return;}
      if(requireChainVerification!==undefined){
        await request('/'+encodeURIComponent(id),{action:'set_chain_verification',enabled:requireChainVerification,ownerTotpCode});
        await load();$('teamAccountMessage').textContent=requireChainVerification?'Ekip için blokzincir doğrulaması açıldı.':'Ekip için blokzincir doğrulaması kapatıldı; onaylar audit kaydına işlenir.';closeTeamAction();return;
      }
      const result=await request('/'+encodeURIComponent(id),{action:'update',active,ownerTotpCode});
      if(result.account){accounts=accounts.map(item=>item.id===id?result.account:item);render();}
      await load();
      const updated=accounts.find(item=>item.id===id),accepting=updated?.acceptingDeposits===undefined?updated?.active&&!updated?.depositsPaused&&!updated?.collateralPaused:!!updated?.acceptingDeposits;
      if(active&&!accepting){
        if(updated?.collateralPaused){const threshold=Number(updated.collateralTotal||0)*Number(updated.collateralPausePercent||80)/100;actionStatus.textContent=`Yönetici isteği kaydedildi; ancak teminat eşiği nedeniyle yatırım kapalı. Kullanım ${Number(updated.collateralExposure||0).toLocaleString('tr-TR')} / ${threshold.toLocaleString('tr-TR')} USDT. Çekim ödemesi sonrası yeniden açılır.`;}
        else actionStatus.textContent='Sunucu yatırımı hâlâ pasif bildiriyor. Durum kaydedilemedi; tekrar dene veya yönetici kaydını kontrol et.';
        actionStatus.classList.add('is-error');return;
      }
      $('teamAccountMessage').textContent=active?'Yatırım alımı açıldı; ekip paneli güncel durumu birkaç saniye içinde yeniler.':'Yeni yatırım alımı durduruldu; ekip hesabı ve çekim işlemleri açık kalır.';
      closeTeamAction();
    }catch(error){actionStatus.textContent=error.message||'İşlem kaydedilemedi. Tekrar dene.';actionStatus.classList.add('is-error');}
    finally{actionSubmit.disabled=false;}
  });
  function resetForm({keepSetup=false}={}){
    $('teamAccountId').value='';$('teamDisplayName').value='';$('teamEmail').value='';$('teamPassword').value='';$('teamEmail').readOnly=false;$('teamAccessRole').disabled=false;$('teamAccessRole').value='team_admin';renderSupportTeamChoices([]);supportCanApproveDepositIncreases.checked=false;syncAccessRole();
    $('teamTwoFactorSetting').hidden=false;$('teamRequireTwoFactor').checked=false;$('teamTotpSecret').value='';$('teamTotpSecret').disabled=false;syncTeamTwoFactorFields();$('teamCurrency').value='USDT';$('teamCurrency').disabled=false;if(!keepSetup)$('teamTwoFactorSetupPanel').hidden=true;$('teamTwoFactorCopyMessage').textContent='';
    $('saveTeamAccount').textContent='Ekip hesabı ekle';$('cancelTeamEdit').hidden=true;setPermissions({});setControls({});$('teamAccountMessage').textContent='';$('teamAccountMessage').classList.remove('is-error');syncSaveButton();
  }
  const createPanel=$('teamCreatePanel'),createPanelButton=$('openTeamCreateForm');
  function setCreatePanel(open){if(!createPanel||!createPanelButton)return;createPanel.hidden=!open;createPanelButton.hidden=open;createPanelButton.setAttribute('aria-expanded',String(open));if(open){form.querySelector('input:not([type=\"hidden\"]):not([disabled])')?.focus();form.scrollIntoView({behavior:'smooth',block:'center'});}}
  createPanelButton?.addEventListener('click',()=>setCreatePanel(true));
  $('closeTeamCreateForm')?.addEventListener('click',()=>{resetForm();setCreatePanel(false);});
  window.editTeamAccount=id=>{
    const account=accounts.find(item=>item.id===id);if(!account)return;
    $('teamAccountId').value=account.id;$('teamDisplayName').value=account.displayName||account.id;$('teamEmail').value=account.email;$('teamPassword').value='';$('teamEmail').readOnly=false;$('teamAccessRole').value=account.accessRole||'team_admin';$('teamAccessRole').disabled=true;renderSupportTeamChoices(account.permissions?.supportTeamIds||[]);supportCanApproveDepositIncreases.checked=account.permissions?.supportCanApproveDepositIncreases===true;syncAccessRole();$('teamTwoFactorSetting').hidden=true;$('teamRequireTwoFactor').checked=false;$('teamTotpSecret').value='';$('teamTotpSecret').disabled=false;$('teamCurrency').value=account.currency==='TRY'?'TRY':'USDT';$('teamCurrency').disabled=true;$('teamTwoFactorSetupPanel').hidden=true;
    setPermissions(account.permissions);setControls(account);$('saveTeamAccount').textContent='Değişiklikleri kaydet';$('cancelTeamEdit').hidden=false;syncSaveButton();
    setCreatePanel(true);$('teamAccountMessage').textContent='Parolayı değiştirmeyeceksen boş bırak.';form.scrollIntoView({behavior:'smooth',block:'center'});
  };
  function parseTeamCashAmount(value){let raw=String(value||'').trim().replace(/[\s\u00a0]/g,'');const suffix=raw.match(/([kKmM])$/);if(suffix)raw=raw.slice(0,-1);if(raw.includes(',')&&raw.includes('.'))raw=raw.lastIndexOf(',')>raw.lastIndexOf('.')?raw.replace(/\./g,'').replace(',','.'):raw.replace(/,/g,'');else if(raw.includes(',')){const parts=raw.split(',');raw=parts.length>1&&parts.at(-1).length===3?parts.join(''):raw.replace(',','.');}else if(/^[+-]?\d{1,3}(?:\.\d{3})+$/.test(raw))raw=raw.replace(/\./g,'');const result=Number(raw)*(suffix?(suffix[1].toLowerCase()==='k'?1000:1000000):1);return Number.isFinite(result)?result:null;}
  function cashMoney(value,currency){return Number(value||0).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:currency==='TRY'?2:4})+' '+currency;}
  const cashAdjustmentCapacity=$('teamCashAdjustmentCapacity');
  function syncCashAdjustmentPreview(){const account=accounts.find(item=>item.id===pendingTeamCashAdjustment?.id);if(!account||!cashAdjustmentPreview)return;const value=parseTeamCashAmount(cashAdjustmentAmount.value);if(value===null||value===0){cashAdjustmentPreview.textContent='Hareket tutarını girin.';return;}const rate=Number(account.commissionPercent??0),fee=cashAdjustmentCommission.checked?Number((Math.abs(value)*rate/100).toFixed(account.currency==='TRY'?2:8)):0,net=value-fee,capacity=cashAdjustmentCapacity?.checked?` · Yatırım/teminat kapasitesine yansıma: ${cashMoney(net,account.currency)}`:'';cashAdjustmentPreview.textContent=`Tutar: ${cashMoney(value,account.currency)} · Komisyon: ${cashMoney(fee,account.currency)} (%${cashAdjustmentCommission.checked?rate:0}) · Net kasa etkisi: ${cashMoney(net,account.currency)}${capacity}`;}
  cashAdjustmentAmount.addEventListener('input',syncCashAdjustmentPreview);cashAdjustmentCommission.addEventListener('change',syncCashAdjustmentPreview);cashAdjustmentCapacity?.addEventListener('change',syncCashAdjustmentPreview);
  $('teamCashAdjustmentCancel').addEventListener('click',()=>{cashAdjustmentBackdrop.hidden=true;pendingTeamCashAdjustment=null;});
  cashAdjustmentBackdrop.addEventListener('click',event=>{if(event.target===cashAdjustmentBackdrop){cashAdjustmentBackdrop.hidden=true;pendingTeamCashAdjustment=null;}});
  cashAdjustmentForm.addEventListener('submit',event=>{event.preventDefault();const amount=parseTeamCashAmount(cashAdjustmentAmount.value),reason=String(cashAdjustmentReason.value||'').trim(),account=accounts.find(item=>item.id===pendingTeamCashAdjustment?.id);if(!account)return;if(amount===null||amount===0){cashAdjustmentStatus.textContent='Geçerli ve sıfırdan farklı tutar girin. Örnek: 80.000,00 veya -5k.';cashAdjustmentStatus.classList.add('is-error');cashAdjustmentAmount.focus();return;}if(Math.abs(amount)>1e15){cashAdjustmentStatus.textContent='Tutar izin verilen sınırı aşıyor.';cashAdjustmentStatus.classList.add('is-error');return;}if(reason.length<4){cashAdjustmentStatus.textContent='Ekip mutabakatında görünecek açıklama en az 4 karakter olmalı.';cashAdjustmentStatus.classList.add('is-error');cashAdjustmentReason.focus();return;}const applyCommission=cashAdjustmentCommission.checked,applyToInvestmentCapacity=!!cashAdjustmentCapacity?.checked,commissionPercent=applyCommission?Number(account.commissionPercent??0):0,commissionAmount=applyCommission?Number((Math.abs(amount)*commissionPercent/100).toFixed(account.currency==='TRY'?2:8)):0,net=amount-commissionAmount;pendingTeamCashAdjustment={id:account.id,amount,currency:account.currency==='TRY'?'TRY':'USDT',reason,applyCommission,applyToInvestmentCapacity,commissionAmount,commissionPercent};cashAdjustmentBackdrop.hidden=true;pendingAccountSave=null;pendingTwoFactorVerification=null;pendingTeamDelete=null;accountTeamTotpLabel.hidden=true;accountTotpTitle.textContent='Kasa hareketini onayla';accountTotpDescription.textContent=`${account.displayName||account.email}: ${cashMoney(amount,account.currency)} hareket. Komisyon ${cashMoney(commissionAmount,account.currency)} (%${commissionPercent}); net kasa etkisi ${cashMoney(net,account.currency)}.${applyToInvestmentCapacity?` Yatırım/teminat kapasitesi de ${net>=0?'artırılacak':'azaltılacak'}: ${cashMoney(net,account.currency)}.`:''} Ekip mutabakatında açıklama da görünür.${ownerActionTotpIsRequired?' Yönetici doğrulama kodu gerekir.':''}`;accountTotpLabel.firstChild.textContent='Yönetici doğrulama kodu';accountTotpCode.value='';accountTotpStatus.textContent='';accountTotpStatus.className='team-action-dialog-status';accountTotpSubmit.textContent='Kasa hareketini kaydet';accountTotpSubmit.disabled=false;accountTotpBackdrop.hidden=false;if(ownerActionTotpIsRequired)accountTotpCode.focus();else accountTotpForm.requestSubmit();});
  window.adjustTeamCash=async id=>{const account=accounts.find(item=>item.id===id);if(!account)return;pendingTeamCashAdjustment={id};cashAdjustmentAmount.value='';cashAdjustmentReason.value='';cashAdjustmentCommission.checked=false;if(cashAdjustmentCapacity)cashAdjustmentCapacity.checked=false;cashAdjustmentCommission.disabled=Number(account.commissionPercent||0)<=0;$('teamCashCommissionLabel').textContent=`Komisyon oranı: %${Number(account.commissionPercent??0).toLocaleString('tr-TR',{maximumFractionDigits:2})}. Seçilirse bu tutar ayrıca kasadan düşülür.`;cashAdjustmentStatus.textContent='';cashAdjustmentStatus.className='team-action-dialog-status';cashAdjustmentPreview.textContent='Hareket tutarını girin.';cashAdjustmentBackdrop.hidden=false;cashAdjustmentAmount.focus();};
  window.toggleTeamAccount=async id=>{
    const account=accounts.find(item=>item.id===id);if(!account)return;
    const accepting=account.acceptingDeposits===undefined?account.active&&!account.depositsPaused&&!account.collateralPaused:!!account.acceptingDeposits;openTeamAction(id,!accepting);
  };
  window.deleteTeamAccount=async id=>{
    const account=accounts.find(item=>item.id===id);if(!account)return;
    if(!await SafeDialog.confirm(`${account.email} ekip hesabını kaldırmak istiyor musunuz? Bağlı geçmişi olan ekip arşivlenir; işlem ve kasa kayıtları korunur.`))return;
    pendingTeamDelete=id;pendingAccountSave=null;pendingTwoFactorVerification=null;accountTeamTotpLabel.hidden=true;accountTotpTitle.textContent='Ekip hesabını kaldır';accountTotpDescription.textContent=`${account.email} aktif listeden kaldırılacak. Geçmişi varsa arşivlenir ve daha sonra geri yüklenebilir.`;accountTotpLabel.firstChild.textContent='Yönetici doğrulama kodu';accountTotpCode.value='';accountTotpStatus.textContent='';accountTotpStatus.className='team-action-dialog-status';accountTotpSubmit.textContent='Ekip hesabını kaldır';accountTotpSubmit.disabled=false;accountTotpBackdrop.hidden=false;if(ownerActionTotpIsRequired)accountTotpCode.focus();
  };
  window.restoreTeamAccount=async id=>{const account=accounts.find(item=>item.id===id);if(!account?.deletedAt)return;if(!await SafeDialog.confirm(`${account.displayName||account.email} hesabı aktif ekiplere geri yüklensin mi? Yatırım yönlendirmesi duraklatılmış kalacak.`))return;try{const ownerTotpCode=ownerActionTotpIsRequired?await promptOwnerCode('Arşivdeki ekibi geri yükle'):'';if(ownerActionTotpIsRequired&&!/^\d{6}$/.test(String(ownerTotpCode||'')))return;await request('/'+encodeURIComponent(id),{action:'restore',ownerTotpCode});await load();$('teamAccountMessage').textContent='Ekip hesabı geri yüklendi. Yatırım yönlendirmesi kapalı durumda; gerektiğinde ayrıca açabilirsiniz.';$('teamAccountMessage').classList.remove('is-error');}catch(error){$('teamAccountMessage').textContent=error.message||'Ekip hesabı geri yüklenemedi.';$('teamAccountMessage').classList.add('is-error');}};
  window.toggleTeamChainVerification=async id=>{
    const account=accounts.find(item=>item.id===id);if(!account)return;
    openTeamChainAction(id,account.requireChainVerification===false);
  };
  window.toggleTeamTwoFactor=async id=>{
    const account=accounts.find(item=>item.id===id);if(!account)return;
    if(account.twoFactorEnabled){
      if(!await SafeDialog.confirm(`${account.email} hesabında 2FA kapatılsın mı?`))return;
      const ownerTotpCode=await promptOwnerCode();if(ownerTotpCode===null)return;
      try{await request('/'+encodeURIComponent(id),{action:'disable_2fa',ownerTotpCode});await load();}
      catch(error){alert(error.message||'2FA kapatılamadı.');}
      return;
    }
    if(account.twoFactorSetupPending){openTwoFactorVerification(id);return;}
    const ownerTotpCode=await promptOwnerCode();if(ownerTotpCode===null)return;
    try{
      const setup=await request('/'+encodeURIComponent(id),{action:'begin_2fa',ownerTotpCode});
      showTwoFactorSetup(setup);window.alert('Yeni 2FA anahtarı sayfadaki “Ekip için 2FA anahtarı hazır” bölümünde gösteriliyor. Önce ekip doğrulayıcı uygulamasına ekleyin.');
      const teamTotpCode=await SafeDialog.prompt('Ekip doğrulayıcı uygulamasındaki güncel 6 haneli kodu girin:','',{title:'Ekip 2FA doğrulaması',inputMode:'numeric',maxLength:6,autocomplete:'one-time-code'});if(!teamTotpCode)return;
      const confirmOwnerCode=await promptOwnerCode('Yönetici doğrulaması');if(confirmOwnerCode===null)return;
      await request('/'+encodeURIComponent(id),{action:'verify_2fa',teamTotpCode,ownerTotpCode:confirmOwnerCode});await load();
    }catch(error){alert(error.message||'2FA kurulamadı.');}
  };
  window.rotateTeamTwoFactor=async id=>{
    const account=accounts.find(item=>item.id===id);if(!account)return;
    if(!await SafeDialog.confirm(`${account.email} hesabının mevcut 2FA anahtarı hemen geçersiz kılınacak. Yeni anahtarı ekiple paylaşana ve ekip kodunu doğrulayana kadar ekip giriş yapamaz. Devam edilsin mi?`))return;
    const ownerTotpCode=await promptOwnerCode('Ekip 2FA kodunu değiştir');if(ownerTotpCode===null)return;
    try{
      const setup=await request('/'+encodeURIComponent(id),{action:'begin_2fa',ownerTotpCode});
      showTwoFactorSetup(setup);await load();
      $('teamTwoFactorSetupPanel').scrollIntoView({behavior:'smooth',block:'center'});
      $('teamAccountMessage').textContent=`${account.email} için yeni 2FA anahtarı oluşturuldu. Ekip yeni anahtarı uygulamaya ekledikten sonra “2FA doğrula” düğmesiyle kodu etkinleştirin.`;
      $('teamAccountMessage').classList.remove('is-error');
    }catch(error){alert(error.message||'Ekip 2FA anahtarı değiştirilemedi.');}
  };
  $('cancelTeamEdit').addEventListener('click',()=>{resetForm();setCreatePanel(false);});
  function showTwoFactorSetup(setup){
    if(!setup?.secret)return;
    $('teamTwoFactorSecretValue').textContent=setup.secret;
    $('openTeamTwoFactorSetup').href=setup.otpauthUrl||'#';
    $('teamTwoFactorSetupPanel').hidden=false;
  }
  async function copyTwoFactorValue(value){
    if(!value)return;
    try{await navigator.clipboard.writeText(value);}
    catch(_){const field=document.createElement('textarea');field.value=value;field.style.position='fixed';field.style.opacity='0';document.body.appendChild(field);field.select();document.execCommand('copy');field.remove();}
    $('teamTwoFactorCopyMessage').textContent='Kopyalandı. Anahtarı güvenli bir kanaldan ekiple paylaş.';
  }
  $('copyTeamTwoFactorSecret').addEventListener('click',()=>copyTwoFactorValue($('teamTwoFactorSecretValue').textContent));
  $('copyTeamTwoFactorUri').addEventListener('click',()=>copyTwoFactorValue($('openTeamTwoFactorSetup').href));
  form.addEventListener('submit',async event=>{
    event.preventDefault();const id=$('teamAccountId').value,email=$('teamEmail').value.trim(),displayName=$('teamDisplayName').value.trim(),password=$('teamPassword').value;
    if(!displayName||displayName.length>80){$('teamAccountMessage').textContent='Ekip adı 1–80 karakter olmalı.';return;}
    if(!id&&password.length<12){$('teamAccountMessage').textContent='Yeni hesap parolası en az 12 karakter olmalı.';return;}
    if(!form.reportValidity())return;
    pendingAccountSave=async ownerTotpCode=>{
      let newTotpSecret=$('teamRequireTwoFactor').checked?$('teamTotpSecret').value.trim():'';if(!id&&$('teamRequireTwoFactor').checked&&!newTotpSecret){newTotpSecret=makeTeamTotpSecret();$('teamTotpSecret').value=newTotpSecret;}const accessRole=$('teamAccessRole').value,isSupport=accessRole==='support_staff',payload={email,displayName,accessRole,permissions:permissions(),ownerTotpCode,...controls(),...(isSupport?{supportTeamIds:selectedSupportTeamIds(),supportCanApproveDepositIncreases:supportCanApproveDepositIncreases.checked}:{})};if(password)payload.password=password;if(newTotpSecret)payload.totpSecret=newTotpSecret;
      const saveLabel=$('saveTeamAccount').textContent;accountSaveInProgress=true;$('saveTeamAccount').disabled=true;$('saveTeamAccount').textContent='Kaydediliyor…';$('teamAccountTotpSubmit').disabled=true;$('teamAccountTotpCancel').disabled=true;$('teamAccountMessage').classList.remove('is-error');$('teamAccountMessage').textContent='Kaydediliyor…';
      try{
        let resultMessage='Ekip hesabı kaydedildi.';
        if(id){const result=await request('/'+encodeURIComponent(id),{action:'update',...payload});if(result.twoFactorSetup){showTwoFactorSetup(result.twoFactorSetup);resultMessage='Ekip hesabı kaydedildi. Yeni 2FA anahtarı aşağıda gösteriliyor; ekip hesabı yeni kodla doğrulanana kadar giriş yapamaz.';}}
        else{
          const result=await request('',payload),setup=result.twoFactorSetup;showTwoFactorSetup(setup);
          if(setup)resultMessage='Hesap oluşturuldu. 2FA anahtarı aşağıda hazır; ekibe paylaşıp listeden “2FA doğrula” ile kurulumu tamamlayın. Doğrulanana kadar giriş kapalı.';else resultMessage='Hesap oluşturuldu. 2FA kapalı; ekip e-posta ve parolayla giriş yapabilir.';
        }
        resetForm({keepSetup:!id||!!newTotpSecret});$('teamAccountMessage').textContent=resultMessage;await load();
      }finally{accountSaveInProgress=false;if($('saveTeamAccount').textContent==='Kaydediliyor…')$('saveTeamAccount').textContent=saveLabel;$('saveTeamAccount').disabled=false;$('teamAccountTotpSubmit').disabled=false;$('teamAccountTotpCancel').disabled=false;}
    };
    accountTotpCode.value='';accountTotpStatus.textContent='';accountTotpStatus.className='team-action-dialog-status';accountTotpBackdrop.hidden=false;accountTotpCode.focus();
  });
  syncSaveButton();
  load();
})();

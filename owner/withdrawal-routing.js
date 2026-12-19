(() => {
  const params = new URLSearchParams(location.search);
  if (params.get('type') !== 'withdrawal' || params.has('testRunId')) return;

  const byId = id => document.getElementById(id);
  const panel = byId('withdrawalRouting');
  const form = byId('withdrawalRuleForm');
  const currency = {value:'TRY',addEventListener(){}};
  const recipient = byId('routingRecipient');
  const minimum = byId('routingMinimum');
  const fields = byId('routingFields');
  const feedback = byId('routingFeedback');
  const endpoint = unit => '/withdrawal-routing?currency=' + encodeURIComponent(unit);
  const syncMinimum = () => { minimum.disabled = recipient.value === 'pool'; };
  let version = 0;

  async function load() {
    const current = ++version;
    fields.disabled = true;
    feedback.textContent = 'Yönlendirme ayarı yükleniyor…';
    try {
      const {rule, recipients} = await adminFetch(endpoint(currency.value));
      if (current !== version) return;
      recipient.replaceChildren(new Option('Ortak çekim havuzu', 'pool'));
      for (const account of recipients) recipient.add(new Option(account.name, account.id));
      if (rule && !recipients.some(account => account.id === rule.supportId)) {
        const missing = new Option('Alıcı etkin değil · yeni destek hesabı seçin', rule.supportId);
        missing.disabled = true;
        recipient.add(missing);
      }
      recipient.value = rule?.supportId || 'pool';
      minimum.value = rule?.minimum ?? '';
      syncMinimum();
      fields.disabled = false;
      feedback.textContent = recipients.length ? '' : 'Bu para biriminde ödeme ekibi atanmış etkin bir destek hesabı bulunmuyor.';
    } catch (error) {
      if (current === version) feedback.textContent = error.message || 'Ayar yüklenemedi.';
    }
  }

  recipient.addEventListener('change', syncMinimum);
  currency.addEventListener('change', load);
  panel.addEventListener('toggle', () => { if (panel.open) load(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const enabled = recipient.value !== 'pool';
    const payload = {enabled, supportId: enabled ? recipient.value : null, minimum: enabled ? minimum.valueAsNumber : null};
    const unit = currency.value;
    fields.disabled = currency.disabled = true;
    try {
      const code = await window.promptOwnerActionTotp('Çekim yönlendirmesini kaydet');
      if (code === null) return;
      await adminFetch(endpoint(unit), {method:'POST', body:JSON.stringify({...payload, ownerTotpCode:code})});
      feedback.textContent = unit + ' çekimleri için yönlendirme kaydedildi.';
    } catch (error) {
      feedback.textContent = error.message || 'Ayar kaydedilemedi.';
    } finally {
      fields.disabled = currency.disabled = false;
    }
  });
  panel.hidden = false;
})();

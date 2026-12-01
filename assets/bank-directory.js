(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SafePaysBankDirectory = api;
})(typeof window !== 'undefined' ? window : null, function () {
  // TCMB EFT participant codes are four digits; the Turkish IBAN bank segment is five digits.
  const banks = {
    '00001': { name: 'Türkiye Cumhuriyet Merkez Bankası', slug: null },
    '00004': { name: 'İller Bankası', slug: null },
    '00010': { name: 'Ziraat Bankası', slug: 'ziraat' },
    '00012': { name: 'Halkbank', slug: 'halkbank' },
    '00014': { name: 'Türkiye Sınai Kalkınma Bankası', slug: null },
    '00015': { name: 'VakıfBank', slug: 'vakifbank' },
    '00016': { name: 'Türk Eximbank', slug: null },
    '00017': { name: 'Türkiye Kalkınma Bankası', slug: null },
    '00029': { name: 'Birleşik Fon Bankası', slug: null },
    '00032': { name: 'TEB', slug: 'teb' },
    '00046': { name: 'Akbank', slug: 'akbank' },
    '00059': { name: 'Şekerbank', slug: 'sekerbank' },
    '00060': { name: 'Türk Ticaret Bankası', slug: null },
    '00062': { name: 'Garanti BBVA', slug: 'garanti' },
    '00064': { name: 'İş Bankası', slug: 'isbank' },
    '00067': { name: 'Yapı Kredi', slug: 'yapikredi' },
    '00091': { name: 'Arap Türk Bankası', slug: 'atbank' },
    '00092': { name: 'Citibank', slug: 'citibank' },
    '00096': { name: 'Freedom Bank', slug: 'freedombank' },
    '00098': { name: 'JPMorgan Chase Bank', slug: null },
    '00099': { name: 'ING Bank', slug: 'ing' },
    '00103': { name: 'Fibabanka', slug: 'fibabanka' },
    '00108': { name: 'Turkland Bank', slug: null },
    '00109': { name: 'ICBC Turkey', slug: 'icbc' },
    '00111': { name: 'QNB', slug: 'qnb' },
    '00115': { name: 'Deutsche Bank', slug: null },
    '00116': { name: 'Pasha Yatırım Bankası', slug: null },
    '00121': { name: 'Standard Chartered', slug: null },
    '00122': { name: 'Société Générale', slug: null },
    '00123': { name: 'HSBC', slug: 'hsbc' },
    '00124': { name: 'Alternatif Bank', slug: 'alternatifbank' },
    '00125': { name: 'Burgan Bank', slug: 'burgan' },
    '00129': { name: 'Bank of America', slug: null },
    '00132': { name: 'İstanbul Takas ve Saklama Bankası', slug: null },
    '00134': { name: 'DenizBank', slug: 'denizbank' },
    '00135': { name: 'Anadolubank', slug: 'anadolubank' },
    '00137': { name: 'Hepsi Bank', slug: null },
    '00138': { name: 'Diler Yatırım Bankası', slug: null },
    '00139': { name: 'GSD Yatırım Bankası', slug: null },
    '00141': { name: 'Nurol Yatırım Bankası', slug: null },
    '00142': { name: 'BankPozitif', slug: null },
    '00143': { name: 'Aktif Bank', slug: 'aktifbank' },
    '00146': { name: 'Odeabank', slug: 'odeabank' },
    '00147': { name: 'MUFG Bank Turkey', slug: null },
    '00148': { name: 'Intesa Sanpaolo', slug: null },
    '00149': { name: 'Bank of China Turkey', slug: null },
    '00151': { name: 'D Yatırım Bankası', slug: null },
    '00152': { name: 'Destek Yatırım Bankası', slug: null },
    '00153': { name: 'Misyon Yatırım Bankası', slug: null },
    '00154': { name: 'Tera Bank', slug: 'terabank' },
    '00155': { name: 'Q Yatırım Bankası', slug: null },
    '00156': { name: 'Hedef Yatırım Bankası', slug: null },
    '00157': { name: 'Enpara Bank', slug: 'enpara' },
    '00158': { name: 'ColendiBank', slug: null },
    '00159': { name: 'FUPS Bank', slug: null },
    '00160': { name: 'Ziraat Dinamik Banka', slug: null },
    '00161': { name: 'Aytemiz Yatırım Bankası', slug: null },
    '00203': { name: 'Albaraka Türk', slug: 'albaraka' },
    '00205': { name: 'Kuveyt Türk', slug: 'kuveytturk' },
    '00206': { name: 'Türkiye Finans', slug: 'turkiyefinans' },
    '00209': { name: 'Ziraat Katılım', slug: 'ziraatkatilim' },
    '00210': { name: 'Vakıf Katılım', slug: 'vakifkatilim' },
    '00211': { name: 'Emlak Katılım', slug: 'emlakkatilim' },
    '00212': { name: 'Hayat Finans', slug: 'hayatfinans' },
    '00213': { name: 'T.O.M. Katılım Bankası', slug: null },
    '00214': { name: 'Dünya Katılım Bankası', slug: 'dunyakatilim' },
    '00215': { name: 'Adil Katılım Bankası', slug: null },
    '00216': { name: 'İktisat Katılım Bankası', slug: null },
    '00806': { name: 'Merkezi Kayıt Kuruluşu', slug: null },
    '00807': { name: 'PTT', slug: null }
  };

  function normalizeIban(value) {
    return String(value || '').toUpperCase().replace(/[\s-]/g, '');
  }

  function getBank(value) {
    const iban = normalizeIban(value);
    if (!/^TR/.test(iban) || iban.length < 9) return null;
    return banks[iban.slice(4, 9)] || null;
  }

  function isValidTurkishIban(value) {
    const iban = normalizeIban(value);
    if (!/^TR\d{24}$/.test(iban)) return false;
    let remainder = 0;
    for (const char of `${iban.slice(4)}${iban.slice(0, 4)}`) {
      const digits = char >= 'A' && char <= 'Z' ? String(char.charCodeAt(0) - 55) : char;
      for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
    }
    return remainder === 1 && !!getBank(iban);
  }

  function formatIban(value) {
    return normalizeIban(value).replace(/(.{4})/g, '$1 ').trim();
  }

  function formatIbanInput(value) {
    const compact = normalizeIban(value).replace(/[^A-Z0-9]/g, '');
    const digits = (compact.startsWith('TR') ? compact.slice(2) : compact).replace(/\D/g, '').slice(0, 24);
    return formatIban(`TR${digits}`);
  }

  function bindIbanInput(input) {
    if (!input || input.dataset.ibanMaskBound === 'true') return () => {};
    const onInput = () => {
      if (input.dataset.ibanMode !== 'true') return;
      const before = input.value.slice(0, input.selectionStart ?? input.value.length);
      const digitsBefore = (before.toUpperCase().startsWith('TR') ? before.slice(2) : before).replace(/\D/g, '').length;
      const formatted = formatIbanInput(input.value);
      input.value = formatted;
      let position = 2, seen = 0;
      for (let index = 2; index < formatted.length; index++) {
        if (/\d/.test(formatted[index]) && ++seen >= digitsBefore) { position = index + 1; break; }
        position = index + 1;
      }
      input.setSelectionRange(position, position);
    };
    input.addEventListener('input', onInput);
    input.dataset.ibanMaskBound = 'true';
    return () => { input.removeEventListener('input', onInput); delete input.dataset.ibanMaskBound; };
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }

  function logoMarkup(value, basePath = 'assets/bank-logos/') {
    const bank = typeof value === 'string' ? getBank(value) : value;
    if (!bank) return '';
    const name = escapeHtml(bank.name);
    const bankIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 9 9-5 9 5M5 10v8m4-8v8m6-8v8m4-8v8M3 20h18M2 10h20"/></svg>';
    const fallback = `<span class="bank-logo-fallback" aria-hidden="true">${bankIcon}</span>`;
    const image = bank.slug ? `<img class="bank-logo-image" src="${basePath}${encodeURIComponent(bank.slug)}.svg" alt="${name}" loading="eager">${fallback.replace('<span class="bank-logo-fallback" aria-hidden="true">', '<span class="bank-logo-fallback" aria-hidden="true" hidden>')}` : fallback;
    return `<span class="bank-brand" aria-label="${name}">${image}<span class="bank-brand-name">${name}</span></span>`;
  }

  function attachLogoFallback(scope = document) {
    scope.querySelectorAll('.bank-logo-image').forEach(image => {
      if (image.dataset.fallbackBound) return;
      image.dataset.fallbackBound = 'true';
      const useFallback = () => {
        image.hidden = true;
        const fallback = image.nextElementSibling;
        if (fallback) fallback.hidden = false;
      };
      image.addEventListener('error', useFallback, { once: true });
      if (image.complete && image.naturalWidth === 0) useFallback();
    });
  }

  return { banks, normalizeIban, getBank, isValidTurkishIban, formatIban, formatIbanInput, bindIbanInput, logoMarkup, attachLogoFallback };
});

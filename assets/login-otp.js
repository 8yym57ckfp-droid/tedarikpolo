(function () {
  function initLoginOtp() {
    const widget = document.querySelector('[data-login-otp]');
    const code = document.getElementById('code');
    if (!widget || !code) return;

    const boxes = Array.from(widget.querySelectorAll('[data-otp-digit]'));
    const pasteButton = widget.querySelector('[data-otp-paste]');
    const message = widget.querySelector('[data-otp-message]');
    const digits = () => boxes.map((box) => box.value).join('');
    const sync = () => { code.value = digits(); };

    function fill(value, focusEnd) {
      const numbers = String(value || '').replace(/\D/g, '').slice(0, boxes.length);
      boxes.forEach((box, index) => { box.value = numbers[index] || ''; });
      sync();
      if (message) message.textContent = '';
      const target = Math.min(numbers.length, boxes.length - 1);
      boxes[target].focus();
      if (focusEnd && numbers.length === boxes.length) boxes[boxes.length - 1].focus();
    }

    boxes.forEach((box, index) => {
      box.addEventListener('input', () => {
        const value = box.value.replace(/\D/g, '');
        if (value.length > 1) {
          const start = Math.max(0, index - (value.length - 1));
          fill(boxes.slice(0, start).map((item) => item.value).join('') + value, true);
          return;
        }
        box.value = value.slice(-1);
        sync();
        if (box.value && index < boxes.length - 1) boxes[index + 1].focus();
        if (message) message.textContent = '';
      });
      box.addEventListener('keydown', (event) => {
        if (event.key === 'Backspace' && !box.value && index > 0) {
          boxes[index - 1].value = '';
          sync();
          boxes[index - 1].focus();
        } else if (event.key === 'ArrowLeft' && index > 0) boxes[index - 1].focus();
        else if (event.key === 'ArrowRight' && index < boxes.length - 1) boxes[index + 1].focus();
      });
      box.addEventListener('paste', (event) => {
        const pasted = event.clipboardData && event.clipboardData.getData('text');
        if (pasted) { event.preventDefault(); fill(pasted, true); }
      });
    });

    if (pasteButton) pasteButton.addEventListener('click', async () => {
      try {
        const pasted = await navigator.clipboard.readText();
        if (!pasted || !pasted.replace(/\D/g, '')) {
          if (message) message.textContent = 'Panoda 2FA kodu bulunamadı.';
          return;
        }
        fill(pasted, true);
      } catch (_) {
        if (message) message.textContent = 'Panoya erişilemedi. Kod alanlarından birine tıklayıp Ctrl+V kullanın.';
        boxes[0].focus();
      }
    });

    const form = code.form;
    if (form) form.addEventListener('submit', (event) => {
      sync();
      if (widget.dataset.required === 'true' && code.value.length !== boxes.length) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (message) message.textContent = 'Lütfen 6 haneli doğrulama kodunu girin.';
        boxes.find((box) => !box.value)?.focus();
      }
    }, true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initLoginOtp);
  else initLoginOtp();
})();

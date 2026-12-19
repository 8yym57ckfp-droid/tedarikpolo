# V261 — Destek girişi adresi

## Sorun
`https://ecpay-fast242.onrender.com/admin/support-login.html` 404 veriyordu. Sunucu bu adresi bilerek boş 404 olarak kapatmıştı; destek girişinin gerçek adresi ise `/support/login.html`.

## Değişiklik
- Eski adres artık `/support/login.html` sayfasına yönlendiriyor (302). Eski yer imleri de çalışır.
- Kullanılmayan `admin/support-login.html` kopyası silindi.

## Doğru adres
Destek ekibi girişi: `https://ecpay-fast242.onrender.com/support/login.html`

## Kontrol
- `/admin/support-login.html` → 302 → `/support/login.html`; sorgu parametreleri korunuyor.
- `/support/login.html` → 200, sayfa hatasız yükleniyor.
- Owner ve admin giriş sayfaları etkilenmedi.

## Deploy
Zip'i yüklemek admin/support-login.html dosyasını repodan silmez. Repoda da `admin/support-login.html` dosyasını elle silin.

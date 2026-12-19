# V262 — Ana sayfa ve tüm görünen metinlerde EC PAYS

## Ana sayfa
- Yalnızca "EC PAYS" başlığı ve alt bilgi.
- Açıklama paragrafları kaldırıldı (üye girişi / kayıt / iş ortaklığı metinleri).
- Sayfa başlığı (tarayıcı sekmesi): "EC PAYS".

## Görünen metinler
Görünen her "SafePays" yazısı "EC PAYS" yapıldı:
- `API.md`, `README.md`, `RENDER_GITHUB_YAYIN_KILAVUZU.txt`, `docs/SYSTEM-MAP.md` (dokümanlar)
- `add_maintenance.py` (bakım ekranı başlıkları ve metinleri)
- `package.json` (açıklama)
- `netlify/functions/password-reset.mjs` (eski işlev; e-posta konusu ve sayfa metni)

## Bilerek değiştirilmeyenler (görünmüyor)
- Değişken ve fonksiyon adları, depolama anahtarları (`safepays_portal` vb.), olay adları (`safepays:portal-ready`), API alan adları: değiştirmek panelin çalışmasını bozar.
- `render.yaml` içindeki Render hizmet adı (`safepays`): değiştirmek Render'da yeni bir servis oluşturabilir.
- `server/rates.js` içindeki dış isteklerin kullanıcı-ajanı başlığı: dış servisin davranışını etkileyebilir.
- Eski değişiklik notları (`V*-NOTES.md`): geçmiş kayıtlar olduğu gibi kaldı.

## Kontrol
- Ana sayfa: başlık ve h1 "EC PAYS", metin olarak "SafePays" yok.
- Panel giriş sayfaları (owner, admin, support) 200; korunan sayfalar oturumsuzken giriş sayfasına yönleniyor.
- Sunucu hata vermeden başlıyor; sözdizimi kontrolleri geçiyor.
- Zip temiz bir klasöre açılıp orada çalıştırıldı.

## Yükleme
Zip düz yapıdadır (sarmalayıcı klasör yok). İçindekilerin tamamını depo köküne yükle.

# V254 Güvenlik Yaması – Notlar

Değişen dosyalar (yalnızca 4): `server/server.js`, `login.html`, `security.html`, `balance-history.html`.
Veritabanı şeması: ilk açılışta otomatik olarak `member_sessions` tablosu ve 4 indeks eklenir (mevcut veriye dokunulmaz).

## Düzeltilen sorunlar

| # | Sorun | Önce (eski sürümde ölçüldü) | Sonra |
|---|-------|-----------------------------|-------|
| 1 | Kaynak kod ve yapılandırma dışarıdan okunabiliyordu | `/server/server.js`, `/server/schema.sql`, `/package.json`, `/render.yaml`, `.github`, `*.md`, `*.py` hepsi 200 | Sadece kök `*.html` ile `assets/ admin/ owner/ support/` altındaki ön yüz dosyaları sunulur; geri kalan 404 |
| 2 | Üye 2FA'sı işlevsizdi | 2FA açıkken kod girmeden (hatta yanlış kodla) token veriliyordu; `2fa/setup` oturum token'ıyla 2FA'yı kapatıyordu | Girişte kod zorunlu, kod tekrar kullanılamaz; 2FA açıkken `setup` 409 döner |
| 3 | Çekimde bakiye aşımı (yarış durumu) | 100 bakiyeyle 6 paralel 40'lık çekim: 6'sı da kabul, 240 bekleyen | Bakiye, bekleyen toplam, bekleme süresi ve kayıt tek kilitli işlemde yapılır: en fazla 2 kabul, 80 bekleyen |
| 4 | Performans | Her istek (CSS dahil) tüm işlem tablosunu okuyordu. 5k üye / 20k işlemde CSS 121 ms, üye işlemleri 239 ms, 40 paralel CSS 5 sn | CSS 8 ms, üye işlemleri 4 ms, 40 paralel CSS 0,2 sn. Giriş/kayıt artık indeksli sorgu kullanır. gzip + ETag eklendi |
| 5 | Hız sınırı yok, IP sahteciliği, owner kilitlenmesi | `X-Forwarded-For` ilk değeri güveniliyordu; dışarıdan 5 yanlış denemeyle owner girişi kilitlenebiliyordu | IP, `CF-Connecting-IP` / `X-Forwarded-For` son halkasından alınır. Kayıt 10/saat, kullanıcı adı kontrolü 40/dk, 2FA ve şifre değişimi 10/15 dk, genel API 1200/dk (IP başına). Owner/ekip kilidi hesap+IP bazlı |
| 6 | Güvenlik başlıkları yoktu | CSP, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy, HSTS yok | Hepsi eklendi (HSTS yalnızca `NODE_ENV=production`) |
| 7 | Üye oturumları bellekteydi | Her deploy/yeniden başlatmada herkes çıkış yapıyordu; şifre değişince diğer oturumlar açık kalıyordu | Oturumlar (hash'lenmiş) veritabanında; yeniden başlatmada geçerli kalır; şifre değişince diğer oturumlar kapanır |
| 8 | **Yeni bulundu: sunucu çökmesi** | 6. hatalı girişte (üye/owner/ekip) `429` yazılıp işlem devam ediyor, ikinci yanıt hatası sunucu sürecini düşürüyordu. Herkes e-posta başına 6 istekle siteyi durdurabilirdi | Kısıtlanan giriş hemen durur; yanıt gönderildikten sonra oluşan hatalar süreci düşürmez |

Küçük düzeltmeler: Telegram webhook sırrı sabit zamanlı karşılaştırılır, süresi dolan işlemler tek SQL ile reddedilir (en fazla 1 sn gecikme), şifre doğrulaması olay döngüsünü bloke etmez, `otpauth` etiketi düzeltildi, `balance-history.html` içinde `reason` alanı kaçışlandı, aynı e-postayla paralel kayıt artık 409 döner.

## Yayına almadan önce

1. Önce test ortamında deneyin (para akışına dokunan değişiklik: çekim kilidi).
2. `https://SITENIZ/server/schema.sql` adresi artık 404 vermeli.
3. Tarayıcıda owner, admin ve üye sayfalarını gezip geliştirici konsolunda `Content Security Policy` uyarısı olup olmadığına bakın. Sorun çıkarsa Render'da `CSP_REPORT_ONLY=true` ekleyin (engellemez, sadece raporlar).
4. 2FA'sı açık üyeler artık girişte kod girmek zorunda; destek ekibini bilgilendirin.
5. İsteğe bağlı ortam değişkenleri: `TRUST_PROXY_HEADERS` (varsayılan açık; `false` yaparsanız Render'daki tüm kullanıcılar tek IP gibi görünür, yapmayın), `TRUSTED_PROXY_HOPS` (varsayılan 1), `CSP_REPORT_ONLY`.
6. Geri alma: önceki zip'i yeniden yayınlayın. Yeni tablo ve indeksler eski sürümü etkilemez.

## Test edilenler (yerel PostgreSQL 16)

Eski ve yeni sürüm aynı senaryolarla karşılaştırıldı: yukarıdaki 8 madde, idempotency tekrarı, bekleme süresi, bakiye üstü çekim, e-posta/kullanıcı adı/telefon ile giriş, 73 GET ucunun durum kodları (birebir aynı), eski sürümün oluşturduğu veritabanında yeni sürümün açılması, 70 HTML sayfasının varlık bağlantıları, yol atlatma denemeleri (`..`, `%2e%2e`, `%5c`).

## Bilerek yapılmayanlar / bilinen sınırlar

- **CSP `unsafe-inline` içerir** (sayfalarda çok sayıda satır içi script var). Dış sitelere veri sızdırmayı ve dış script yüklemeyi engeller, ama XSS'i tamamen kapatmaz.
- **Üye token'ı hâlâ `localStorage`'da.** HttpOnly çereze geçiş ayrı bir iştir.
- Hız sınırları tek sunucu içindir (bellekte). Birden fazla sunucuya geçerseniz paylaşımlı hale getirilmelidir.
- Yatırımdaki bekleyen talep sayısı çekimdeki gibi kilitlenmedi (yatırımda bakiye onayda artar, bakiye aşımı riski yok).
- Admin/owner listeleri ve `/api/referrals` hâlâ tüm tabloyu okuyor; üye sayısı büyürse sayfalama gerekir.
- Telefonla giriş, veritabanında `+90…` / `0…` biçiminde olmayan (örn. boşluklu içe aktarılmış) kayıtlarda eşleşmez; e-posta ve kullanıcı adıyla giriş etkilenmez.
- Kökteki `requests.html`, `team-accounts.html`, `integrations.html` hiçbir sayfadan bağlanmayan eski kopyalardır; kendi betikleri artık sunulmadığı için açılmazlar. Silinebilirler (temizlik adımında).

## Sıradaki adımlar (bu yamada yok)

Şifre sıfırlama ve e-posta doğrulama (e-posta sağlayıcı gerekir), TOTP sırlarının şifrelenmesi, çekim adresi beyaz listesi, "tüm oturumları kapat" ekranı, eski dosya temizliği ve doküman güncelleme, herkese açık sahte istatistik ayarının kaldırılması/etiketlenmesi.

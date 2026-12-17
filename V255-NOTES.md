# V255 — Üye tarafı kaldırıldı (ortak API + owner/ekip/destek paneli kaldı)

## Kalan yapı
- Owner paneli (`/owner/`), ekip paneli (`/admin/`), destek ekibi paneli (`/support/`)
- Ortak yatırım API'si: `/api/partner/v1/*` (oturum oluşturma, tutar seçimi, tx hash, durum sorgusu) ve müşteri ödeme sayfası `pay.html`
- Ana sayfa `index.html` (kayıt/giriş bağlantıları kaldırıldı), bakım sayfası, sandbox API

## Silinen sayfalar (16)
balance-history, dashboard, deposit, earnings, events, finance, login, notifications, profile, referrals, register, security, support, transactions, wallet, withdraw (.html)

## Silinen varlıklar (17)
Üye sayfalarına özel CSS/JS: account.css, activity.css, dashboard-content.css/.js, dashboard-data.js, dashboard.css, deposit-flow.js, events-data.js, events.css, finance.css, mobile-nav-final.css, mobile-nav-unified.css, rates.css, safepays-obsidian-mark.svg, security.css, support-client.js, support.css

## Kaldırılan API uçları (28)
- Üye girişi/kaydı: `/api/auth/*` (register, login, logout, me, change-password, forgot-password, send-verification, verify), `/api/password-reset`
- Üye yatırım/çekim: `/api/deposits*`, `/api/withdrawals` (POST), `/api/withdrawal-companies`, `/api/investment-companies`, `/api/convert`, `/api/quote`
- Üye verileri: `/api/transactions` (GET), `/api/ledger`, `/api/referrals`, `/api/support/tickets`
- Üye güvenliği: `/api/security/2fa/*`, `/api/kyc/status`, `/api/kyc/submit`

## Bilerek korunan uçlar
- `/api/admin/kyc` ve `/api/admin/kyc/decision`: admin "Kullanıcı Merkezi" sayfası mevcut KYC başvurularını bu uçla onaylıyor/reddediyor.
- `/api/rates`, `/api/content`, `/api/public/stats`, `/api/health`, `/api/system/maintenance`: ana sayfa ve bakım sayfası kullanıyor.
- Tüm owner, admin, support, partner ve sandbox uçları değişmedi (59 owner/admin uç durum kodu bakımından v254 ile birebir aynı).

## Veritabanı
Hiçbir tablo silinmedi. `users`, `transactions`, `ledger` ve diğer veriler duruyor. Üyeler artık giriş yapamaz. Mevcut bekleyen üye çekimleri owner panelinden işlenmeli; kalan bakiyeler için karar gerekir.

## Değişen dosyalar
- `server/server.js`: yalnızca 28 üye route bloğu kaldırıldı (AST ile), içerik bağlantısı varsayılanı `events.html` → `index.html`
- `index.html`: kayıt/giriş bağlantıları ve footer metni
- `API.md`: üye bölümleri güncellendi

## Repoda yapılacaklar
Zip'i yüklemek silinen dosyaları kaldırmaz. `DELETE-LIST-V255.txt` içindeki 33 dosyayı repodan da silin.

## Açık kararlar
1. **Partner çekim API'si yok.** Canlıda yalnızca yatırım (payment-session) var; `withdrawals` sadece sandbox'ta. Çekim talebi için tasarım gerekli.
2. **"Üye sayfaları erişimi" anahtarı** (owner panelinde): kapalıyken kök sayfalar, ana sayfa dahil, 404 döner. Hâlâ aktif.
3. **Ana sayfa içeriği** hâlâ üye pazarlama metni içeriyor; `public-live-data.js` ile gelen istatistik kaynağı (`/api/public/stats`) gerçek veri mi kontrol edilmeli.
4. **Kökteki eski kopyalar** (`server.js`, `admin.js`, `owner.js`, `requests.html`, `team-accounts.html`, `integrations.html` ve diğerleri) kullanılmıyor, silinebilir.

## Yerel test sonuçları
- 12 üye sayfası 404; 6 kök sayfa + owner/admin/support girişleri + ortak varlıklar 200
- 12 üye API ucu 404; `/api/rates` (sandbox'ta 503, eski sürümde de aynı), `/api/content`, `/api/health`, `/api/public/stats` çalışıyor
- Ödeme akışı: oturum oluşturma 201, tekrar referans 409, yanlış anahtar 401, alt tutar 400, tutar seçimi ve cüzdan ataması 200, tx hash gönderimi 200 (pending), sahip listesinde görünüyor
- Sahip onayı, gerçek zincir doğrulaması olmadan `payment_transfer_not_verified` ile reddedildi (beklenen davranış). Gerçek transferle onay yerelde test edilemedi.
- Eski veritabanı üzerinde yeni sunucu başarıyla açıldı.

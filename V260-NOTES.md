# V260 — Para birimi seçicileri kaldırıldı, kart rengi koyu mor

## Yapıldı
- Tüm panellerde "Para birimi" seçicileri ve etiketleri kaldırıldı: Owner Kontrol Merkezi finans görünümü, Geçmiş Mutabakat, Raporlar, Çekim Yönlendirmesi, Hesap para birimi (ekip oluşturma), Veri Yönetimi (işlem ve yeni hesap formları, içe aktarma alanları).
- Dışa aktarılan mutabakat ve rapor dosyalarında para birimi sütunu yok.
- Varsayılan para birimi her yerde TRY. Sunucu para birimi olarak USDT kabul etmiyor (400 invalid_currency); parametre verilmezse TRY kullanılır.
- Owner dashboard'daki 5 kırmızı kutu koyu mor (sahip panelinin mor tonu, #2b1257 → #170a35). Yazılar beyaz/renkli.

## Kontrol
- Owner: dashboard, reconciliation, reports, requests, team-accounts, data-management, audit, history, integrations, panel-site-management, profile, settings, support, test-data, wallet-addresses, yatirim-dagitim: hatasız açılıyor, para birimi seçicisi yok.
- Ekip paneli: reconciliation, reports, requests, history, wallet-addresses, team-dashboard, profile: hatasız.
- Statik tarama: panel HTML ve JS'inde "Para birimi" metni ve TRY/USDT para birimi seçicisi kalmadı.

## Kalanlar (para birimi değil, kripto ağı)
Bu sayfalarda TRC20 / ERC20 ağ seçenekleri ve ağ ücreti alanları var. Bunları kripto kaldırma adımında ele almak gerekiyor:
- Cüzdan Hesapları: ağ seçimi (USDT TRC20 / ERC20)
- API Entegrasyonları: ödeme ağı (USDT TRC20 / ERC20)
- Ayarlar ve Kurlar: TRC20 / ERC20 ağ ücreti alanları (Kurlar sayfası ağ ücretlerinden ibaret; kaldırılması için karar gerekiyor)
- Veri Yönetimi ve Requests: ağ filtreleri
- Sunucuda ağ → para birimi eşlemesi (`depositCurrencyForNetwork`)
- Ekip panelinde Kurlar sayfası

## Veri
Canlı veritabanına hiçbir değişiklik uygulanmadı. Daha önce hazırlanan `purge-records-try-only.sql` hâlâ yalnızca manuel olarak, yedek alındıktan sonra çalıştırılmalı.

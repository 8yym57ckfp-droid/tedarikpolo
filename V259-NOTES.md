# V259 — TRY odaklı panel, İçerik/Bonus kaldırıldı, görünüm

## Yapıldı
- **Owner dashboard:** para birimi seçicisinde yalnızca TRY. "Bugün onaylı yatırım/çekim" kartlarında USDT satırı yok. Ortak para birimi bileşeni artık yalnızca TRY çiziyor.
- **Kırmızı kutudaki 5 KPI kartı:** mor arka plan, beyaz rakamlar.
- **Başlık:** logo 88 px; "EC PAYS" ve "Owner Kontrol Merkezi" artık üst üste binmiyor, aralarında boşluk var.
- **Tüm panellerde başlık animasyonu:** tek seferlik patlama (büyüyüp oturma) ve periyodik parıltı. Hareketi azaltma tercihi olan kullanıcılarda kapalı.
- **Kaldırılan sayfalar:** İçerik Merkezi ve Kazanç & Bonuslar (owner ve admin), menü başlıkları dahil.
- **Korunan:** Veri Yönetimi.
- **Veri silme betiği:** `scripts/purge-records-try-only.sql`. Bir kopyada test edildi: işlemler, ledger, partner oturumları, USDT ekipleri, kripto cüzdanları ve kasa kayıtları sıfırlandı. Hata yok.

## Yapılmadı (sonraki adım)
- **Partner API:** yatırım ve çekim yalnızca TRY. TRC20/ERC20 kodu sunucuda hâlâ duruyor. Partner çekim uç noktası henüz yok (müşterinin IBAN'ı, ödemeyi yapan ekip, owner onayı kararlarıyla birlikte).
- **API Entegrasyonları sayfası:** yeniden tasarım yapılmadı (24 KB, ayrı bir çalışma gerektiriyor).
- **Diğer USDT yüzeyleri:** Cüzdan Hesapları (kripto kısmı), Kurlar, mutabakat para birimi filtresi, ekip oluşturmada USDT seçeneği, raporlar, geçmiş ve Veri Yönetimi'ndeki USDT alanları.
- **Sunucuda USDT kabulü:** yeni USDT kaydı, ekip ve cüzdan oluşturma henüz reddedilmiyor.

## Önemli: veri silme
`purge-records-try-only.sql` canlı veritabanında **geri alınamaz** işlem yapar. Çalıştırmadan önce yedek al:
  `pg_dump "$DATABASE_URL" > yedek-$(date +%F).sql`
Betik kullanıcı hesaplarına dokunmuyor. Canlı veriye bu paketle hiçbir şey uygulanmadı; yalnızca kopyada denendi.

## Görsel doğrulama
Ekran görüntüsüyle kontrol edemedim (bu ortamda tarayıcı yok). Mor kartlar, başlık düzeni ve animasyon tarayıcıda ayrıca görülmeli.

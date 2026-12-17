# V256 — Üye sayfaları tüm panellerden kaldırıldı, ana sayfa sadeleştirildi

## Ana sayfa (index.html)
Eski ana sayfa üye pazarlama metni, kayıt/giriş bağlantıları ve sahte istatistik (`/api/public/stats`) içeriyordu. Yerine kayıt/giriş içermeyen, kısa kurumsal bir sayfa kondu. Metni siz düzenleyebilirsiniz.

## Panellerden kaldırılanlar
- Owner: Kullanıcı Merkezi (`members.html`), Üye Operasyonları (`member-operations.html`), Üye Detayı (`user-detail.html`) ve ilgili JS/CSS
- Owner kenar menüsünde üye girişleri; "KULLANICILAR" başlığı "OPERASYON" oldu (Destek Talepleri ve Veri Yönetimi burada kaldı)
- Owner ana sayfasındaki "Üye yönetimi" kısayolu
- Owner "Panel & Site Yönetimi": üye sayfaları erişim anahtarı (kart + `/api/owner/member-pages-access`); kapalıyken ana sayfa dahil kök sayfalar 404 veriyordu, artık yok
- Admin: Kullanıcı Merkezi (`user-center.html`), Üye Detayı (`user-detail.html`), `users.html` yönlendirmesi ve KYC inceleme ucu (`/api/admin/kyc`, `/kyc/decision`)
- Owner ve admin "Beklenen Yatırımlar" ekranlarındaki "Üye detayı" düğmeleri
- Kökteki eski kopyalar: `requests.html`, `team-accounts.html`, `integrations.html`

## Bilerek bırakılanlar
- `earnings.html` ("Bonus ve komisyonlar"): içeriğinde üye referans bonusu görünmüyor, ekip/sistem komisyonu olarak bırakıldı. Üye bonusu içerdiğini görürseniz söyleyin.
- `test-data.html` (Finans test verisi): üye oluşturmuyor, bırakıldı.
- Veritabanındaki kullanıcı, işlem ve ledger kayıtları silinmedi.

## Destek ekibi (mevcut model, değişiklik yok)
Destek yalnızca atanmış ekiplerin bekleyen çekimlerini yönlendirebiliyor (`route-withdrawal`), yatırım artışlarını geri gönderebiliyor ve kendi ekiplerini izleyebiliyor. Onay, talep kabul/red ve üye verilerine erişimi yok. Yönlendirme ve inceleme kapsamını genişletme kararı sizde (aşağıdaki sorular).

## Owner
Owner tüm admin/ekip işlemlerini zaten yapabiliyor (ekip yetki kontrolleri owner için atlanıyor). Bu sürümde owner yetkisine dokunulmadı.

## Test (yerel PostgreSQL)
- Silinen 12 sayfa 404; ana sayfa, ödeme sayfası, bakım, owner/admin/support girişleri 200
- Üye API uçları 404
- 59 owner/admin ucunun durum kodları v254 ile aynı; farklı olan iki uç kaldırılan KYC incelemesi ve üye erişim anahtarı
- 76 satır içi script sözdizimi hatasız; kırık göreli bağlantı yok
- Destek testi: atanmamış ekibe yönlendirme 403, bekleyen olmayan işlemde 404, onay/kullanıcı/owner uçları reddediliyor

## Yapılmayanlar
- **Partner çekim API'si** (`/api/partner/v1/withdrawals`): henüz yazılmadı. Aşağıdaki kararlar gerekli.
- Destek yetki genişletmesi: karar bekliyor.

## Açık kararlar
1. Partner çekim ödemesini kim yapacak? (a) Ekibin kendi cüzdanı, ya da (b) merkezi cüzdan
2. Partner çekim talebi owner onayı olmadan ödenebilsin mi? (önerim: hayır)
3. Çekim talebi hangi ekibe düşsün? (önerim: entegrasyonda tanımlı ekip)
4. Destek için "yönlendirme" yatırım taleplerini de kapsasın mı? "İnceleme" tüm işlemleri mi, yoksa yalnızca atanmış ekipleri mi görsün? "Kopyalama" ne anlama geliyor?

## Repoda yapılacaklar
Zip yüklemek silinen dosyaları kaldırmaz. `DELETE-LIST-V256.txt` içindeki dosyaları repodan da silin.

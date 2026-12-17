# V258 — Geçmiş Mutabakat: EC PAYS alacak/borç kartı

## Sorun
- "EC PAYS alacağı" kartı yalnızca seçilen günün işlemlerinden hesaplanıyordu. Yeni gün başlayınca (00:00) işlem olmadığı için kart 0'a düşüyordu.
- Admin sayfasında kartın etiketi ve notu sabit yazıydı (`receivableLabel`, `receivableNote` kimlikleri yoktu). Bu yüzden bakiye borç olsa bile etiket "alacağı" olarak kalıyordu.

## Değişiklik
- Kart artık birikmiş (tüm zamanların) net bakiyeyi gösteriyor: sunucunun `lifetimeSettlement.receivable` değeri.
- Etiket bakiyenin işaretine göre değişiyor: "EC PAYS alacaklıdır", "EC PAYS borçludur" veya "EC PAYS denk".
- Gün, aralık ve gün satırı seçimi bu kartı değiştirmiyor. Gün değişince sıfırlanmıyor.
- Admin sayfasındaki karta eksik kimlikler eklendi (`receivableLabel`, `receivableNote`).
- Gün bazlı tablo ve diğer kartlar aynı kaldı.

## Test (yerel, ekip hesabı)
- Dün 1.000 USDT yatırım, dün 300 USDT çekim, bugün 500 USDT yatırım, %3 komisyon: kart "EC PAYS alacaklıdır · 1.155,00 USDT"; gün ve aralık değişince aynı kaldı.
- Dün 2.000 USDT çekim eklendiğinde: "EC PAYS borçludur · 845,00 USDT".
- Yönetici kasa eklemesi +1.000 USDT: kart 2.155,00 USDT oldu (eklemeler birikmiş bakiyeye dahil).
- Owner mutabakat sayfası da aynı kartı doğru gösterdi; sayfalarda konsol hatası yok.

## Dikkat
Birikmiş bakiye, "Son kasa hareketleri" içindeki yönetici eklemelerini de kapsar. Ekran görüntüsündeki büyük eklemeler (ör. 1.000.000 TRY) kart değerini büyük ölçüde değiştirecek. Bu eklemelerin EC PAYS alacağına dahil olması gerekip gerekmediğine sen karar vermelisin.

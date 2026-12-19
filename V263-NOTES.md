# V263 — Para birimi seçici kaldırıldı, kart rengi sahip paneli tonunda

## Neden hâlâ görünüyordu
Ekran görüntüsündeki dashboard'da "Para birimi TRY" seçicisi var. Bu seçici v260'ta kaldırıldı; yani yayında çalışan sürüm v260'tan eski. Bu zip'i yüklemeden önce panelde seçici görünmeye devam edecek.

## Bu sürümde
- Dashboard'daki "Para birimi" seçicisi ve etiketi yok. Hiçbir panelde para birimi seçicisi veya "Para birimi" metni kalmadı.
- Dashboard'daki 5 kırmızı kutulu kart: sahip panelinin kart tonları (`#221734 → #160d26`, kenarlık `#552d8d`, yazılar `#c6ace6`/beyaz). Bright mor kaldırıldı.

## Yükleme
1. Zip'i aç; içindekilerin hepsini depo köküne yükle (klasörü değil).
2. Render'da yeni deploy'un tamamlandığını ve doğru commit'in yayında olduğunu kontrol et.
3. Dashboard'ı Ctrl+F5 ile yenile.

## Kontrol (yerel)
- Dashboard: para birimi seçicisi yok, "Para birimi" metni yok, kartlar owner moru, konsol hatası yok.
- Panel HTML/JS taraması: TRY/USDT içeren para birimi seçicisi yok.

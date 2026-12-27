# Tab Bar Boyutlandırma

## Amaç

Sol proje/oturum paneli ve sağ oturum detay panelinin genişliğini kullanıcı ayarlayabilsin; seçim tarayıcıda kalıcı olsun.

## İlk iki panel

1. Sol panel genişliği
   - Varsayılan 344px
   - Minimum 280px
   - Maksimum 520px
   - Ayrı sürükleme tutamağı veya ayarlar menüsü

2. Sağ oturum paneli genişliği
   - Varsayılan 540px
   - Minimum 420px
   - Maksimum 760px
   - Oturum kapalıysa genişlik devre dışı

## Davranış

- Boyut seçimleri localStorage’da saklanır
- Üç boyutlu evrenin left/right inset alanları anında güncellenir
- Mobil görünümde sabit ekran düzeni korunur
- Panel boyutları pencere genişliğinin sınırında otomatik küçülür

## Kabul kriterleri

- Her iki panel ayrı sürgü veya açık ayar paneliyle değişir
- Değerler yenilemeden sonra korunur
- Detay paneli açılınca Universe alanı sağdan daralır
- Sol panel genişliği Universe alanını soldan daraltır

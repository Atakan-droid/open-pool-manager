# Yeni Feature Planı

## Amaç

Open Pool Manager'ı oturum izleme panelinden, çalışan işleri, maliyetleri, modelleri ve sağlığı tek bakışta yöneten bir operasyon merkezine dönüştürmek.

## Öncelik sırası

### 1. Working summary

- Çalışan agent, shell ve sub-agent sayıları
- Oturum başına aktif süre
- Proje bazlı token ve maliyet özeti
- Son activity ve en yoğun oturum görünümü

### 2. Command palette

- Ctrl/Cmd+K ile hızlı komut paleti
- Oturum/proje/model/araç araması
- Son kullanılan oturumları öne çıkarma
- Seçili öğeye klavye ile odaklanma

### 3. Gelişmiş arama ve filtreleme — uygulandı

- Provider, model, status, agent, proje ve tarih filtreleri
- Çalışan, bekleyen, hatalı, sabit, sona ermiş ve sub-agent filtreleri
- Oturum title/activity içeriğinde arama

### 4. Oturum fallback ve retry — uygulandı

- Ana model hata verirse alternatif model geçişi
- Oturum başına fallback sırası
- Başarısız oturum için retry aksiyonu
- Model/provider hata mesajını açıklayıcı şekilde gösterme

### 5. MCP health

- Son başarılı bağlanma
- Ardışık hata sayısı
- Yeniden bağlama aksiyonu
- MCP config'e tek tıkla açma
- Sağlık son durumunu local cache'e alma

### 6. Bildirim kontrolü — uygulanıyor

- Proje bazlı sessize alma
- Quiet hours
- Bildirim yoğunluğu sınırı
- Sadece hata/soru/bitiş seçenekleri

### 7. Otomatik proje snapshotları

- Oturum tamamlanınca proje özeti oluşturma
- Değişen dosyaları, model/provider ve maliyeti kaydetme
- Markdown snapshot export

### 8. Oturum workspace

- Oturumu yeniden adlandırma
- Etiket ekleme
- Oturum notu ekleme
- Aynı oturumu birkaç pencerede izleme

## İlk uygulama

1. Working summary paneli — uygulanıyor
2. Command palette — uygulanıyor

## Kabul kriterleri

- Çalışan işler yanlışlıkla idle görünmez
- Proje ve oturum maliyetleri gerçek değerlerle gösterilir
- Command palette klavye ve mouse ile kullanılabilir
- Yeni state public repo'ya secret taşımaz
- npm test başarılıdır

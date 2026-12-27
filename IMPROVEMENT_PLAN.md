# Agent Panel İyileştirme Planı

## Amaç

Agent Panel’i daha güvenilir, hızlı ve bakım yapılabilir bir kontrol merkezi hâline getirmek; oturum, proje, model, MCP, kaynak durumlarını tek görünümde kesin şekilde göstermek.

## Değer

Bir OpenCode kullanıcı olarak oturumların gerçek durumunu yanlış göstermeden çalışan işleri izleyebilmeli, model sağlığı ve MCP sorunlarını hızlıca çözebilmeli ve gereksiz mesaj trafiğini yaratmadan projeler arası geçiş yapabilmelidir.

## Öncelik 1 — Stabilite ve Durum Doğruluğu

1. Oturum çalışma durumunu tek kaynakta standartlaştırmak
   - Yalnız OpenCode `/api/session/active` sinyalini running olarak kabul etmek
   - Eski tool geçmişini tek başına running kabul etmemek
   - Shell/arka plan sürelerinde event ve aktif set birlikte doğrulanacak
   - waiting, running, done, failed ve idle geçişleri test edilecek

2. Model değişimini OpenCode session seviyesinde güvenilir hâle getirmek
   - Mevcut oturumun gerçek model alanını API’den doğrulamak
   - Global `model.json` manipülasyonunu kaldırmak veya yalnız fallback olarak sınırlamak
   - Session prompt/kill/restart akışında model override’ın gerçekten yansıtılması

3. Event subscription dayanıklılığı
   - SSE kopunca otomatik reconnect
   - Burst eventlerde gereksiz tekrar okumayı önlemek
   - Oturum silme, parent-child ve active set senkronizasyonu

4. Güvenlik sertleştirmesi
   - Config dosyasını açan action için dosya yolunu sabitlemek
   - POST actionları için kapsamlı şema doğrulama
   - CSP/XSS güvenlik testlerini genişletmek
   - Local state dosyalarında secret bulunmadığını doğrulamak

## Öncelik 2 — Performans ve UI Tutarlılığı

1. Oturum state payload’ını hafifletmek
   - Panel için gereksiz alanları ayırmak
   - Session ve project signature karşılaştırmalarını stabilize etmek
   - 200 oturum sınırını view bazında optimize etmek

2. Kalan haklar ve MCP popover deneyimini tamamlamak
   - Açık/kapalı popover etkileşimleri tek merkezi state altında
   - MCP hata satırını action bar hâline getirmek
   - Kalan hakta en düşük kaynak ve reset saatini her zaman okunur göstermek

3. Sağlıklı boş/hata state tasarımı
   - OpenCode offline
   - Model listesi alınamıyor
   - MCP partial failure
   - Project empty

## Öncelik 3 — Yeni Kullanıcı Özellikleri

1. Oturum şablonları
   - Sık kullanılan görevleri kaydetme
   - Proje bazlı varsayılan model ve prompt

2. Oturum arama ve filtreleme
   - Provider/model/status/proje/agent filtreleri
   - Klavye odaklı hızlı arama

3. Oturum favorileri ve sabitleme
   - Önemli oturumları üstte tutmak
   - Proje içinde son kullanılan oturumları hatırlamak

4. Oturum geçmişi dışa aktarma
   - Markdown/JSON export
   - Sadece kullanıcı onayıyla dosya indirme

5. Çalışan görevler özeti
   - Çalışan agent, shell ve sub-agent sayıları
   - Toplam aktif sürenin ve token maliyetinin proje bazında gösterilmesi

6. Model fallback
   - Ana model hata verirse alternatif modele geçiş
   - Oturum başına fallback sırası

7. MCP health paneli
   - Son başarı zamanı
   - Yeniden deneme sayısı
   - Config’e tek tıkla gitme

8. Masaüstü bildirim iyileştirmesi
   - Proje bazlı sessize alma
   - Quiet hours

## GitHub Yayını Ön Koşulları

- `.gitignore` içinde credentials, local state ve crash loglarını hariç tutmak
- Public README ve örnek config eklemek
- LICENSE eklemek
- Release sürümü 0.4.0’a taşımak
- `npm test` 15/15 değil, eklenen testlerle yeniden çalıştırmak
- Public repo adı için GitHub authentication doğrulamak

## Uygulama Sırası

1. Oturum durumları ve canlı event API düzeltmeleri
2. Model değişimi OpenCode API doğrulaması
3. MCP ve limit panelindeki edge-case sorunları
4. Oturum favorileri ve gelişmiş filtreleme
5. Export, template ve fallback özellikleri
6. Dokümantasyon, changelog ve release notları
7. Public GitHub repo açma ve push

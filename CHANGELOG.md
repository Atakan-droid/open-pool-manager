# Changelog

## Yayımlanmamış

- Tarifler sekmesi, YAML çalıştırıcısı, canlı adım günlükleri, onay/ret, iptal ve yerel çalışma geçmişi eklendi.

- Varsayılan 30 günlük geçmiş sınırı eklendi. Aktif, bekleyen ve sabitlenen oturumlar korunuyor.
- Model seçimi OpenCode oturumuna kaydediliyor.
- Bildirimlere ses efektleri, ses seviyesi ve önizleme eklendi.

- Sol panel Oturumlar, Projeler ve Plan sekmelerine ayrıldı. Son sekme hatırlanıyor.
- Oturumlar ve Plan için ortak proje seçici, açılır oturum filtreleri ve mobil panel genişletme düğmesi eklendi.
- Önceki oturumlar ana aramaya dahil edildi. Eşleşmeler doğrudan listeleniyor.

## 0.12.0 — 2026-12-27

### Added

- Proje seçilince “Sıradaki işler”, projenin Obsidian'daki iş kuyruğunu gösterir; tamamlanan oturumlar artık burada listelenmez
- Kuyruktaki işle tek tıkla oturum başlatılır. İş önce üstlenilir, bu yüzden iki oturum aynı işi alamaz
- İşi üstlenen oturuma gitme, işi geri alma ve bitti olarak işaretleme

### Fixed

- Modeller başka bir pencerede yüklendiyse “Yeni oturum” sağlayıcı listesi boş kalmaz

## 0.11.0 — 2026-12-27

### Added

- Gezegenin üzerine gelince özet kartı: durum, son komutunuz, son yanıt ve projede sıradaki zamanlanmış iş
- Proje bazlı zamanlanmış işler: her gün, hafta içi, haftada bir, bir kez, aralıkla veya cron. Listeden çalıştırılır, duraklatılır, sürdürülür ve silinir
- İş kendi oturumunda ya da seçilen oturumda çalışır; model, projede en son kullanılan modelle dolu gelir

### Fixed

- Zamanlanmış komutlar ve model hataları oturum konuşmasında görünür
- OpenCode hataları ham JSON yerine mesaj olarak gösterilir

## 0.10.4 — 2026-12-27

### Changed

- Önceki oturumlar dropdown içinde açılıp kapanabilir hâle geldi
- Önceki oturumlar için kendi arama alanı eklendi
- Proje, oturum ve önceki oturum bölümleri görsel olarak ayrıldı

## 0.10.3 — 2026-12-27

### Changed

- Gezegenler artık farklı yükseklik katmanlarında ve eşsiz açılarda döner
- Durmuş/session idle gezegenler çok daha yavaş, tam olarak birbirinin üstünden geçmeden hareket eder
- Sub-agent uydu gezegenleri farklı y offsetleriyle gösterilir

## 0.10.2 — 2026-12-27

### Fixed

- Sol ve sağ panel boyutları artık sürgü ve sürükleme tutamağıyla gerçek zamanlı değişir
- Inline panel genişliği ve CSS vars birlikte uygulandı
- Boyut değişiklikleri Universe inset alanına anında yansır

## 0.10.1 — 2026-12-27

### Changed

- Gezegen bildirim kutuları artık yalnız ! yerine `Bitti`, `Soru var` veya `Hata` metni gösterir

## 0.10.0 — 2026-12-27

### Added

- Gezegen üzerinde okunmamış iş/soru ünlem badge'i
- Oturum açıldığında okunmamış badge'in temizlenmesi
- Waiting/failed/done için badge renkleri

## 0.9.0 — 2026-12-27

### Added

- MCP health geçmişi ve ardışık hata sayısı
- Sağlayıcı limit alt eşik bildirimleri
- Limit yenilenme bildirimleri
- Limit düşükken alternatif model seçici
- Prompt body içinde oturum model override desteği

## 0.8.0 — 2026-12-27

### Added

- Hatalı oturumlar için Tekrar dene aksiyonu
- Oturum başına fallback model kaydetme
- Yeniden denemede son kullanıcı komutunu otomatik gönderme
- Hatalı oturumlarda fallback model seçici

## 0.7.0 — 2026-12-27

### Added

- Oturum listesi için durum filtresi
- Sağlayıcı/model oturum filtresi
- Sabit ve sub-agent oturum türü filtresi
- Oturum aramasında provider/model/agent/activity eşleşmesi

## 0.6.0 — 2026-12-27

### Added

- Çalışan agent, bekleyen oturum, uydu ve maliyet özeti
- Ctrl/Cmd+K command palette ile oturum/proje hızlı geçişi
- Palette içinde oturum status/model/proje görünümü
- Palette Enter ile ilk sonucu seçme

## 0.5.0 — 2026-12-27

### Added

- Oturum sabitleme ve sabit oturumları üstte gösterme
- Oturum geçmişini Markdown/JSON olarak indirme
- Yeni oturum şablonları kaydetme ve uygulama
- Yeni oturum formunda template adı ve seçimi
- MCP yeniden yükleme loading state
- Oturum durumları için birleşik status helper
- Model prompt override birim testleri

### Improved

- Session status waiting/running ayrımı
- Export hata yönetimi
- Template ve model UI akışı

## 0.4.0 — 2026-12-27

### Added

- Live MCP server status panel with config shortcut
- Floating provider allowance and MCP status toolbar
- Project-focused 3D navigation
- Session model/provider switcher
- Background task and shell session satellite indicators
- Improved session removal confirmation
- Project and session filtering improvements
- Public project documentation and MIT license

### Improved

- Session running/idle classification
- Active session and sub-agent synchronization
- Model prompt override validation
- Mobile popover layout
- Project header density

### Security

- Local-only server restrictions
- Panel token and host validation
- Sensitive OpenCode credentials kept server-side
- Secret and local state files excluded from source control

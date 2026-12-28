# Open Pool Manager

Open Pool Manager, OpenCode oturumlarını yerel bir masaüstü kontrol paneli olarak sunan, gerçek zamanlı bir oturum yöneticisidir. Projeleri yıldız, oturumları gezegen ve alt ajanları uydu olarak üç boyutlu bir evren görünümünde gösterir.

## Öne çıkan özellikler

- Proje, oturum ve alt ajan canlı görünümü
- Çalışan, bekleyen, tamamlanan ve hata veren oturum durumları
- Oturum içinden komut gönderme ve oturumu durdurma
- Oturum model/provider değiştirici
- MCP sunucu bağlantı ve hata durumları
- Claude, Codex, Copilot ve OpenRouter kalan hak göstergeleri
- Windows masaüstü bildirimleri
- Oturum izinleri ve OpenCode sorularını panel içinden yanıtlama
- Proje ekleme, gizleme ve geri getirme
- Gezegenin üzerine gelince durum ve son komut özeti
- Proje bazlı zamanlanmış işler
- Obsidian'daki proje kuyruğundan sıradaki işler
- Terminalde oturumu açma
- Oturum arama ve proje odaklı filtreleme
- **Oturumlar**, **Projeler**, **Plan** ve **Tarifler** sekmeleri arasında geçmek için sekme çubuğunda yön tuşlarını kullanabilirsiniz. Son açık sekme tarayıcıda hatırlanır.
- **Projeler** üzerinden bir proje açınca oturumları listelenir. **Oturumlar** ve **Plan** aynı proje seçimini kullanır. Plan'da tek proje seçerek iş kuyruğunu görebilirsiniz.
- Arama ve filtreler önceki oturumları da kapsar. **Sıfırla** aramayı ve oturum filtrelerini temizler, proje seçimini korur.
- **Filtreler → Oturum geçmişi** varsayılan olarak son 30 günü gösterir. Çalışan, yanıt bekleyen ve sabitlenmiş oturumlar bu süreden etkilenmez. Süre tercihi tarayıcıya kaydedilir ve **Sıfırla** ile değişmez. **Tüm zamanlar** panelin OpenCode’dan aldığı tüm oturumları gösterir. Hiçbir kayıt silinmez.
- Telefonda başlıktaki ok düğmesi paneli tam ekrana genişletir veya evren görünümüne geri döndürür.
- Durum, sağlayıcı ve oturum türü filtreleri
- Hatalı oturumlar için fallback model ve tekrar deneme
- Gezegenlerde okunmamış sonuç ve soru etiketleri
- MCP health ve ardışık hata sayısı
- Limit düşük/yeni yenilenme bildirimleri
- Önemli oturumları sabitleme
- Oturum geçmişini Markdown veya JSON olarak dışa aktarma
- Oturum şablonlarını kaydetme ve yeniden kullanma
- Çalışan agent, bekleyen oturum, uydu ve maliyet özeti
- **Gelen kutusu** seçili proje filtresinden bağımsız olarak görünür projelerdeki bekleyen izin ve soruları, ardından okunmamış hataları ve diğer okunmamış sonuçları gösterir. Sorular ve izinler yanıtlanana kadar kutuda kalır.
- **Ctrl/Cmd+K** ile proje, oturum, özel başlık, etiket veya model ara. ↑/↓ ile seç, Enter ile aç, Esc ile kapat. Özet satırındaki çalışan, bekleyen ve uydu sayaçları ilgili görünümü açar.
- Three.js ve çizilemeyen tarayıcılarda liste tabanlı kontrol paneli

## Gereksinimler

- Windows 10/11
- Node.js 22 veya üzeri
- OpenCode CLI ve çalışır durumda bir OpenCode service
- Modern bir WebGL destekli tarayıcı
- MCP ve sağlayıcı bilgilerinin gösterilmesi için ilgili OpenCode entegrasyonları

## Kurulum

```powershell
git clone https://github.com/Atakan-droid/open-pool-manager.git
cd open-pool-manager
npm install
npm start
```

Panel varsayılan olarak şu adreste açılır:

```text
http://127.0.0.1:4517
```

Panel anahtarı kurulurken `~/.agent-panel/token` altında oluşturulur. Tarayıcı yalnız yerel anahtar ve localhost üzerinden bağlanır.

Farklı port kullanmak için:

```powershell
$env:PANEL_PORT="4518"
npm start
```

## Kullanım

### Oturum izleme

- Gezegen veya sol listedeki oturum satırına tıklayın.
- Oturum konuşmasını izleyin, komut gönderin veya oturumu durdurun.
- Alt ajanlar ana oturumun uydu görevi gibi görünür.
- Çalışan shell ve arka plan görevleri canlı oturum durumuna göre işaretlenir.

### Proje odaklama

- Soldaki proje satırına tıklayın.
- Yıldızla eşleşen proje görünümüne odaklanır.
- Oturum listesi seçili projeyi filtreler.
- Üstteki “Filtreyi temizle” ile tüm projeler tekrar gösterilir.

### Sıradaki işler

Proje seçilince, ajanların o proje için tuttuğu iş kuyruğu görünür. Kuyruğu panel tutmaz; `~/.agent-panel/config.json` onu yöneten modülü gösterir:

```json
{ "nextTasks": "C:/yol/next_tasks.mjs" }
```

Modül `findProject(klasör)`, `list`, `claim`, `handOver`, `release` ve `finish` fonksiyonlarını dışa aktarır. Ayar yoksa panel kuyruksuz çalışır.

### İş zamanlama

- Gezegen kartındaki, oturum panelindeki veya soldaki “Zamanlanmış işler” bölümündeki düğmeyle iş oluşturun.
- İşleri OpenCode'un kendi otomasyon özelliği çalıştırır; panelin açık kalması gerekmez, OpenCode servisinin çalışması gerekir.
- Servis kapalıyken kaçırılan saat, servis açılınca bir kez çalışır.
- OpenCode bu API'yi deneysel sayar; sürüm yükseltince bir deneme işi çalıştırın.

### Tarifler

**Tarifler → Çalıştır** ile başlatın. Adım başlığı günlüğü açar. **Daha sonra** çalışmayı bekletir; **Onayı incele** ile tekrar açabilirsiniz. Reddetmek veya iptal etmek kalan adımları durdurur. Daha önce yapılan işlemler geri alınmaz. Sekmeyi kapatmak işi durdurmaz. Sayfa yenilendiğinde seçilen çalışma tekrar bağlanır.

Tarifler bu Windows kurulumunun klasör ve araçlarına bağlıdır. Windows'ta alt süreçleri birlikte durdurmak için PATH üzerinde Python 3 gerekir (`windows-job.py`, yalnız standart kütüphane). Paneli başlatmadan önce hedefleri ortam değişkenlerinde ayarlayın:

| Tarif | Önkoşul ve işlem |
|---|---|
| `sync-vault` | Python, Git ve yetkili `sync_brain.py`. Ön kontrol, onay, özel depoya gönderim ve 4517 portunda panel sağlık kontrolü. |
| `publish-crossword` | `CROSSWORD_BATCH`: `assets/content/` altındaki incelenmiş JSON dosyasının proje içi yolu. Hazır katalog, yedek, kabul raporları ve bağlı Supabase CLI gerekir. `prepare`, `dry-run`, onay, `apply`, `verify`. |
| `render-shorts` | `STORY_ID`: onaylı ve seslendirilmiş hikâyenin kimliği (harf, rakam, `_`, `-`). QA karelerini `render/qa/` altında inceleyin. Onaydan sonra `render/` altına MP4 yazılır. |

`node tool/recipe-runner.mjs recipes/sync-vault.yaml` yalnız ön kontrolü çalıştırır. Terminalde tam akış için `--run` ekleyin. CLI ayrı çalışır; panelin klasör kilidini ve geçmişini paylaşmaz.

`recipes/*.yaml` güvenilir yerel yapılandırmadır; değişiklikten sonra paneli yeniden başlatın. `shell.run` bir argv dizisidir. İzin verilen komut ve klasörler `server/workflows/recipes.js` içindedir. `approval.message` onay ister, `opencode.prompt` onaydan sonra yeni oturum açar ve etkinlik özetlerini izler, `http.url` yalnız yerel `/health` adreslerine yönlendirmesiz GET yapar. `timeoutSec` isteğe bağlıdır. Sırları yalnız ortamda tutun. `_KEY`, `_TOKEN`, `_SECRET` ile biten değişkenlerin değerleri günlüklerde maskelenir; dönüştürülmüş değerler veya araçların yazdırdığı diğer özel veriler için garanti yoktur.

Panel anahtarı (`x-panel-token`) tüm tarif API çağrılarında gereklidir. `GET /api/recipes`, `POST /api/runs` (`recipeId`), `GET /api/runs`, `GET /api/runs/:id`, `GET /api/runs/:id/events` (SSE) ve `POST /api/runs/:id/{approve,reject,cancel}` kullanılır. Onay ve red için `stepId`, iptal için boş JSON nesnesi gönderin. Yeniden bağlanınca adım başına son 32.768 karakter tekrar gönderilir. `data/runs/` geçmişi yereldir; panel yeniden başladığında yarım işler başarısız işaretlenir. Bir işlemi yinelemeden önce dış sistemde sonucunu kontrol edin.

### Model değiştirme

1. Oturum detayındaki model düğmesine tıklayın.
2. Sağlayıcı ve model seçin.
3. **Modeli değiştir** ile seçimi doğrudan OpenCode oturumuna kaydedin. Sonraki model çağrısı bu seçimi kullanır. Değişiklik komut göndermez.

Terminal içinde `/model` ile seçilen model, oturum model alanını OpenCode’da güncel tutar.

### MCP ve kalan haklar

- Evren HUD’ındaki MCP chip’i bağlı/hatalı MCP sunucularını gösterir.
- Hatalı MCP satırından `Config’i aç` ile OpenCode config dosyası açılır.
- Kalan hak chip’i sağlayıcıların en düşük kalan limitini ve alt popover’da ayrıntıları gösterir.

### Bildirimler

Zil düğmesi masaüstü bildirimlerini açar. Hoparlör düğmesinden ses efektlerini, ses seviyesini ve sessiz saatleri ayarlayabilirsiniz. Komut gönderme, model değiştirme, tamamlanma, hata ve soru/izin bekleme için kısa sesler çalınır. Sesler tarayıcıda ilk etkileşimden sonra çalışır. **Sesi dene** sessiz saatlerde de çalışır.

## Mimari

```text
public/
  index.html      Panel iskeleti ve dialoglar
  app.js          Oturum/proje UI akışı
  universe.js     Three.js 3D evren
  projects.js     Proje gruplama mantığı
  style.css       Ana arayüz teması

server/
  app.mjs         HTTP/API server ve güvenlik kontrolleri
  opencode.mjs    OpenCode API bağlayıcısı
  limits.mjs      Sağlayıcı kalan hak sorguları
  util.mjs        Ortak yardımcılar

test/
  panel.test.mjs  Node testleri

tool/
  build-icons.mjs Statik ikon üretimi
```

## Güvenlik

- Sunucu yalnız `127.0.0.1` üzerinde dinler.
- Tüm API istekleri panel anahtarını doğrular.
- DNS rebinding’e karşı Host başlığı kontrol edilir.
- POST gövdeleri JSON ve boyut sınırı ile doğrulanır.
- Oturum metni yalnız güvenli DOM text nodes/Markdown alt kümesiyle gösterilir.
- API, OpenCode service password/credential bilgilerini tarayıcıya vermez.
- Portu ağına açmayın; panel tokenını paylaşmayın.

## Testler

```powershell
npm test
```

Tüm testler Node.js test runner ile çalışır ve OpenCode message, project grouping, live events, security host/token, allowance parsing ve answer validation akışlarını kontrol eder.

## Geliştirme

```powershell
npm install
npm run serve
```

Paneli tarayıcıda açmak için:

```powershell
npm start
```

Yeni ikon eklemek için `tool/build-icons.mjs` içindeki listeyi düzenleyin:

```powershell
npm run icons
```

## Lisans

MIT License. Ayrıntılar `LICENSE` dosyasındadır.

## Notlar

- Copilot kalan hak bilgisi resmî GitHub API sözleşmesi yerine GitHub’ın kullanıcı oturumu uç noktalarından okunabilir.
- Google/NVIDIA sağlayıcıları için kalan hak uç noktaları sunmayabilir.
- OpenCode’ın proje oturumu, MCP ve model API’leri sürüme göre değişebilir.

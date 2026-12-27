# Agent Panel

OpenCode oturumlarını üç boyutlu bir evren olarak gösterir. Her proje bir yıldız, her oturum bir gezegen, her alt ajan bir uydudur. Oturumları izler, durdurur ve komut gönderir. OpenCode'a bağlı bütün sağlayıcılarla çalışır.

## Çalıştırma

```powershell
npm install
npm start
```

`npm start` paneli http://127.0.0.1:4517 adresinde açar ve tarayıcıyı anahtarla birlikte başlatır. Portu değiştirmek için `PANEL_PORT` kullanın. Node 22 veya üstü ile `opencode` komutu gerekir.

## Kullanım

- **Proje filtresi:** Soldaki projeye ya da evrendeki yıldıza tıklayın. Birden fazla proje seçilebilir, seçim hatırlanır.
- **Proje ekleme:** Projeler başlığındaki klasör düğmesiyle eklenir. Alt klasörlerdeki oturumlar da o projede toplanır. 
- **Proje kaldırma:** Projenin yanındaki çarpı onu panelden gizler, oturumlarını silmez. Listenin altındaki "Kaldırılan projeler" bölümünden geri gelir. Tercihler `~/.agent-panel/projects.json` dosyasındadır.
- **Oturum:** Gezegene ya da listedeki satıra tıklayın. Konuşma, komut kutusu, durdurma ve terminalde açma sağda görünür.
- **Sorular ve izinler:** Ajan soru sorarsa oturum turuncuya döner. Oturumu açınca seçenekler sağda çıkar, oradan yanıtlanır.
- **Bölümler:** Liste "Sizi bekliyor", "Çalışıyor", "Yeni bitti" ve "Önceki oturumlar" diye ayrılır. Biten iş, siz açana kadar "Yeni bitti"de kalır (en çok 24 saat).
- **Bildirimler:** Üstteki zil açar. İş bitince, hata verince ya da soru sorunca Windows bildirimi gelir. Panel sekmesi açık kalmalıdır, arka planda olabilir. Kaldırılan projeler ve durdurduğunuz işler için bildirim gelmez.
- **Kalan hak:** Claude, OpenAI (Codex), GitHub Copilot ve OpenRouter için sol altta görünür. Claude 10, Codex ve Copilot 3 dakikada, OpenRouter dakikada bir sorulur; model kullanılmaz. Copilot bilgisi resmî belgesi olmayan bir GitHub adresinden gelir. Google ve NVIDIA bu bilgiyi vermez.
- **Renkler:** Yeşil çalışıyor, turuncu sizi bekliyor, mavi yeni bitti, kırmızı hata verdi. Gezegenin boyu kullandığı token ile artar.
- **Kamera:** Sürükleyince döner, tekerlek yakınlaştırır, Esc genel görünüme döner.

Son 200 oturum gösterilir. Bir yıldızın çevresinde en çok 48 gezegen çizilir, listede hepsi vardır.

## Güvenlik

Panel bu bilgisayarda komut çalıştırabilen ajanları yönetir. Bu yüzden yalnızca 127.0.0.1 üzerinde dinler, veri ve komut isteklerinde `~/.agent-panel/token` anahtarını ister ve yabancı adresleri reddeder. Anahtarı paylaşmayın, portu ağa açmayın.

## Yapı

- `server/opencode.mjs`: OpenCode bağlantısı ve canlı olaylar
- `server/limits.mjs`: sağlayıcılardaki kalan hak
- `server/app.mjs`: HTTP sunucusu ve denetimler
- `public/universe.js`: Three.js sahnesi
- `public/projects.js`: projelere ayırma
- `public/notices.js`: neyin bildirileceği
- `public/app.js`: liste, filtre ve oturum paneli

Derleme adımı yoktur. Testler: `npm test`. İkon eklemek için `tool/build-icons.mjs` listesini değiştirip `npm run icons` çalıştırın. Çökme kaydı: `~/.agent-panel/crash.log`.

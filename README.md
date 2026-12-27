# Agent Panel

OpenCode (OpenRouter dahil bütün sağlayıcıları), Claude Code ve Codex oturumlarını tek sayfada gösterir. Hangi ajanın ve alt ajanın ne yaptığını izler, durdurur ve komut gönderir.

## Çalıştırma

```powershell
npm install
npm start
```

`npm start` paneli http://127.0.0.1:4517 adresinde açar ve tarayıcıyı anahtarla birlikte başlatır. Portu değiştirmek için `PANEL_PORT` kullanın. Node 22 veya üstü gerekir.

## Ne yapılabilir?

| | OpenCode | Claude Code (arka plan) | Claude Code (açık terminal) | Codex |
|---|---|---|---|---|
| İzleme | Var | Var | Var | Var |
| Komut | Çalışırken de gider | Boştayken gider | Konuşmanın arka plandaki kopyasına gider | Çalışırken de gider |
| Durdurma | İşi keser | Oturumu durdurur | Süreci kapatır | İşi keser |
| Terminalde açma | Var | Var | Yok | Var |
| İzin isteğini yanıtlama | Var | Terminalden | Terminalden | Panelden başlatılan işlerde |

Alt ajanlar üst oturumun altında görünür. Claude alt ajanları yalnızca izlenir, çünkü Claude dışarıdan yönetmeye izin vermez.

Codex için arka plan sunucusu çalışıyor olmalıdır: `codex app-server daemon start`.

## Güvenlik

Panel bu bilgisayarda komut çalıştırabilen ajanları yönetir. Bu yüzden yalnızca 127.0.0.1 üzerinde dinler, her istekte `~/.agent-panel/token` anahtarını ister ve yabancı adresleri reddeder. Anahtarı paylaşmayın, portu ağa açmayın.

## Yapı

- `server/opencode.mjs`, `claude.mjs`, `codex.mjs`: araç bağdaştırıcıları. Hepsi aynı biçimde oturum ve mesaj döndürür.
- `server/codex-rpc.mjs`: Codex app-server bağlantısı
- `server/app.mjs`: HTTP sunucusu ve denetimler
- `public/`: arayüz, derleme adımı yok

Testler: `npm test`. Çökme kaydı: `~/.agent-panel/crash.log`.

## Sınırlar

Codex app-server ve Claude'un iş dosyaları resmî olarak kararlı arayüzler değildir; araç güncellemesinden sonra bağdaştırıcının uyarlanması gerekebilir. Denenen sürümler: OpenCode 2.6.7, Claude Code 2.1.352, Codex 0.180.0.

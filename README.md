# OpenCode Inspector

Side panel Chrome & Firefox untuk [OpenCode V2](https://opencode.ai): pilih elemen di halaman dev lokal, minta OpenCode mengubahnya, dan ikuti prosesnya tanpa berpindah jendela. Percakapan, riwayat, pilihan model, dan konteks elemen tetap ada saat kamu berpindah tab.

![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-211f1d?logo=googlechrome&logoColor=white)
![Firefox 140+](https://img.shields.io/badge/Firefox-140%2B-211f1d?logo=firefox&logoColor=white)
![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-211f1d?logo=nodedotjs&logoColor=white)
![Tests](https://img.shields.io/badge/tests-101%20passing-e58a58)
![Bridge lokal](https://img.shields.io/badge/bridge-127.0.0.1-e58a58)

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/workspace-dark.png" width="260" alt="Percakapan selesai dengan indikator konteks sesi"><br><sub>Percakapan ringkas + konteks sesi</sub></td>
    <td align="center"><img src="docs/screenshots/processing-dark.png" width="260" alt="Elemen disorot saat OpenCode sedang mengerjakan perubahan"><br><sub>Proses berjalan, elemen disorot</sub></td>
    <td align="center"><img src="docs/screenshots/element-light.png" width="260" alt="Panel elemen di atas kolom instruksi pada tema terang"><br><sub>Panel elemen di atas prompt</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/page-overlay.png" width="260" alt="Overlay highlight pada elemen di halaman target"><br><sub>Overlay di halaman, bertahan saat refresh</sub></td>
    <td align="center"><img src="docs/screenshots/model-selector.png" width="260" alt="Pemilih model dan varian dengan backdrop gelap"><br><sub>Pemilih model &amp; varian</sub></td>
    <td align="center"><img src="docs/screenshots/session-switcher.png" width="260" alt="Daftar sesi dengan backdrop gelap"><br><sub>Daftar sesi</sub></td>
  </tr>
</table>

> Screenshot diambil dari demo otomatis dengan bridge tiruan (`toko-demo`, model `Acme Beta Vision`) dan halaman contoh lokal. Tidak ada kredensial asli di dalamnya.

---

## Fitur

- **Pilih elemen, lihat sedang diproses.** Overlay di halaman target mengikuti elemen selama OpenCode mengerjakannya, tetap ada saat halaman di-refresh atau reload HMR, lalu hilang sendiri saat selesai, gagal, atau dihentikan.
- **Overlay, modal & Shadow DOM ikut terinspeksi.** Highlight picker dan overlay proses berada di top layer browser (Popover API), jadi tetap terlihat di atas `<dialog>.showModal()`, popover, portal, dan elemen di dalam shadow DOM.
- **Pilih banyak elemen sekaligus.** Aktifkan toggle **Banyak** atau Shift+klik di halaman untuk mengumpulkan beberapa elemen (tanpa batas jumlah), lalu kirim satu instruksi untuk semuanya.
- **Mode Plan & Build.** Beralih antara agent OpenCode `plan` (analisis/rencana, tanpa edit) dan `build` (menerapkan perubahan) di sesi OpenCode yang sama, sehingga konteks tidak perlu diulang.
- **Lampiran gambar.** Paste gambar dari clipboard, drag & drop file gambar ke panel, atau klik **Gambar** di composer. Gambar dikirim bersama prompt sebagai lampiran.
- **Project terdeteksi otomatis.** Tidak ada isian path folder manual. Bridge mencocokkan URL halaman, hostname `.test`/single-label (`laminagroup_app`, `laminagroup_app.test`, `https://...`), nama folder/project (case & `_`/`-` tidak sensitif), atau port dev server dengan folder di web root, lalu mengingat hasilnya. Kegagalan tidak di-cache sehingga langsung terdeteksi lagi setelah bridge di-restart atau folder project dibuat.
- **Percakapan yang tenang.** Hanya jawaban asisten dan baris aktivitas tool ringkas yang tampil. Proses berpikir tidak dirender; detail input/output tool dibuka saat diklik.
- **Pertanyaan OpenCode bisa dijawab.** Saat tool `question` meminta konfirmasi (mis. pilih halaman target), side panel/sidebar menampilkan kartu pilihan jawaban lengkap dengan opsi, deskripsi, dan jawaban bebas. Tidak perlu membuka OpenCode desktop untuk menjawab.
- **Konteks sesi.** Indikator seperti `12K / 200K` di samping sesi aktif menunjukkan perkiraan token terpakai terhadap context window model, lengkap dengan cincin persentase.
- **Sesi persisten dan multi-project.** Riwayat lanjut setelah browser ditutup, sesi bisa diganti nama, diduplikat (fork), dihapus lokal, atau dilanjutkan dengan ringkasan saat sesi OpenCode lama hilang.
- **Pemilih model lengkap.** Cari model, filter provider, pilih varian, lihat kapabilitas (`ctx`, `vision`, `reasoning`), dan simpan default per project.
- **Konteks hemat (delta).** `<element_context>` hanya dikirim saat elemen berubah; screenshot dilampirkan hanya ketika tombol **Screenshot** ditekan.
- **Bridge menyalakan OpenCode sendiri.** `npm run bridge:start` menjalankan layanan OpenCode headless lewat CLI; aplikasi OpenCode desktop tidak perlu dibuka.
- **Tema gelap, terang, atau sistem** dengan font Geist dan aksen clay.

---

## Arsitektur

```
Chrome / Firefox (Manifest V3)
┌──────────────────────────────────────────────────────────────┐
│ Side Panel Chrome / Sidebar Firefox (React + TypeScript)     │
│  ├─ SessionRepository      storage.local                     │
│  ├─ Timeline cache         IndexedDB                         │
│  ├─ BridgeClient           token + reconnect + heartbeat     │
│  │    Chrome:  WebSocket ws://127.0.0.1:47831/ws             │
│  │    Firefox: HTTP streaming /http/stream + /http/send      │
│  └─ Store (Zustand)        timeline, sesi, overlay, konteks  │
│ Background: service worker (Chrome) / event page (Firefox)   │
│  buka panel (sidePanel / sidebarAction), relay seleksi,      │
│  overlay proses persisten                                    │
│ Content scripts: picker elemen, overlay highlight proses     │
└──────────────────────────────┬───────────────────────────────┘
                               │ loopback 127.0.0.1:47831
┌──────────────────────────────▼───────────────────────────────┐
│ Local Bridge (Node.js)                                       │
│  ├─ Service.ensure + resolusi CLI → opencode serve --service │
│  ├─ project.locate: URL/port → folder → framework & dev URL  │
│  ├─ RPC: sesi, model, prompt, diff, izin, konteks sesi       │
│  ├─ WS /ws (Chrome) + HTTP streaming /http/* (Firefox)       │
│  └─ Event OpenCode → frame ke side panel/sidebar              │
└──────────────────────────────┬───────────────────────────────┘
                               │ OpenCode V2 API (layanan lokal)
                       OpenCode v2.x + provider terkonfigurasi
```

Extension tidak pernah memegang API key provider. Bridge menemukan layanan OpenCode lokal, menyalakannya bila belum berjalan, membaca filesystem untuk mendeteksi project, dan menormalkan event sebelum dikirim ke panel. Panel hanya menyimpan URL bridge dan token.

Firefox memperlakukan `moz-extension://` sebagai secure context dan meng-upgrade `ws://` ke `wss://`, sehingga WebSocket polos ke bridge lokal tidak bisa dipakai di sana. Karena itu `BridgeClient` di Firefox memakai transport HTTP streaming dengan protokol frame, token, dan heartbeat yang sama (`GET /http/stream` NDJSON untuk server→klien dan `POST /http/send` untuk klien→server); di Chrome tetap memakai WebSocket. Keduanya berjalan identik di Windows, macOS, dan Linux.

---

## Prasyarat

- **Node.js 20+** (diuji di Node 22).
- **OpenCode V2** terpasang dengan provider/model sudah dikonfigurasi. CLI `opencode` tersedia di PATH; bridge bisa menyalakan layanan headless-nya sendiri.
- **Chrome 116+** (Side Panel API; diuji di Chromium 161) **atau Firefox 140+** (Manifest V3 `sidebar_action`; diuji di Firefox 162).
- Windows, macOS, atau Linux. Bridge harus berjalan di komputer yang sama dengan folder project dan dev server. Build, packaging ZIP, dan bridge memakai Node murni sehingga tidak bergantung pada shell atau tool OS tertentu.

---

## Mulai Cepat

<img src="docs/screenshots/onboarding.png" width="220" align="right" alt="Layar onboarding OpenCode Inspector">

```bash
git clone https://github.com/mahdikur/opencode-web-inspector.git
cd opencode-web-inspector

# 1. Install dependensi
npm install

# 2. Build extension (Chrome + Firefox)
npm run ext:build

# 3. Jalankan Local Bridge (biarkan terminal terbuka)
npm run bridge:start
```

> `npm run ext:build` menghasilkan dua build: `extension/dist` (Chrome) dan `extension/dist-firefox` (Firefox).

Bridge mencetak:

```
  OpenCode Inspector — Local Bridge
  ────────────────────────────────────────────────
  WebSocket : ws://127.0.0.1:47831/ws
  Health    : http://127.0.0.1:47831/health
  Token     : <token acak>
  Config    : C:\Users\<nama>\.opencode-inspector\bridge.json
```

Lalu di Chrome:

1. Buka `chrome://extensions`, aktifkan **Developer mode**, klik **Load unpacked**, pilih folder `extension/dist`.
2. Pin ikon **OpenCode Inspector** dan klik ikonnya. Side panel terbuka dan tetap terbuka saat berpindah tab.
3. Klik ikon **Pengaturan** (gerigi) di header:
   - **Koneksi**: isi `ws://127.0.0.1:47831/ws` dan tempel **Token** dari terminal bridge, lalu klik **Simpan & sambung ulang**. Indikator **Bridge** dan **OpenCode** berubah hijau.
   - **Project**: tidak perlu diisi. Buka halaman project lokal di tab aktif (mis. `http://localhost/nama-project/...` atau `http://localhost:5173`) dan project akan terdeteksi otomatis.
   - Tutup Pengaturan. Sesi pertama dibuat otomatis.
4. Di halaman project, klik **Pilih elemen** di atas kolom instruksi, klik elemen di halaman, tulis instruksi, lalu tekan **Enter**.
5. Ganti model lewat tombol model di kiri bawah kolom instruksi.

Lalu di Firefox (140+):

**Pemasangan permanen (disarankan — sekali pasang, tetap ada setelah Firefox ditutup):**

1. Jalankan `npm run ext:package` untuk membuat `release/opencode-inspector-firefox-v<versi>.zip`. Firefox release mewajibkan add-on ditandatangani Mozilla:
   - Unggah ZIP tersebut ke [addons.mozilla.org/developers](https://addons.mozilla.org/developers/) → **Submit a New Add-on** → pilih **On your own** (self-distribution/unlisted), lalu unduh file `.xpi` bertanda tangan setelah selesai.
   - Alternatif lewat terminal (butuh API key & secret dari halaman API credentials AMO):
     ```bash
     npx --yes web-ext sign --channel=unlisted \
       --source-dir=extension/dist-firefox --artifacts-dir=release/signed \
       --api-key=<API_KEY> --api-secret=<API_SECRET>
     ```
2. Buka `about:addons` → klik ikon gerigi ⚙️ → **Install Add-on From File…** → pilih file `.xpi` bertanda tangan tadi.
3. Klik ikon **OpenCode Inspector** di toolbar untuk membuka/menutup sidebar (jika belum di-pin, buka lewat menu ekstensi → OpenCode Inspector, atau **View → Sidebar → OpenCode Inspector**). Sidebar tetap terbuka saat berpindah tab dan lebarnya bisa di-resize.
4. Buka **Pengaturan** seperti di Chrome, isi URL bridge dan token yang sama, lalu tutup dialog. Project terdeteksi otomatis.
5. Saat pertama menekan **Pilih elemen** di situs selain localhost/127.0.0.1, setujui prompt izin akses situs dari Firefox. Di Firefox MV3, `host_permissions` bersifat opsional dan bisa diubah di `about:addons` → **OpenCode Inspector** → **Izin**.
6. Pilih elemen di halaman, tulis instruksi, tekan **Enter**.

**Alternatif tanpa signing (khusus Firefox Developer Edition / Nightly / ESR):**

1. Di `about:config`, set `xpinstall.signatures.required` ke `false`.
2. Ganti ekstensi file `release/opencode-inspector-firefox-v<versi>.zip` menjadi `.xpi`.
3. Buka `about:addons` → ⚙️ → **Install Add-on From File…** → pilih `.xpi` tersebut. Extension tetap terpasang setelah Firefox ditutup. Di Firefox release/Beta biasa, cara ini tidak berlaku.

**Testing cepat (temporary add-on — hilang saat Firefox ditutup):**

1. Buka `about:debugging#/runtime/this-firefox`, klik **Load Temporary Add-on…**, lalu pilih `extension/dist-firefox/manifest.json` (Windows: `extension\dist-firefox\manifest.json`).
2. Setelah dimuat, ikon **OpenCode Inspector** bisa dipakai untuk membuka sidebar dan sisanya sama seperti langkah 3–6 di atas.

> Saat mengubah kode, gunakan alur temporary/`npm run ext:build` selama pengembangan, lalu ulangi signing dan install `.xpi` versi baru (naikkan `version` di `package.json`) untuk pemasangan permanen.

**Harian:** jalankan `npm run bridge:start` (kalau belum berjalan), klik ikon extension, selesai. Sesi, riwayat, model, dan pengaturan tersimpan otomatis.

> `.npmrc` berisi `legacy-peer-deps=true` untuk menghindari masalah resolusi peer npm pada kombinasi paket saat ini.

---

## Pemakaian

### Deteksi project otomatis

Deteksi berjalan saat bridge tersambung, saat berpindah atau me-refresh tab, saat memilih elemen, dan saat mengirim instruksi. Urutannya:

1. **Path URL → folder.** `http://localhost/iaminagroup_app/sbm_bigdata` mencari folder `iaminagroup_app` (lalu subfoldernya) di web root umum: `C:\laragon\www`, `C:\xampp\htdocs`, `C:\wamp64\www`, `/var/www/html`, `~/Sites`, `~/Projects`, `~/Development`, `~/code`, `~/www`, `~/laragon/www`, dan folder induk dari lokasi bridge dijalankan. Nama folder dicocokkan toleran terhadap huruf besar/kecil serta pemisah `_`/`-`.
2. **Hostname → folder.** `http://my-project.test`, `http://my-project`, `https://my_project/` (hostname single-label) mencari folder dengan nama yang sama, varian `_`/`-`/tanpa pemisah, nama `package.json`/`composer.json`, atau subfolder satu level di bawah web root. Hostname `.localhost`, `.test`, `.local`, `.internal`, `.lan`, `.home.arpa`, `.localdomain`, IP lokal, dan hostname kustom di file `hosts` yang mengarah ke loopback/jaringan lokal juga dikenali.
3. **Port → project.** Untuk dev server tanpa path seperti `http://localhost:5173`, bridge mencocokkan proses yang mendengarkan di port itu (`netstat` + command line di Windows, `lsof`/`ss` di Unix), lalu memindai project di web root yang memakai port tersebut (script `dev`/`start`, `vite.config.*`, `.env`, atau port default framework).
4. **Cache.** Hasil yang pernah ditemukan disimpan di `~/.opencode-inspector/projects.json`; kegagalan tidak disimpan agar deteksi otomatis mencoba lagi.

Project yang belum ketemu bisa diarahkan dengan `INSPECTOR_WEB_ROOTS`. Saat pindah ke halaman project lain, sesi aktif ikut menyesuaikan; sesi lama tetap tersimpan di daftar sesi.

Framework dikenali dari `package.json` / `composer.json` dan file penanda (`artisan`, `index.php`, `wp-config.php`, `index.html`, dll.), lalu bridge mem-probe dev URL untuk status Online/Offline.

### Elemen & highlight proses

- **Pilih elemen / Pilih ulang** menyuntikkan picker ke tab aktif. Picker menangkap `tag`, `id`, `classes`, `selector` CSS unik, teks singkat, atribut terpilih, `rect`, URL/title halaman, dan thumbnail screenshot bila `captureVisibleTab` diizinkan. Elemen di dalam open shadow DOM disimpan beserta `shadowPath` lintas shadow root.
- Panel elemen berada tepat di atas kolom instruksi dan bisa diciutkan. Tombol **Hapus** (X) membersihkan pilihan.
- **Pilih banyak:** aktifkan **Banyak** sebelum memilih (semua klik menambah dan picker tetap aktif sampai **Esc** atau **Selesai**), atau **Shift+klik** di halaman walau toggle mati. Daftar elemen tampil berurutan di panel, bisa di-scroll dengan tinggi terbatas, tiap elemen bisa dibuka detailnya atau dihapus, dan panelnya bisa diciutkan/dibuka lagi lewat tombol panah di ringkasan. Semua elemen dikirim dalam satu blok `<element_context>` bernomor.
- Begitu instruksi dikirim, halaman target menampilkan kotak highlight dan label fase (mis. *Menerapkan perubahan*) di elemen tersebut sampai eksekusi selesai, gagal, atau dihentikan. Overlay disimpan background (service worker Chrome / event page Firefox) di `storage.session` dan disuntik ulang setelah halaman selesai dimuat, jadi tetap ada saat refresh atau reload HMR. Overlay juga mencari ulang selector-nya bila elemen baru dirender belakangan. Hanya ada satu highlight aktif per tab; memilih elemen lain lalu mengirim prompt baru memindahkan highlight ke elemen terbaru tanpa menumpuk highlight lama.
- Side panel/sidebar menampilkan penanda `Diproses` di panel elemen dan chip `Disorot` di atas kolom instruksi.
- Akses situs: `localhost`/`127.0.0.1` diizinkan lewat `host_permissions`; domain dev lain meminta izin situs saat tombol ditekan (`optional_host_permissions`) — Chrome menampilkan dialog izin, Firefox meminta izin saat klik **Pilih elemen** (atau bisa diaktifkan dari `about:addons`).

### Pertanyaan dari OpenCode

OpenCode V2 mengirim tool `question` sebagai *form* (`metadata.kind === "question"`). Side panel/sidebar menampilkan form yang masih menunggu sebagai kartu di atas kolom instruksi; status sesi berubah menjadi **Menunggu jawaban**. Kamu bisa memilih salah satu opsi, menulis jawaban sendiri bila field mengizinkan jawaban bebas, lalu menekan **Kirim jawaban**, atau **Lewati** untuk membatalkannya.

<table>
  <tr>
    <td width="58%" valign="middle">

- Mendukung field pilihan tunggal, multi-pilih, teks, angka, dan ya/tidak.
- Jawaban dikirim lewat `session.form.reply`; **Lewati** memakai `session.form.cancel`.
- Kartu muncul langsung dari event `form.created` dan hilang saat `form.replied` / `form.cancelled`.
- Kalau panel di-reload atau koneksi tersambung ulang, form yang masih menunggu dipulihkan lewat `session.form.list` (resync).

    </td>
    <td width="42%" align="center"><img src="docs/screenshots/question-form.png" width="250" alt="Kartu pertanyaan OpenCode dengan opsi jawaban"><br><sub>Pertanyaan dari tool <code>question</code></sub></td>
  </tr>
</table>

### Percakapan

- Pesan user tampil dengan chip konteks: Elemen, Screenshot, Konteks tambahan, atau Ringkasan sesi sebelumnya.
- Balasan asisten hanya menampilkan blok yang bermakna: baris aktivitas tool ringkas (ikon, nama tool, ringkasan path/command, status spinner/check/error) dan teks markdown streaming. Klik baris tool untuk membuka input/output.
- Konten reasoning tetap diproses untuk menentukan fase, tetapi tidak dirender ke percakapan.
- Indikator fase heuristik: Menganalisis elemen → Mencari source code → Membaca file → Menyusun perubahan → Menerapkan perubahan → Menjalankan tes → Selesai / Gagal / Dihentikan.
- **Perubahan file**: bar collapsible di atas composer berisi file termodifikasi (`+additions/−deletions`) dari `session.diff`; tiap balasan juga menampilkan chip file dari snapshot langkah.
- **Permission card** muncul saat OpenCode meminta izin (`permission.asked`): *Izinkan sekali*, *Selalu izinkan*, *Tolak*.
- **Sesi OpenCode hilang**: banner muncul dengan riwayat cache tetap terlihat. Tombol **Lanjutkan dengan ringkasan** membuka sesi OpenCode baru yang membawa ringkasan konteks pada instruksi berikutnya.

### Konteks sesi

Indikator di samping judul sesi aktif menampilkan `terpakai / batas context window` (mis. `12K / 200K`) dengan cincin persentase. Nilainya diambil dari `experimental.session.contextUsage` OpenCode lewat RPC `session.context`, lalu disimpan di cache sesi. Indikator diperbarui saat resync, setiap langkah selesai, eksekusi selesai, ganti model, dan saat berpindah sesi. Warna berubah kuning mulai 80% dan merah mulai 95%; tooltip berisi angka token persis.

### Model & sesi

- **Pemilih model** berupa tombol ringkas di kiri bawah kolom instruksi. Popover-nya memakai backdrop gelap + blur seperti dialog Pengaturan, berisi pencarian model, filter provider, daftar model per provider (model nonaktif/deprecated ditandai dan tidak bisa dipilih), chip varian untuk model aktif, tombol refresh, info *Default OpenCode* & *Default project*, serta aksi **Jadikan default project** / **Hapus default**.
- **Konteks tambahan** dibuka lewat tombol **Konteks** di bar bawah composer; **Screenshot** dilampirkan lewat chip di atas composer. Model tanpa dukungan gambar memblokir lampiran screenshot/gambar dengan peringatan; model tanpa tool calling memberi peringatan saat dipilih.
- **Gambar:** paste gambar dari clipboard ke kolom instruksi, drag & drop file gambar ke panel, atau klik tombol **Gambar** untuk memilih file. Pratinjau muncul di atas composer dan bisa dihapus satu per satu/sekaligus. Gambar besar di-downscale (maks. sisi 1600 px) sebelum dikirim sebagai `files` pada `session.prompt`.
- **Mode Plan / Build:** toggle di bar composer memilih agent OpenCode. **Build** (default) menerapkan perubahan; **Plan** hanya menganalisis dan menyusun rencana. Pada sesi lokal pilihan disimpan dan dipakai saat `session.create`; pada sesi OpenCode yang sudah ada memanggil `agent.switch` dan tersinkron lewat event `session.agent.selected`. Toggle dinonaktifkan selama sesi sedang berjalan.
- **Stop** (saat sesi berjalan) memanggil `session.interrupt`. `Enter` mengirim, `Shift+Enter` baris baru.
- **Switcher sesi** menampilkan judul, project, waktu update, preview pesan terakhir, status berjalan, dan penanda sesi OpenCode hilang; ada pencarian, **ganti nama**, **duplikat** (fork sesi OpenCode), **hapus salinan lokal**, dan **sesi baru**.
- **Hapus hanya menghapus salinan lokal** (metadata + cache). Sesi OpenCode di komputer tidak disentuh.
- **Resume setelah browser ditutup**: session dan timeline dimuat dari penyimpanan lokal lalu diverifikasi/disinkronkan dengan OpenCode. Jika sesi OpenCode sudah hilang, banner handoff muncul.

### Keamanan & privasi

- Bridge hanya mendengarkan di `127.0.0.1` (default port `47831`). Frame pertama wajib `auth` dengan token acak 32 karakter yang dibandingkan timing-safe; asal non-browser ditolak kecuali `chrome-extension://`, `moz-extension://`, dan `http://localhost`. Endpoint HTTP streaming untuk Firefox (`/http/stream` dan `/http/send`) memakai token serta allowlist origin yang sama.
- Token bridge dan konfigurasi tersimpan di `~/.opencode-inspector/bridge.json` (mode 0600), di luar repo. Jangan pernah commit file itu atau menempelkan token asli ke issue/screenshot.
- Kredensial OpenCode/provider tidak pernah dikirim ke extension; `models.list` hanya meneruskan field aman (tanpa `settings`, `headers`, `body`).
- Extension tidak menjalankan remote code; markdown dirender tanpa HTML mentah; semua skrip di-bundle dalam paket MV3. Semua data (sesi, timeline, pengaturan) tersimpan lokal di perangkat lewat `storage.local` (Chrome `chrome.storage.local` / Firefox `browser.storage.local`) dan IndexedDB.
- Kebijakan privasi untuk listing Chrome Web Store dan Firefox Add-ons ada di [`docs/privacy-policy.md`](docs/privacy-policy.md).

---

## Konfigurasi Bridge

| Variabel lingkungan | Default | Keterangan |
|---|---|---|
| `INSPECTOR_BRIDGE_PORT` | `47831` (atau dari `bridge.json`) | Port HTTP/WS di `127.0.0.1`. |
| `INSPECTOR_BRIDGE_HOST` | `127.0.0.1` | Alamat bind; biarkan lokal. |
| `INSPECTOR_BRIDGE_TOKEN` | dari `bridge.json` | Override token, mis. untuk otomasi. |
| `INSPECTOR_BRIDGE_CONFIG` | `~/.opencode-inspector/bridge.json` | Lokasi file konfigurasi. |
| `INSPECTOR_WEB_ROOTS` | daftar bawaan | Folder web root dipisah `;` (Windows) atau `:` (Unix). Jika diisi, hanya folder ini yang dipakai untuk deteksi project otomatis. |
| `INSPECTOR_PROJECT_CACHE` | `~/.opencode-inspector/projects.json` | Lokasi cache hasil deteksi project. |
| `INSPECTOR_OPENCODE_BIN` | otomatis dari PATH / CLI desktop | Path executable OpenCode (`opencode.exe`, `opencode-cli.exe`) untuk menyalakan layanan headless dari bridge. |

**Port sudah dipakai?** Biasanya bridge lain masih berjalan di terminal lain; pakai yang sudah ada. Untuk bridge kedua di port lain:

```powershell
# PowerShell
$env:INSPECTOR_BRIDGE_PORT = 47832; npm run bridge:start
```

```bash
# bash / Git Bash
INSPECTOR_BRIDGE_PORT=47832 npm run bridge:start
```

Lalu ubah Bridge WebSocket URL di Pengaturan menjadi `ws://127.0.0.1:47832/ws` (Firefox otomatis memakai port HTTP yang sama untuk `/http/stream` dan `/http/send`). Endpoint health: `GET http://127.0.0.1:47831/health` → `{ ok, service, version, opencode: { state, version } }`.

---

## Scripts

| Perintah | Fungsi |
|---|---|
| `npm run bridge` | Menjalankan Local Bridge dengan auto-reload (`tsx watch`). |
| `npm run bridge:start` | Menjalankan bridge tanpa watch. |
| `npm run ext:build` | Typecheck + build Chrome (`extension/dist`) dan Firefox (`extension/dist-firefox`). |
| `npm run ext:build:chrome` | Build Chrome saja ke `extension/dist`. |
| `npm run ext:build:firefox` | Build Firefox saja ke `extension/dist-firefox` (manifest `sidebar_action`, background event page). |
| `npm run ext:dev` | Mode pengembangan Vite + CRXJS untuk Chrome (HMR untuk side panel). |
| `npm run ext:dev:firefox` | Mode pengembangan Vite + CRXJS untuk Firefox (port 5175). |
| `npm run ext:package` | ZIP bersih Chrome + Firefox ke `release/` (`opencode-inspector-v<versi>.zip`, `opencode-inspector-firefox-v<versi>.zip`). ZIP ditulis dengan Node murni, jadi sama di Windows/Linux/macOS. |
| `npm run ext:package:chrome` / `ext:package:firefox` | Paket ZIP untuk salah satu browser saja. |
| `npm run icons` | Membangun ulang ikon 16/32/48/128 dari `design/icon-source.webp` (memakai `sharp`). |
| `npm run typecheck` | TypeScript check semua workspace. |
| `npm test` | Unit test Vitest untuk bridge + extension. |
| `npm run test:e2e` | E2E Playwright (Chromium + extension unpacked, fake bridge). |

---

## Testing

- **Unit** (`npm test`): 28 test bridge (deteksi project manual, `project.locate` via URL path / hostname single-label & `.test` / variasi nama folder & metadata / nested / port / cache, resolusi CLI OpenCode di balik shim `.cmd` Windows, auth/RPC/broadcast WebSocket, HTTP streaming transport Firefox + allowlist origin) + 73 test extension (reducer event OpenCode, konversi & merge timeline, context builder termasuk multi-elemen & lampiran gambar, session repository + migrasi `selectedElement`, progress mapper, normalisasi & validasi form pertanyaan, persistensi `tabId`/`shadowPath` seleksi, akses API lintas-browser `browser`/`chrome`, transport HTTP streaming bridge, pola origin izin situs, manifest Chrome/Firefox).
- **E2E** (`npm run test:e2e`): 12 test Playwright dengan Chromium persistent context, `extension/dist`, dan fake bridge in-process:
  1. alur side panel lengkap: onboarding → Pengaturan → streaming teks/tool/reasoning → Stop → ganti model + varian → seleksi elemen → delta konteks elemen → lampiran screenshot → blokir model non-vision → sesi baru/rename/duplikat/fork/hapus/switch + resync → indikator konteks sesi (`12K / 200K` → `128K` → `64K`);
  2. persistensi sesi, timeline, dan model setelah browser ditutup–dibuka lagi;
  3. sesi OpenCode hilang → banner → handoff `<session_handoff>` ke sesi OpenCode baru;
  4. bridge restart → reconnect → resync; token salah → pesan error; token benar → tersambung lagi;
  5. highlight proses: overlay muncul di elemen target, label fase mengikuti progres, tetap ada setelah halaman di-refresh, pindah ke elemen baru tanpa tumpang tindih saat prompt berikutnya, lalu hilang saat eksekusi selesai;
  6. form pertanyaan: pilih opsi, kirim jawaban bebas, pulihkan form yang menunggu setelah panel di-reload, lalu lewati (cancel);
  7. picker top-layer: modal `<dialog>.showModal()`, shadow DOM, multi-select dan Shift+klik;
  8. lampiran gambar composer: file picker, paste clipboard, drag & drop, hapus, lalu terkirim sebagai `files`; highlight proses hilang saat modal ditutup (baik `visibility`/`opacity` maupun `<dialog>` native);
  9. daftar banyak elemen: tinggi panel terbatas, daftar bisa di-scroll, detail per elemen, dan tombol minimize/expand;
  10. mode Plan & Build: `session.create` memakai agent `plan`, switch ke `build` via `agent.switch`, dan tersimpan di sesi yang sama;
  11. smoke: extension termuat dan side panel tampil.

Screenshot hasil E2E tersimpan di `e2e/screens/` (diabaikan git). Screenshot yang dipakai README ada di `docs/screenshots/`.

Build Firefox (`extension/dist-firefox`) juga diuji langsung di Firefox 162: `sidebar_action` terbuka sebagai sidebar nyata, koneksi ke bridge lewat HTTP streaming, permintaan izin situs + picker, relay seleksi ke panel, overlay proses (termasuk bertahan setelah reload), dan event page background berjalan. `e2e/fakeBridge.ts` mendukung transport WebSocket maupun HTTP streaming.

---

## Struktur Repositori

```
opencode-web-inspector/
├─ packages/protocol/          # Tipe + frame WebSocket/HTTP + validasi zod (bridge & extension)
├─ bridge/                     # Local Bridge (Node.js, Windows/macOS/Linux)
│  └─ src/
│     ├─ index.ts              # Entry: config, server, shutdown
│     ├─ opencodeCli.ts        # Resolusi executable CLI OpenCode (shim .cmd, PATH, desktop)
│     ├─ opencodeHost.ts       # @opencode/client: Service.ensure, RPC, event loop
│     ├─ projects.ts           # project.detect + project.locate (URL/hostname/port/cache)
│     ├─ wsServer.ts           # HTTP health + WS (Chrome) + HTTP streaming (Firefox) auth/RPC/broadcast + heartbeat
│     ├─ config.ts, errors.ts
│     └─ *.test.ts
├─ extension/                  # Chrome & Firefox MV3 (React 19 + TS + Vite + CRXJS)
│  ├─ manifest.config.ts       # Manifest Chrome (side_panel) + Firefox (sidebar_action)
│  ├─ icons/                   # Ikon PNG 16/32/48/128
│  └─ src/
│     ├─ background/index.ts   # Buka side panel/sidebar, relay seleksi, overlay proses persisten
│     ├─ content/picker.ts     # Picker elemen minimal (self-contained)
│     ├─ content/processOverlay.ts # Overlay highlight saat diproses (shadow DOM)
│     ├─ core/                 # bridgeClient, browserApi, httpBridgeSocket, timeline, context, progress, forms, repo, settings
│     ├─ app/store.ts          # Zustand store + orkestrasi async
│     └─ sidepanel/            # App + komponen + styles.css (dipakai side panel Chrome & sidebar Firefox)
├─ e2e/                        # Playwright config, fakeBridge (WS + HTTP streaming), specs, screens (ignored)
├─ docs/
│  ├─ privacy-policy.md        # Draf kebijakan privasi Chrome Web Store & Firefox Add-ons
│  └─ screenshots/             # Screenshot untuk README
├─ design/                     # Sumber ikon (icon-source.webp → icon-master.png)
├─ scripts/                    # build-icons.mjs, package-extension.mjs (ZIP Node murni, lintas OS)
└─ README.md
```

Ikon dibuat dengan `opencode/muse-image-2.0` dari mark OpenCode ditambah bracket inspeksi, lalu di-resize dengan `sharp`.

---

## Pemetaan API OpenCode V2

| Fitur | Operasi OpenCode (via `@opencode/client`) |
|---|---|
| Buat sesi | `session.create({ title, model, location: { directory } })` |
| Cek sesi | `session.get({ sessionID })` → 404 dipetakan ke `exists: false` |
| Konteks sesi | `experimental.session.contextUsage({ sessionID })` → `estimatedTotal` & `window.limit` |
| Riwayat | `message.list({ sessionID, limit, order })` |
| Kirim instruksi | `session.prompt({ sessionID, text, files, metadata, resume: true })` |
| Stop | `session.interrupt({ sessionID })` |
| Ganti model | `session.switchModel({ sessionID, model })` lalu `session.get` untuk verifikasi |
| Daftar agent | `agent.list({ location: { directory } })` (metadata agent disaring) |
| Ganti mode Plan/Build | `session.switchAgent({ sessionID, agent })` lalu `session.get` untuk verifikasi |
| Rename | `session.update({ sessionID, title })` |
| Duplikat | `session.fork({ sessionID })` |
| Modified files | `session.diff({ sessionID })` |
| Permission | `permission.list`, `permission.reply` |
| Form / pertanyaan | `session.form.list`, `session.form.reply`, `session.form.cancel`; event `form.created`, `form.replied`, `form.cancelled` |
| Provider & model | `provider.list`, `model.list`, `model.default` (per `location[directory]`) |
| Streaming | `event.subscribe({ types: [...] })` → frame `opencode.event` |
| Project | `project.locate({ url })` dan `project.detect({ directory })` (deteksi filesystem oleh bridge) |

Katalog model pada lokasi baru bisa sesaat kosong saat pemanasan; bridge melakukan retry singkat sebelum cache 30 detik diisi.

### Manajemen konteks & session

- **Session lokal** (`inspector.sessions` di `storage.local`): `id`, `title`, `projectId/Name`, `directory`, `opencodeSessionId`, `opencodeMissing`, `selectedElements` (tiap elemen termasuk `tabId` dan `shadowPath` bila ada; data lama `selectedElement` dimigrasikan), `lastSentElementFingerprint`, `handoffSummary`, `agent`, `model`, `modifiedFiles`, `diffFiles`, `executionHistory`, `lastMessagePreview`, `contextUsage`, `status`, `needsResync`, `createdAt`, `updatedAt`.
- **Timeline** di-cache di IndexedDB (`opencode-inspector` / store `timelines`), di-flush saat prompt terkirim, eksekusi selesai, dan handoff.
- **Sesi OpenCode dibuat malas (lazy)**: `session.create` dipanggil saat instruksi pertama dikirim (atau saat model diganti pada sesi yang sudah punya ID OpenCode). Memilih model sebelumnya hanya menyimpan pilihan lokal.
- **Judul** otomatis diambil dari instruksi pertama (maks. 52 karakter) lalu disinkronkan ke OpenCode; rename manual dikirim lewat `session.update`.
- **Delta konteks**: blok `<element_context>` hanya dikirim bila fingerprint (`selector + pageUrl + component`) berubah. Sumber kode tidak pernah dikirim utuh; OpenCode membaca file sendiri lewat tool. `<additional_context>` untuk catatan per instruksi. Screenshot `data:` URL di-downscale (maks. 260 px, JPEG).
- **Handoff**: ringkasan (judul, elemen terakhir, file termodifikasi, 10 item percakapan terakhir) dikirim sekali sebagai `<session_handoff>` saat sesi OpenCode baru dibuat.
- **Metadata `metadata.inspector`** disimpan pada pesan OpenCode (tidak terlihat oleh model) agar chip konteks bisa direkonstruksi saat resync.
- **Resolusi model default**: pilihan sesi → default project → model terakhir dipakai → default OpenCode.
- **Ganti model** diverifikasi lewat `session.get` setelah `session.switchModel`; UI menampilkan model yang benar-benar diterapkan OpenCode.

### Reconnect & resync

- WebSocket bridge (Chrome) dan HTTP streaming bridge (Firefox) memakai heartbeat aplikasi (server mengirim `ping` tiap 20 detik, client menjawab `pong`); koneksi basi (>55 detik tanpa frame) ditutup lalu disambung ulang.
- Reconnect memakai exponential backoff + jitter (0,6 dtk → 8 dtk). Token salah menghentikan retry dan menampilkan pesan *"Token ditolak Local Bridge"* sampai kredensial diperbaiki.
- Bridge menjalankan loop subscribe ke event stream OpenCode; bila layanan OpenCode restart, `Service.ensure()` dijalankan ulang dan status dikirim ke side panel/sidebar.
- Event OpenCode bersifat live-only tanpa replay, sehingga setiap `ready` / `server.connected` memicu resync: `session.get`, `session.messages` (200 pesan terbaru, diurutkan ulang), `session.diff`, `permission.list`, `form.list`, lalu digabung dengan item lokal (prompt gagal/tertunda, catatan lokal, assistant yang masih streaming).
- Event dari sesi non-aktif hanya memperbarui statusnya (`running`/`idle`/`error`/`interrupted`) dan menandai `needsResync`; timeline di-resync saat sesi dibuka.

---

## Batasan Saat Ini & Pengembangan Berikutnya

- **Picker minimal** belum mendeteksi component/source file (field `component: null`) dan thumbnail hanya tersedia bila `captureVisibleTab` diizinkan. Inspector penuh dapat menggantikannya lewat kontrak pesan runtime `{ type: 'inspector:selection', selection }` yang sama.
- **Highlight proses mengikuti selector CSS**: overlay mencari elemen lewat selector yang ditangkap picker. Kalau framework mengganti nama class/selector setelah HMR, overlay bisa berhenti menemukan elemen sampai selector yang sama muncul lagi. Overlay juga butuh izin akses situs yang sama dengan picker; bila izin dicabut, overlay tidak bisa disuntikkan tetapi panel tetap bekerja.
- **Deteksi project otomatis bersifat heuristik**: mengandalkan nama folder di web root, hostname `.test`, proses yang mendengarkan di port, atau konfigurasi port project. Project di luar web root atau dev server dengan port kustom tanpa jejak di config bisa menghasilkan `Project belum terdeteksi`; atur `INSPECTOR_WEB_ROOTS` atau buka URL dengan path yang sama dengan nama folder project. Jika beberapa project memakai port default yang sama, bridge memilih yang penanda project-nya paling baru diperbarui.
- **Hapus session tidak menghapus sesi OpenCode**; sesi OpenCode lama tetap ada di OpenCode.
- **Satu panel per window**: data tersimpan di `storage.local` / IndexedDB; side panel Chrome per window dan sidebar Firefox per window tidak sinkron realtime satu sama lain.
- **Resync mengambil 200 pesan terbaru**; riwayat lebih lama tetap berasal dari cache lokal bila ada.
- **Form/pertanyaan OpenCode disimpan di memori layanan OpenCode**, bukan di cache lokal. Panel memulihkannya lewat `form.list` setiap resync; kalau layanan OpenCode restart, form yang belum dijawab hilang dan tool akan gagal atau diulang oleh OpenCode.
- **Fase diturunkan heuristik** dari nama tool OpenCode, sehingga tool kustom bisa tampil dengan label fase yang kurang spesifik.
- **Auto-start OpenCode** memakai `@opencode/client/service` dengan CLI hasil resolusi bridge (`opencode.exe` di balik shim `opencode.cmd` npm di Windows, `opencode` di PATH Unix, atau CLI desktop sebagai cadangan), lalu menjalankannya sebagai `opencode serve --service` headless. OpenCode desktop tidak perlu dibuka. Jika CLI tidak ditemukan, header OpenCode merah dengan pesan error; set `INSPECTOR_OPENCODE_BIN`.
- **Tidak memakai `storage.sync`**; semua data lokal di perangkat.

---

## Troubleshooting

| Gejala | Penyebab & solusi |
|---|---|
| `Port 47831 sudah dipakai` | Bridge lain masih berjalan (mungkin di terminal lain). Pakai yang sudah berjalan, atau set `INSPECTOR_BRIDGE_PORT` ke port lain lalu sesuaikan URL di Pengaturan. |
| Pill Bridge merah, *"Token ditolak Local Bridge"* | Token di Pengaturan tidak sama dengan `token` di `~/.opencode-inspector/bridge.json`. Salin ulang dari terminal bridge. |
| Pill Bridge hijau, OpenCode merah padahal OpenCode desktop tidak dibuka | Bridge menyalakan layanan OpenCode headless sendiri. Cek pesan di tooltip/terminal bridge. Pastikan OpenCode CLI terpasang (`opencode --version` jalan di terminal; di Windows npm hanya membuat `opencode.cmd` dan bridge sudah mencari `opencode.exe` di baliknya), atau set `INSPECTOR_OPENCODE_BIN` ke lokasi `opencode.exe` / `opencode-cli.exe`. Port layanan yang bentrok dengan proses `opencode-cli` lain juga disebut di pesan error. |
| `Project belum terdeteksi` padahal halaman lokal terbuka | Pastikan folder project berada di web root yang dipindai (mis. `C:\laragon\www`, `htdocs`, `/var/www`, `~/Projects`, `~/Development`) atau set `INSPECTOR_WEB_ROOTS` ke folder induk project. Hostname single-label (`http://laminagroup_app/`), `.test` (`http://laminagroup_app.test`), variasi `_`/`-`/huruf besar-kecil, nama package/composer, dan hostname kustom di file `hosts` sudah dicocokkan otomatis. Restart bridge (`npm run bridge:start`) setelah update detector. |
| Project terdeteksi `Unknown` / tanpa dev URL | Folder tidak memiliki dependency framework yang dikenali (mis. hanya `package.json` kosong atau repo non-web). Project tetap bisa dipakai; OpenCode tetap bekerja penuh di folder tersebut. |
| Tombol Pilih elemen memunculkan pesan izin | Chrome/Firefox meminta izin akses ke origin halaman (selain localhost) saat pertama kali; setujui dialog/prompt izin. Di Firefox, izin situs bisa dicek di `about:addons` → **OpenCode Inspector** → **Izin**. Halaman `chrome://`, `about:`, `moz-extension://`, Web Store, atau PDF internal tidak bisa diinspeksi. |
| Firefox: sidebar tidak terbuka saat ikon diklik | Pastikan Firefox 140+ dan ekstensi dimuat dari `extension/dist-firefox/manifest.json`. Jika ikon belum di-pin, buka lewat menu ekstensi (puzzle) → **OpenCode Inspector**, atau **View → Sidebar → OpenCode Inspector**. |
| Firefox: ekstensi hilang setelah browser ditutup | Add-on dari `about:debugging` memang sementara. Untuk permanen: unggah `release/opencode-inspector-firefox-v<versi>.zip` ke addons.mozilla.org (**On your own**), install `.xpi` hasil signing lewat `about:addons` → ⚙️ → **Install Add-on From File…**. Alternatif khusus Developer Edition/Nightly/ESR: set `xpinstall.signatures.required=false` lalu install ZIP yang di-rename ke `.xpi`. |
| Firefox: Bridge terus *"Menyambung…"* / gagal tersambung | Firefox meng-upgrade `ws://` dari `moz-extension://` ke `wss://`, jadi build ini memakai HTTP streaming (`/http/stream` + `/http/send`) di port yang sama. Pastikan bridge dijalankan dari versi repo terbaru dan URL di Pengaturan memakai `ws://127.0.0.1:47831/ws`. |
| Screenshot tidak muncul | `captureVisibleTab` tidak diizinkan untuk halaman/konteks tersebut; elemen tetap terkirim tanpa thumbnail. |
| Model tidak muncul setelah ganti project | Klik tombol refresh di popover model atau tunggu `models.list` selesai (bridge retry otomatis untuk lokasi baru). |
| Session menampilkan *"Sesi OpenCode tidak ditemukan"* | Sesi OpenCode sudah dihapus/di-reset. Klik **Lanjutkan dengan ringkasan** untuk melanjutkan di sesi OpenCode baru. |

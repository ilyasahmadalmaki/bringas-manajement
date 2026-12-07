# BRINGAS MANAJEMENT — Reader Desktop v1 (Electron, Read-Only)

Reader desktop untuk membaca banyak channel YouTube sekaligus dari satu tabel.
**Read-only:** app ini hanya MEMBACA data lewat YouTube Data API v3 dan
YouTube Analytics API. Tidak ada upload, tidak ada live streaming, tidak ada
perubahan apa pun di channel Anda. Maksimal **10 channel**.

- **Status:** v1 — desain dikunci 2026-12-06
  (`../files/bringas-manajement-reader-design-v1.md`).
- **Stack:** Electron 30 (Windows / Mac / Linux, fokus utama Windows).
- **Cloud project:** 1 saja. Tanpa auto-create / clone project.
- **Kuota (aturan Google 2026 — 3 bucket terpisah):** **100 upload/hari**
  (bucket Video Uploads, 1 slot per `videos.insert`), **100 search/hari**
  (bucket Search Queries — app ini TIDAK memakai search), dan **10.000
  unit/hari** pool umum untuk semua endpoint lain (baca data, thumbnail 50
  unit, playlist, dll). Semua reset tengah malam Pacific =
  **15:00 WIB saat PST, 14:00 WIB saat PDT**. Aturan lama (upload makan
  pool) sudah kedaluwarsa sejak Des 2025 / Jun 2026.

> **Jangan masukkan secret/password apa pun ke file ini, ke chat, atau ke
> repositori.** Client Secret hanya dimasukkan lewat kolom Settings di dalam
> app, dan disimpan lokal di PC Anda. Jangan pernah mengetik password Google
> di dalam app — login selalu di halaman resmi Google di browser.

---

## 1. Yang ditampilkan

Satu tabel, satu baris per channel, 7 kolom:

| Kolom | Isi |
|---|---|
| Nama channel | Dari `channels.list` (`snippet.title`) |
| Jumlah video upload | `statistics.videoCount` |
| Terakhir video publik jam berapa | Video pertama playlist uploads, jam WIB |
| Jumlah draft | Video private + unlisted (OAuth pemilik, paginasi — tanpa `search.list`) |
| Subscriber | `statistics.subscriberCount`, atau `tersembunyi` bila disembunyikan |
| Jam tayang | Analytics: 28 hari + 12 bulan, beserta tanggal data terakhir (telat 1–2 hari) |
| Monet (perkiraan) | Sinyal API + toggle manual dari YouTube Studio > Earn — **bukan status resmi** |

Detail sumber API, biaya kuota tiap kolom, dan aturan kejujuran datanya ada di
dokumen desain (`../files/bringas-manajement-reader-design-v1.md` §3). Baca itu
dulu bila ada angka yang terlihat aneh — kebanyakan "keanehan" (Analytics
telat, subscriber tersembunyi, monet perkiraan) adalah perilaku resmi API,
bukan bug.

Status monet resmi yang authoritative: **YouTube Studio > Earn**.
Aplikasi ini TIDAK PERNAH menampilkan status monet sebagai fakta resmi.

---

## 2. Cara setup — 1 Cloud project (langkah-demi-langkah)

Lakukan sekali di awal. Semua langkah di bawah memakai akun Google Anda
sendiri, di browser.

### Langkah 1 — Buka Google Cloud Console

1. Buka browser, pergi ke **console.cloud.google.com**.
2. Login dengan akun Google Anda (akun yang sama dengan yang akan dipakai
   mengelola channel — boleh akun mana pun, yang penting Anda yang pegang).
3. Bila muncul pop-up / tur pengenalan, tutup saja.

### Langkah 2 — Buat project baru

1. Klik pemilih project di bar atas (tulisannya biasanya nama project lama
   atau `Select a project`).
2. Klik **New Project** (di jendela yang muncul, kanan atas).
3. Isi **Project name**, contoh: `Bringas Manajement`.
   Project ID terisi otomatis — biarkan apa adanya.
4. Klik **Create**. Tunggu sampai project selesai dibuat (beberapa detik),
   pastikan project yang aktif di bar atas sudah `Bringas Manajement`.

### Langkah 3 — Aktifkan YouTube Data API v3

1. Di menu kiri, buka **APIs & Services > Library**
   (atau ketik `Library` di kotak pencarian atas, pilih **API Library**).
2. Di kotak pencarian Library, ketik **YouTube Data API v3**.
3. Klik hasilnya (**YouTube Data API v3**).
4. Klik tombol **Enable**. Tunggu sampai tombol berubah menjadi **Manage**.

### Langkah 4 — Aktifkan YouTube Analytics API

1. Kembali ke **APIs & Services > Library**.
2. Ketik **YouTube Analytics API** di pencarian.
3. Klik hasilnya (**YouTube Analytics API**).
4. Klik **Enable**.

> Kedua API harus aktif. Data API saja tidak cukup untuk kolom jam tayang;
> Analytics API saja tidak cukup untuk kolom nama/subscriber/video.

### Langkah 5 — OAuth consent screen (External + Test users)

1. Di menu kiri, buka **APIs & Services > OAuth consent screen**.
2. Bila diminta memilih **User Type**, pilih **External**, lalu klik **Create**.
3. Isi form **App information**:
   - **App name:** `Bringas Manajement`
   - **User support email:** pilih email Anda dari dropdown.
   - **App logo:** kosongkan.
4. Isi **Developer contact information — Email addresses:** isi email Anda.
5. Klik **Save and Continue**.
6. Di halaman **Scopes**, klik **Save and Continue** tanpa menambah scope
   (scope diisi oleh app saat login, bukan di sini).
7. Di halaman **Test users**, klik **Add Users**:
   - Tambahkan **semua akun Google pemilik channel** yang akan dibaca app ini
     (maksimal 10 akun — batas Google untuk app yang masih berstatus Testing).
   - Satu akun per baris, klik **Add**, lalu **Save and Continue**.
   - **Penting:** akun yang TIDAK didaftarkan di Test users akan ditolak saat
     login dengan error `access_blocked` / `Error 403: access_denied`.
     Bila login gagal, cek dulu daftar ini sebelum mengutak-atik yang lain.
8. Di halaman ringkasan (**Summary**), klik **Back to Dashboard**.
   Status app akan tertulis **Testing** — itu normal dan cukup untuk v1.
   Jangan ajukan verifikasi Google (tombol Publish) untuk pemakaian sendiri.

### Langkah 6 — Buat OAuth Client ID tipe Desktop

1. Di menu kiri, buka **APIs & Services > Credentials**.
2. Klik **+ Create Credentials** (atas), pilih **OAuth client ID**.
3. Pada **Application type**, pilih **Desktop app**.
   (Bukan "Web application" — app ini login lewat loopback desktop.)
4. Isi **Name**, contoh: `Bringas Manajement Desktop`.
5. Klik **Create**.
6. Akan muncul pop-up berisi **Your Client ID** dan **Your Client Secret**.
   Salin keduanya — Anda akan memasukkannya ke Settings app di langkah 7.
   Bila pop-up tertutup tanpa sempat menyalin, klik nama client yang baru
   dibuat di daftar Credentials — Client ID dan Client Secret ada di sana
   dan bisa dilihat ulang kapan pun.

### Langkah 7 — Masukkan Client ID + Client Secret ke Settings app

1. Jalankan app (lihat §3 di bawah).
2. Buka menu/tab **Settings**.
3. Tempel **Client ID** ke kolom Client ID, dan **Client Secret** ke kolom
   Client Secret (placeholder kosong; jangan hardcode secret di kode).
4. Klik **Simpan**.
5. Client Secret disimpan lokal di PC Anda. Token OAuth disimpan
   **terenkripsi**: `safeStorage` Electron bila tersedia, fallback file
   terenkripsi AES-256-GCM dengan kunci mesin. **Tidak ada token plaintext
   di disk.** Jangan kirimkan nilainya ke siapa pun, jangan ditempel di
   chat, jangan di-commit ke Git.

Setelah langkah ini selesai, Anda bisa tambah channel (§4).

### Scopes (read-only saja)

- `https://www.googleapis.com/auth/youtube.readonly`
- `https://www.googleapis.com/auth/yt-analytics.readonly`
- `https://www.googleapis.com/auth/yt-analytics-monetary.readonly` (opsional,
  hanya untuk sinyal revenue; kalau ditolak, monet tetap diperkirakan dari
  `licensedContent`)

Tidak ada scope `youtube.upload` di v1 — reader tidak butuh izin upload.

### Upload video (v2.2)

Tombol **⬆ Upload Video** mengunggah video langsung ke channel yang dipilih (judul, deskripsi, privasi Publik/Unlisted/Private/Terjadwal + tanggal-jam publish, dengan konfirmasi eksplisit dan progress). Scope baru: `https://www.googleapis.com/auth/youtube.upload`. **Token lama tidak punya scope ini** — tiap channel yang ditambahkan sebelum v2.2 harus **login ulang sekali** (tombol "Login Ulang" di form upload, atau Tambah Channel lagi dengan akun pemilik channel itu); token baru otomatis membawa scope upload. Biaya: **1 slot dari 100 slot upload harian** (bukan dari pool 10.000 — upload ditolak kalau slot hari ini habis). `youtube.upload` adalah scope sensitif: di status **Testing** upload jalan untuk Test users; untuk pemakaian publik perlu verifikasi Google.

### Upload video — field lengkap (v2.2.2)

Form upload sekarang membawa metadata lengkap: **thumbnail custom** (JPG/PNG, maks 50 MB, rekomendasi 3840×2160 4K 16:9 — aturan YouTube 2026; dipasang via `thumbnails.set` setelah video ter-upload, +50 unit; kalau thumbnail gagal, video tetap ter-upload dan app melaporkannya sebagai sukses parsial, bukan upload gagal), **tag** (pisah koma, total maks 500 karakter — kelebihan dipotong dengan pemberitahuan), **kategori** (dropdown 15 kategori standar, default Music), **bahasa video & audio** (id/en, default id), **konten AI/altered** (checkbox → `status.containsSyntheticMedia` — DIDUKUNG `videos.insert` sejak 30 Okt 2024 menurut Revision History YouTube Data API v3), **dibuat untuk anak-anak** (default bukan; kalau ya, komentar/notifikasi dibatasi YouTube), **lisensi** (YouTube standar / Creative Commons), **izinkan embed** dan **statistik publik terlihat** (default ON). Biaya: **1 slot upload + 50 unit pool kalau pakai thumbnail + 50 unit pool kalau pilih playlist** (ditampilkan di form sebelum upload; upload ditolak kalau slot hari ini habis atau pool tidak cukup untuk thumbnail/playlist).

---

## 3. Cara jalanin (di PC)

### Syarat

- **Node.js 18 atau lebih baru** (cek dengan `node --version`).
  Bila belum ada, install dari nodejs.org (pilih LTS), lalu tutup dan buka
  ulang terminal.
- Windows 10/11 (fokus v1), atau Mac / Linux untuk pengembangan.

### Pengembangan (jalankan dari source)

Di folder project ini (`bringas-manajement-electron/`):

```bash
npm install
npm start
```

- `npm install` — install dependensi (sekali, atau tiap kali `package.json`
  berubah).
- `npm start` — menjalankan app Electron (`electron .`, jendela desktop
  terbuka).
- `npm test` — menjalankan unit test untuk logika murni di `src/lib/`
  (YouTube, Analytics, quota, time, monet) tanpa membuka jendela.
  Perintahnya `node --test test/*.test.js` dengan fetch di-mock — tanpa akun Google
  asli. Test harus lolos sebelum build. (Bentuk `node --test test/` tidak jalan
  di Node 24 — direktori dianggap modul; dipakai glob eksplisit.)

### Build `.exe` (Windows x64)

```bash
npm run build
```

- Build memakai **electron-builder**, target **Windows x64, NSIS**
  (`electron-builder --win --x64`), nama installer
  `BRINGAS MANAJEMENT-Setup-<versi>.exe`.
- Hasil build ada di folder `dist/`.
- **JANGAN klaim `.exe` sudah jadi kalau perintah ini belum dijalankan di
  Windows dan hasilnya belum diuji install di PC.** Build `.exe` (NSIS,
  win x64) hanya di PC Windows, jangan di VM Linux. Build di Linux/Mac
  tidak membuktikan `.exe` Windows jalan. Sampai ada build Windows yang
  teruji, jalankan app dari source dengan `npm start`.

---

## 4. Cara tes dengan 1 channel dulu

Jangan langsung tambah 10 channel. Urutan tes yang benar:

1. Jalankan app (`npm start`), buka **Settings**, pastikan Client ID +
   Client Secret sudah tersimpan.
2. Klik **Tambah Channel**. Browser sistem terbuka ke halaman login Google.
   - Login dengan **akun pemilik channel pertama** (akun yang sudah
     didaftarkan sebagai Test user di §2 langkah 5).
   - Beri izin read-only yang diminta. Bila muncul peringatan "Google hasn't
     verified this app", itu normal untuk app berstatus Testing milik sendiri:
     klik **Advanced**, lalu **Go to Bringas Manajement (unsafe)**.
     Peringatan ini hanya muncul karena app belum diverifikasi Google —
     Anda yang membuatnya untuk diri sendiri.
   - Setelah izin diberikan, browser kembali ke app (loopback
     `127.0.0.1`) dan channel muncul di tabel.
3. Tekan **Refresh** pada baris channel itu. Periksa ketujuh kolom:
   - Nama benar, jumlah video masuk akal.
   - "Terakhir video publik" cocok dengan video terakhir yang Anda upload
     (jam WIB).
   - Subscriber tampil angka, atau `tersembunyi` bila memang disembunyikan.
   - Jam tayang menampilkan 2 angka + **tanggal data terakhir**
     (tanggal itu 1–2 hari sebelum hari ini — itu normal).
   - Jumlah draft masuk akal (private + unlisted Anda).
   - Monet menampilkan toggle manual — atur sesuai YouTube Studio > Earn.
4. Periksa label di atas tabel: **sisa kuota hari ini** dan
   **terakhir refresh (jam WIB)**.
5. Tutup app, buka lagi: tabel harus menampilkan data cache dengan label
   `data cache — <tanggal jam>` (bukan kosong, bukan seolah-olah baru).
   Cache snapshot dipakai saat offline / API gagal (ditandai "cache").
6. Bila 1 channel sudah benar semua, tambah channel ke-2, lalu berikutnya.
   Ulangi langkah login per akun pemilik channel.

---

## 5. Cara export CSV

1. Pastikan tabel sudah ter-refresh (data terbaru, bukan cache lama — tekan
   Refresh bila ragu).
2. Klik tombol **Export CSV** (di atas tabel).
3. Pilih lokasi simpan. File berisi 1 baris per channel dengan kolom yang
   sama seperti tabel, ditambah kolom `terakhir_refresh_wib` dan
   `monet_manual` (nilai toggle manual) supaya hasil export tidak disalahartikan
   sebagai status resmi.
4. Buka di spreadsheet (Excel / Google Sheets). Angka jam tayang dalam jam
   (1 desimal); tanggal data terakhir Analytics ikut tercantum di kolom
   `jam_tayang_data_terakhir`.

---

## 6. Cara baca label cache / kuota

Label-label ini sengaja dibuat eksplisit — jangan abaikan:

- **`Terakhir refresh: HH:MM:SS WIB`** (per baris + global di atas tabel):
  kapan angka baris itu terakhir diambil dari API. Bila sudah lama,
  tekan Refresh.
- **`Data cache — <tanggal, jam> (X menit lalu)`**: angka yang tampil
  berasal dari simpanan lokal, bukan dari panggilan API barusan. Cocok
  untuk melihat sekilas; tekan Refresh untuk angka terbaru.
- **`Kuota hari ini: X / 10.000 unit (sisa Y)`**: pemakaian Data API hari
  ini (tanggal Pacific). Reset **tengah malam Pacific = 15:00 WIB (PST)
  / 14:00 WIB (PDT)**. Bila sisa menipis, refresh massal diblokir otomatis
  dengan pesan yang menjelaskan sisa + jam reset.
- **`Panggilan Analytics hari ini: N`**: panggilan Analytics API (kuota
  terpisah dari 10.000 unit Data API — jangan dijumlahkan).
- **`Data Analytics s.d. <tanggal>`** (di kolom jam tayang): tanggal terakhir
  data Analytics tersedia. Angka setelah tanggal itu belum ada — normal.
- **`Monet (perkiraan)`**: kolom ini perkiraan + toggle manual. Jangan
  dibaca sebagai status resmi YouTube.

### Playlist di form upload (v2.3)

Form upload punya dropdown **Playlist** berisi playlist milik channel tujuan (diambil tiap ganti channel, 1 unit per muat). Pilih playlist → video otomatis dimasukkan ke playlist itu setelah ter-upload (**+50 unit pool**). Kalau gagal masuk playlist (mis. playlist dihapus / izin kurang), upload tetap dianggap berhasil dan app menampilkan pesan jelas — tambah manual di YouTube Studio.

**Scope playlist — baca ini:** `playlistItems.insert` **TIDAK bisa** pakai scope `youtube.upload` (dokumen resmi YouTube: butuh `youtube` / `youtube.force-ssl` / `youtubepartner`). Karena itu app meminta scope **`https://www.googleapis.com/auth/youtube`** sejak v2.3. **Token lama (dibuat sebelum v2.3) tidak punya scope ini** — dropdown playlist akan terkunci dengan catatan "Playlist belum aktif" sampai channel itu **login ulang sekali** (tombol "Login Ulang" di form upload, login dengan akun Google pemilik channel). Login ulang sekali mengaktifkan upload + playlist sekaligus; channel baru otomatis sudah punya keduanya.

Dengan asumsi tiap channel rata-rata 100 video dan draft dihitung penuh
(1 unit playlist + 1 unit batch status per 50 video):

- 1 channel ≈ **7 unit** Data API per refresh full.
- 10 channel ≈ **±70 unit** per refresh full.
- Auto-refresh 10 menit selama 12 jam ≈ **±5.040 unit/hari**.

Bila channel Anda rata-rata 1.000 video, matikan hitung draft per channel
atau naikkan interval auto-refresh — kalau tidak, jatah bisa tembus.
Hitungan lengkap + asumsi ada di dokumen desain §5.

### Biaya per panggilan

| Panggilan | Biaya |
|---|---|
| `channels.list` | 1 unit |
| `playlistItems.list` | 1 unit |
| `videos.list` | 1 unit |
| `videos.insert` (upload) | 1 slot dari bucket 100/hari (BUKAN pool) |
| `thumbnails.set` | 50 unit (pool) |
| `playlists.list` | 1 unit (pool) |
| `playlistItems.insert` | 50 unit (pool) |
| YouTube Analytics `reports.query` | 0 unit (kuota terpisah) |
| `search.list` | 1 slot dari bucket 100/hari — **DILARANG dipakai** |

Draft dihitung dari uploads playlist + `videos.list` per batch 50 ID,
jauh lebih murah daripada `search.list`. Refresh massal diblokir kalau
kuota hari ini tidak cukup.

---

## 7. Troubleshooting

### `quotaExceeded` / "kuota habis"

- **Artinya:** jatah 10.000 unit/hari dari project Anda habis.
- **Yang dilakukan app:** refresh diblokir sebelum mengirim panggilan,
  dengan pesan sisa kuota + jam reset.
- **Yang Anda lakukan:** tunggu reset **15:00 WIB (PST) / 14:00 WIB (PDT)**.
  Jangan membuat project baru untuk mengakali kuota (dilarang — lihat
  desain §2). Untuk menghemat: matikan hitung draft per channel besar,
  naikkan interval auto-refresh, atau refresh 1 channel saja, bukan semua.

### "Slot upload hari ini habis (100/100)"

- **Artinya:** bucket Video Uploads (100 `videos.insert`/hari) sudah penuh.
  Ini TERPISAH dari pool 10.000 unit — pool Anda bisa jadi masih longgar.
- **Yang Anda lakukan:** tunggu reset **15:00 WIB (PST) / 14:00 WIB (PDT)**.
  Cek pemakaian di header app ("Upload Hari Ini: X/100").

### Token expired / login diminta ulang / `invalid_grant`

- **Artinya:** refresh token tidak berlaku lagi (umumnya karena Anda
  mencabut akses app di akun Google, atau token lama tidak dipakai
  berbulan-bulan).
- **Yang Anda lakukan:** hapus channel itu dari app, lalu tambah ulang
  (login Google lagi). Tidak ada yang perlu diubah di Cloud Console.
  Bila sering terjadi, periksa di akun Google Anda:
  **myaccount.google.com > Security > Third-party access** — pastikan
  `Bringas Manajement` masih ada di daftar.

### `access_blocked` / `Error 403: access_denied` saat login

- **Penyebab paling umum:** akun Google yang login **tidak terdaftar
  sebagai Test user** di OAuth consent screen (app masih berstatus Testing).
- **Yang Anda lakukan:** kembali ke §2 langkah 5, tambahkan akun itu ke
  Test users, tunggu beberapa menit, coba login lagi.
- Bila sudah terdaftar tapi tetap gagal, periksa: project yang aktif di
  Cloud Console adalah project yang Client ID-nya Anda masukkan ke Settings
  (bukan project lain).

### Subscriber tampil `tersembunyi`

- **Bukan bug.** Pemilik channel menyembunyikan jumlah subscriber, dan API
  tidak memberi angka pengganti. App menampilkan `tersembunyi` dengan benar.
  Tidak ada cara resmi untuk mengetahui angka itu dari API.

### Jam tayang kosong / `belum ada data`

- **Channel baru / belum ada penonton:** Analytics memang belum punya data.
  Tampilkan `belum ada data` — bukan `0 jam`.
- **Channel sudah lama tapi kosong:** periksa akun yang login — Analytics
  hanya bisa dibaca dengan token **pemilik channel** (scope
  `yt-analytics.readonly`). Token akun lain tidak bisa membaca Analytics
  channel ini.
- **Tanggal data terakhir tertinggal 1–2 hari:** normal. Jangan refresh
  berulang-ulang — angkanya tidak akan lebih baru sebelum Google
  memperbarui datanya.

### Jumlah draft terlihat salah

- Definisi v1: draft = **private + unlisted**. Video yang dijadwalkan
  (scheduled, private sampai waktu tayang) ikut terhitung sebagai private.
- Bila angkanya jauh lebih besar dari perkiraan Anda: periksa video unlisted
  lama (mis. video yang pernah di-unlist) — semuanya terhitung.
- Bila kolom ini membuat refresh terasa lambat/mahal (channel ribuan video),
  matikan toggle **"hitung draft"** di baris channel itu — kolom menampilkan
  `—` dan refresh jadi jauh lebih murah.

### App terbuka tapi tabel kosong

- Itu tampilan awal sebelum refresh pertama — tekan **Refresh**.
  Bila sebelumnya sudah ada data, app menampilkan cache dengan labelnya.
  Bila cache pun kosong, berarti belum pernah ada refresh yang berhasil:
  ikuti §4 dari langkah 1.

---

## 8. Struktur project

```
main.js               Electron: window, menu, IPC, OAuth loopback, refresh
preload.js            contextBridge — API aman saja
renderer.js           UI: tabel sortable, search, detail, settings
index.html            Layout
styles.css            Tema dark neon cyberpunk (cyan #22d3ee + magenta)
src/lib/youtube.js    Data API (pure, bisa di-unit-test)
src/lib/analytics.js  Analytics API (pure)
src/lib/quota.js      QuotaLedger 10.000/hari (pure)
src/lib/time.js       Format WIB id-ID (pure)
src/lib/monet.js      Perkiraan monetisasi (pure)
src/lib/store.js      Channel + cache snapshot JSON di userData (pure fs)
src/lib/tokenStore.js Enkripsi token: safeStorage / AES-GCM fallback
src/lib/oauth.js      Bangun auth URL + tukar code (pure helper)
test/                 node:test, fetch di-mock — tanpa akun Google asli
```

Desain lengkap: `../files/bringas-manajement-reader-design-v1.md`.

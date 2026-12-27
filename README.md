# thisisummam — Audio Playback Speed Changer

Aplikasi web berbasis browser untuk mengubah kecepatan putar audio dari **-5.0x hingga +5.0x** (termasuk pemutaran terbalik / *reverse*), mempratinjau gelombang suara (*waveform*) secara interaktif, dan mengekspor hasilnya ke format **MP3**, **WAV**, atau **OGG**. Seluruh proses *decoding*, pengaturan kecepatan, hingga *encoding* berjalan langsung di sisi klien (*client-side*) menggunakan **Web Audio API** dan **FFmpeg.wasm**, sehingga file tidak diunggah ke server dan aplikasi tetap dapat berjalan secara offline setelah aset dimuat.

<img src="assets/preview (1).avif" alt="Preview" width="100%" />

## Fitur Utama

* **Rentang Kecepatan Luas (-5.0x hingga +5.0x)**: Slider presisi dengan kelipatan `0.1x` dan label mode otomatis sesuai nilai kecepatan (`Reverse`, `Slower`, `Normal`, `Faster`, `Silent`). Dilengkapi tombol reset cepat `1.0x Normal` (dan *double-click* pada slider untuk kembali ke `1.0x`).

* **Mode Reverse & Pitch Natural**: Nilai di bawah `0.0x` membalik urutan audio (*reverse*). Perubahan *pitch* mengikuti kecepatan pemutaran. Nilai `0.0x` (*Silent*) dinonaktifkan saat konversi dengan peringatan otomatis.

* **Konversi Batch Multi-File (Hingga 50 File)**: Mendukung unggah banyak file sekaligus (*drag & drop* maupun *Browse Files*) dengan batas maksimal **50 file** per antrean dan ukuran **400 MB** per file. Pemrosesan dilakukan secara berurutan (*sequential*) agar penggunaan memori tetap aman.

* **Pilihan Format Output**: Ekspor hasil konversi ke **MP3** (default), **WAV**, atau **OGG**. Pengaturan kecepatan dan format output berlaku untuk seluruh file di dalam antrean.

* **Unduh Satuan atau Arsip ZIP**: File yang sudah selesai dapat diunduh satu per satu melalui ikon unduh pada baris antrean, atau diunduh seluruhnya sekaligus sebagai file `.zip` (`thisisummam_audio_<speed>x_<jumlah>files.zip`) tanpa dependensi kompresi eksternal.

* **Pratinjau Audio & Waveform Interaktif**: Menampilkan bentuk gelombang audio 140 *bar* berbasis `<canvas>` lengkap dengan indikator progres, waktu berjalan (`MM:SS` / `H:MM:SS`), tombol `Play/Pause`, serta dukungan *seek* dengan klik/geser maupun tombol panah keyboard (`ArrowLeft` / `ArrowRight`).

* **Dukungan Format Audio Luas & FFmpeg.wasm Fallback**: Mencoba *decode* native browser melalui `AudioContext.decodeAudioData` terlebih dahulu, lalu otomatis beralih ke **FFmpeg.wasm** (termasuk argumen *demuxer* khusus untuk format mentah/*headerless*).

* **Berjalan Offline & Hemat Bandwidth**: Aset inti `ffmpeg-core.js` dan `ffmpeg-core.wasm` disimpan ke Cache Storage browser (`uac-ffmpeg-v2`) dengan *fallback* CDN jsDelivr apabila file lokal gagal dimuat.

* **Perlindungan Memori Otomatis**: Mengestimasi ukuran WAV perantara berdasarkan `deviceMemory` dan jenis perangkat (mobile/desktop) sebelum *rendering* agar tab browser tidak *crash*.

* **Manajemen Antrean & Pembatalan**: Menampilkan status per file (nomor urut, *spinner* progres dengan persentase, centang hijau saat selesai, penanda *Settings changed* jika kecepatan/format diubah setelah konversi, atau pesan error spesifik), tombol `Clear All`, tombol hapus per file, dan tombol `Cancel` saat proses batch berlangsung.

* **Umpan Balik Audio (SFX)**: Memainkan efek suara klik (`click.mp3`) secara global pada setiap tombol dan kontrol interaktif yang aktif.

<img src="assets/preview (2).avif" alt="Preview" width="100%" />

## Tampilan & Desain Antarmuka

Antarmuka mengusung gaya modern dengan kontras tinggi, sudut membulat (`22px` pada panel utama, `999px` pada tombol kapsul), serta efek *glow* biru elektrik yang konsisten di seluruh elemen interaktif.

### Tema Gelap & Terang

| Token / Elemen | Dark Mode (Default) | Light Mode | 
| ----- | ----- | ----- | 
| Latar Belakang (`--bg`) | `#000000` | `#eef3fa` | 
| Panel Utama (`--panel`) | `#000000` dengan border `#2a6adf` | `#ffffff` dengan border `#8eb4ef` | 
| Teks Utama (`--fg`) | `#ffffff` | `#0d1526` | 
| Teks Sekunder (`--muted`) | `#c5ccd8` | `#3d4d66` | 
| Aksen Aktif (`--active-a` / `--active-ring`) | `#1a4ed8` / `#6aa2ff` | `#2b6bff` / `#7eb0ff` | 
| Gradien Waveform (`--wave-1` → `--wave-2`) | `#123a9c` → `#6aa2ff` | `#1d4fd7` → `#7eb0ff` | 
| Status Error / Peringatan (`--danger`) | `#ffb4b4` | `#b42318` | 

Perpindahan tema disimpan di `localStorage` (`uac-theme`) dan menggunakan **View Transitions API** dengan efek *reveal* gradien radial serta gelombang cahaya (`.theme-wave`) yang memancar dari posisi tombol tema yang diklik. Pada browser tanpa dukungan View Transitions API, tersedia *fallback* transisi warna halus, dan seluruh animasi otomatis dinonaktifkan jika sistem mengaktifkan `prefers-reduced-motion: reduce`.

&lt;p align=&quot;center&quot;&gt;
&lt;img src=&quot;preview(3).avif&quot; alt=&quot;Tampilan Light Mode thisisummam Audio Playback Speed Changer&quot; width=&quot;100%&quot; /&gt;
&lt;/p&gt;

> **[Placeholder Screenshot: `preview(3).avif`]**
> Ambil tangkapan layar aplikasi dalam **Light Mode** untuk memperlihatkan kontras latar biru-putih lembut (`#eef3fa`), panel putih, tombol aktif biru cerah, serta angka indikator kecepatan biru solid.

### Tipografi & Tata Letak Responsif

* **Font**: `Plus Jakarta Sans` (bobot `400`–`800` via `@fontsource/plus-jakarta-sans`) dengan *fallback* `"Inter", ui-sans-serif, system-ui, sans-serif`.

* **Angka Tabular**: Menggunakan `font-variant-numeric: tabular-nums` pada angka kecepatan, ukuran file, indeks antrean, dan penunjuk waktu agar tidak bergeser saat nilainya berubah.

* **Tata Letak Desktop**: Lebar kontainer maksimal `1220px`, menggunakan *grid* dua kolom seimbang (`1fr 1fr`) untuk panel input/antrean di kiri dan panel kecepatan di kanan, diikuti kartu progres/waveform serta dua tombol aksi penuh di bawah.

* **Tata Letak Mobile (`<= 860px`)**: Header menumpuk vertikal dengan tombol kontrol yang membungkus otomatis (*flex-wrap*), panel berubah menjadi satu kolom, serta tinggi minimal panel dan ukuran font disesuaikan agar nyaman digunakan di layar sentuh.

&lt;p align=&quot;center&quot;&gt;
&lt;img src=&quot;preview(4).avif&quot; alt=&quot;Kartu progres konversi batch dan pratinjau waveform interaktif&quot; width=&quot;100%&quot; /&gt;
&lt;/p&gt;

> **[Placeholder Screenshot: `preview(4).avif`]**
> Ambil tangkapan layar bagian **kartu progres & waveform** saat proses konversi batch sedang berjalan atau selesai, memperlihatkan *progress bar* keseluruhan, tombol `Cancel`, kanvas gelombang suara berwarna biru bergradien, tombol `Play/Pause`, nama file aktif, serta durasi (`00:00 / 00:00`).

&lt;p align=&quot;center&quot;&gt;
&lt;img src=&quot;preview(5).avif&quot; alt=&quot;Tampilan responsif mobile pada layar kecil&quot; width=&quot;420&quot; /&gt;
&lt;/p&gt;

> **[Placeholder Screenshot: `preview(5).avif`]**
> Ambil tangkapan layar tampilan **mobile** (lebar `<= 860px`, misalnya `390×844`) yang menunjukkan susunan satu kolom pada header, *dropzone*, panel kecepatan, dan tombol aksi.

## Format Audio

### Format Output

| Format | Codec / Mode | Pengaturan | MIME Type | Keterangan | 
| ----- | ----- | ----- | ----- | ----- | 
| **MP3** *(default)* | `libmp3lame` (via FFmpeg.wasm) | Bitrate `192k` | `audio/mpeg` | Stereo, kompatibel luas | 
| **WAV** | 16-bit PCM (*encoder* internal JS) | Lossless sesuai *sample rate* sumber | `audio/wav` | Tanpa kompresi ulang | 
| **OGG** | `libvorbis` (via FFmpeg.wasm) | Kualitas `-q:a 5` | `audio/ogg` | Ukuran efisien, kualitas baik | 

### Format Input yang Diterima

Pemilih file dan validator `src/lib/audio/formats.ts` menerima seluruh tipe MIME `audio/*` serta daftar ekstensi dari berbagai kategori:

* **Uncompressed / PCM / Studio**: `.wav`, `.wave`, `.bwf`, `.bwav`, `.rf64`, `.w64`, `.aiff`, `.aif`, `.aifc`, `.pcm`, `.lpcm`, `.raw`, `.dsf`, `.dff`, `.dsd`, `.au`, `.snd`, `.voc`, `.caf`, `.mka`

* **Lossless**: `.flac`, `.alac`, `.wmal`, `.ape`, `.wv`, `.tta`, `.aal`, `.shn`, `.tak`, `.ofr`, `.ofs`, `.ogx`, `.ralf`

* **Lossy & Container Media**: `.mp3`, `.mp2`, `.mp1`, `.mpa`, `.aac`, `.adts`, `.ogg`, `.oga`, `.opus`, `.wma`, `.asf`, `.mpc`, `.mp+`, `.mpp`, `.amr`, `.awb`, `.ra`, `.ram`, `.rm`, `.rmvb`, `.webm`, `.weba`, `.m4a`, `.m4b`, `.m4r`, `.mp4`, `.3gp`, `.3g2`, `.3ga`

* **Sony ATRAC / Hi-MD**: `.at3`, `.aa3`, `.oma`, `.omg`, `.hma`

* **Surround / Cinema / Dolby / DTS**: `.dts`, `.dtshd`, `.dtsma`, `.ac3`, `.eac3`, `.ec3`, `.thd`, `.truehd`, `.atmos`, `.damf`, `.mlp`

* **Speech / Telephony / ADPCM**: `.spx`, `.evrc`, `.qcp`, `.gsm`, `.g711`, `.g722`, `.g729`, `.alaw`, `.al`, `.ulaw`, `.ul`, `.mulaw`, `.nel`, `.flv`, `.adp`, `.adpcm`, `.ima`, `.dvi`

* **MIDI / Tracker / Chiptune**: `.mid`, `.midi`, `.kar`, `.rmi`, `.mod`, `.xm`, `.it`, `.s3m`, `.mt2`, `.mus` *(memerlukan synthesizer/SoundFont sehingga akan memunculkan pesan panduan konversi ke WAV/MP3/OGG)*

* **Audiobook**: `.aax`, `.aaxc`, `.aa` *(file dengan proteksi DRM tidak dapat didekode langsung di browser)*

* **Game Audio**: `.brstm`, `.bcstm`, `.bfstm`, `.bcwav`, `.bfwav`, `.cwav`, `.vag`, `.adx`, `.hca`, `.fsb`, `.wem`, `.bank`, `.uasset`, `.uexp`, `.ubulk`, `.uas` *(format proprietari/terenkripsi menampilkan panduan ekstraksi seperti `vgmstream`)*

## Arsitektur & Alur Pemrosesan

1. **Impor & Validasi (`src/components/converter.tsx`, `src/lib/audio/formats.ts`)** — Menyaring file non-audio, file melebihi `400 MB`, serta kelebihan di atas `50` file, sambil menampilkan notifikasi ringkas bila ada file yang dilewati.

2. **Decode (`src/lib/audio/convert.ts`, `src/lib/audio/ffmpeg-decode.ts`)** — Mencoba `AudioContext.decodeAudioData`. Jika gagal, aplikasi memuat **FFmpeg.wasm** dan mengonversi audio menjadi WAV 16-bit (`pcm_s16le`), lalu mencampurkan (*downmix*) kanal di atas 2 ke stereo agar kompatibel di semua pemutar.

3. **Render Kecepatan (`src/lib/audio/convert.ts`, `src/lib/audio/resample.ts`)** — Membalik sampel secara *chunked* jika kecepatan bernilai negatif (`< 0`), kemudian merender kecepatan baru menggunakan `OfflineAudioContext` dengan *fallback* resampler manual jika terjadi *timeout* atau ketidakcocokan durasi.

4. **Encode & Ekspor (`src/lib/audio/wav.ts`, `src/lib/audio/ffmpeg-decode.ts`, `src/lib/audio/zip.ts`)** — Mengemas buffer hasil render ke **WAV** langsung di JavaScript, atau ke **MP3** (`libmp3lame`, `192k`) dan **OGG** (`libvorbis`, `-q:a 5`) melalui **FFmpeg.wasm**. Untuk unduhan lebih dari 1 file, `buildZipBlob` menggabungkan semuanya menjadi arsip ZIP *uncompressed* (`STORE`) lengkap dengan *checksum* CRC-32 dan deduplikasi nama file.

## Struktur Repositori

```
thisisummam-audioplaybackspeed/
├── public/
│   ├── ffmpeg/
│   │   ├── ffmpeg-core.js          # Runtime inti FFmpeg.wasm lokal
│   │   └── ffmpeg-core.wasm        # Biner WebAssembly FFmpeg lokal
│   ├── click.mp3                   # Efek suara klik tombol interaktif
│   └── favicon.svg                 # Ikon situs SVG
├── src/
│   ├── components/
│   │   └── converter.tsx           # Komponen utama UI, antrean, waveform, & kontrol audio
│   ├── lib/
│   │   ├── audio/
│   │   │   ├── convert.ts          # Orkestrasi decode, reverse, render kecepatan, & encode
│   │   │   ├── ffmpeg-decode.ts    # Pemuat FFmpeg.wasm, cache offline, decode & encode MP3/OGG
│   │   │   ├── formats.ts          # Registri ekstensi input, opsi output, & pesan error format
│   │   │   ├── resample.ts         # Resampler manual & utilitas pembalik kanal
│   │   │   ├── speed.ts            # Format kecepatan, ukuran file, durasi, & batas memori
│   │   │   ├── wav.ts              # Encoder WAV 16-bit PCM & generator puncak waveform
│   │   │   └── zip.ts              # Pembuat arsip ZIP (STORE + CRC-32) tanpa dependensi
│   │   └── error-component.tsx     # Komponen fallback error route
│   ├── routes/
│   │   ├── __root.tsx              # Root HTML, metadata SEO, theme boot script, & SFX klik
│   │   └── index.tsx               # Halaman utama yang merender <Converter />
│   ├── routeTree.gen.ts            # Pohon rute otomatis TanStack Router
│   ├── router.tsx                  # Konfigurasi instance router
│   └── styles.css                  # Token tema dark/light, transisi radial, & layout responsif
├── eslint.config.mjs
├── package.json
├── tsconfig.json
├── vercel.json                     # Konfigurasi install & rewrite subpath /audioplaybackspeed/
└── vite.config.ts                  # Konfigurasi Vite, TanStack Start, Tailwind v4, & Nitro

```

## Teknologi yang Digunakan

* **Framework & Routing**: React `19.2`, TypeScript `5.7`, TanStack Start & TanStack Router

* **Build & Styling**: Vite `8.2`, Tailwind CSS `v4`, Plus Jakarta Sans (`@fontsource/plus-jakarta-sans`), Lucide Icons (`lucide-react`)

* **Pemrosesan Audio**: Web Audio API (`AudioContext`, `OfflineAudioContext`), `@ffmpeg/ffmpeg` (`0.12.15`), `@ffmpeg/core` (`0.12.9`), encoder WAV & ZIP internal (TypeScript murni)

* **Deployment**: Nitro (`preset: "vercel"`) dengan `base: "/audioplaybackspeed/"`

## Menjalankan Secara Lokal

### 1. Instalasi Dependensi

```
npm install

```

### 2. Mode Pengembangan

```
npm run dev

```

Server lokal berjalan di `http://localhost:8080/audioplaybackspeed/`.

### 3. Build Produksi & Pratinjau

```
npm run build
npm run preview

```

Pratinjau produksi berjalan di `http://127.0.0.1:8081/audioplaybackspeed/`.

### Skrip Tambahan

| Perintah | Fungsi | 
| ----- | ----- | 
| `npm run typecheck` | Menjalankan pengecekan tipe TypeScript (`tsc --noEmit`) | 
| `npm run lint` | Menjalankan pemeriksaan ESLint pada seluruh proyek | 
| `npm run format` | Memformat kode menggunakan Prettier | 

## Catatan Deployment (Vercel)

Proyek ini dikonfigurasi untuk berjalan di bawah *subpath* `/audioplaybackspeed/` (diatur di `vite.config.ts` dan `vercel.json`):

* `vercel.json` menyediakan aturan *rewrite* untuk `/audioplaybackspeed/assets/*`, `/audioplaybackspeed/ffmpeg/*`, `/audioplaybackspeed/favicon.svg`, dan `/audioplaybackspeed/click.mp3`.

* Perintah instalasi pada Vercel diatur menggunakan `npm install --omit=dev --no-audit --no-fund`.

## Daftar Aset Screenshot (`preview`)

Letakkan file screenshot berformat **AVIF** di direktori utama repositori (atau ubah atribut `src` pada tag `<img>` di atas jika ingin menaruhnya di folder seperti `assets/`):

| Nama File | Konten yang Disarankan | 
| ----- | ----- | 
| `preview(1).avif` | Tampilan utama **Dark Mode** dalam kondisi awal (*idle*) | 
| `preview(2).avif` | Mode **antrean multi-file** dengan *dropzone* kompak dan status item | 
| `preview(3).avif` | Tampilan utama dalam **Light Mode** | 
| `preview(4).avif` | Kartu progres konversi batch & **waveform** interaktif | 
| `preview(5).avif` | Tampilan responsif **mobile** (`<= 860px`) | 

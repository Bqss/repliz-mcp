# Deploy ke VPS untuk Hermes Agent

Hermes menjalankan MCP ini sendiri sebagai proses lokal (stdio). Jadi `repliz-mcp` cukup berada di **VPS yang sama dengan Hermes**. Tidak perlu port MCP terbuka atau PM2.

```
Client / Hermes Desktop ──> VPS: Hermes Agent ──stdio──> repliz-mcp ──HTTPS──> api.repliz.com
```

Semua langkah di bawah dikerjakan **di VPS**, kecuali jika kamu menyalin `.env` dari komputer lokal.

Diuji dengan Hermes Agent v0.23.1.

## Prasyarat

Login SSH ke VPS sebagai **user yang menjalankan Hermes**, lalu cek:

```bash
node -v            # minimal v20.12
git --version
hermes --version
```

Kalau `hermes` tidak ditemukan karena Hermes jalan di Docker, tetap ikuti langkah ini dan sesuaikan dengan bagian [Hermes di Docker](#hermes-di-docker).

## 1. Clone repo (di VPS)

Ganti `<URL_REPO>` dengan URL repository kamu.

```bash
cd ~
git clone <URL_REPO> repliz-mcp
cd repliz-mcp
```

*(Untuk repo private, gunakan URL SSH atau deploy key GitHub.)*

## 2. Siapkan `.env` & Build (di VPS)

```bash
cp .env.example .env
nano .env              # isi REPLIZ_ACCESS_KEY dan REPLIZ_SECRET_KEY
chmod 600 .env

npm ci
npm run build
npm test               # opsional, memakai API tiruan
pwd                    # catat path lengkap ini untuk langkah 3
```

Key bisa diambil dari dashboard Repliz: **Settings → Public API**. Jangan pernah commit file `.env`.

## 3. Daftarkan ke Hermes (di VPS)

Buka `~/.hermes/config.yaml`. Kalau `mcp_servers:` sudah ada, tambahkan `repliz:` di bawahnya, jangan membuat `mcp_servers:` kedua.

```yaml
mcp_servers:
  repliz:
    command: node
    args: ["/home/USER/repliz-mcp/dist/index.js"]   # hasil pwd + /dist/index.js
    trust: untrusted      # tool yang mengubah data minta persetujuan dulu
    timeout: 660          # upload video bisa sampai 10 menit
    env:
      REPLIZ_READ_ONLY: "true"   # mulai dari baca saja
```

- Gunakan **path lengkap**, bukan `~`.
- Key tidak perlu ditulis di sini — MCP membacanya dari `repliz-mcp/.env`.

## 4. Tes & muat ulang

```bash
hermes mcp test repliz
```

Harus muncul `Connected` dan **9 tool**.

### Muat ke Hermes

Di Hermes Desktop, pastikan yang aktif adalah koneksi ke VPS, lalu kirim `/reload-mcp` di chat atau buka sesi baru.

Kalau tool belum muncul, restart proses `hermes serve` di VPS sesuai cara kamu menjalankannya (systemd, tmux, dsb.). Kalau Hermes juga dipakai lewat Telegram, WhatsApp, atau Discord, jalankan `hermes gateway restart`.

Coba tanya: *"cek profil Repliz dan daftar akunnya"*.

## 5. Aktifkan posting

Setelah langkah 4 normal, ubah di `~/.hermes/config.yaml`:

```yaml
    env:
      REPLIZ_READ_ONLY: "false"
```

Jalankan lagi `hermes mcp test repliz` (**15 tool**, atau **16 tool** jika cleanup media self-hosted diaktifkan), lalu [muat ulang](#muat-ke-hermes).

Untuk percobaan pertama, jadwalkan **satu akun, beberapa hari ke depan**. Cek hasilnya di dashboard Repliz sebelum memakai banyak akun.

## Media (Gambar & Video)

Repliz hanya membutuhkan **URL HTTPS publik langsung** yang tetap bisa diakses sampai post berhasil terbit. Ada 3 opsi:

1. **Object storage (Cloudflare R2 / AWS S3 / Backblaze B2)** — paling ringan untuk disk VPS.
2. **Addon Storage Repliz** — gunakan tool `repliz_upload_media` (membaca file dari **VPS**, bukan komputer lokal). Batasi folder yang boleh di-upload lewat `.env`:
   ```env
   REPLIZ_UPLOAD_DIRS=/home/USER/media
   ```
3. **Self-hosted di folder VPS sendiri** — buat folder khusus (mis. `/srv/repliz-media`) dan sajikan lewat HTTPS:

   **Caddy** (SSL otomatis):
   ```caddyfile
   media.yourdomain.com {
       root * /srv/repliz-media
       file_server
   }
   ```

   **Nginx**:
   ```nginx
   server {
       listen 443 ssl;
       server_name media.yourdomain.com;
       root /srv/repliz-media;

       location / {
           autoindex off;
           try_files $uri =404;
       }
   }
   ```

   Simpan **hanya** aset posting publik di folder tersebut — jangan taruh `.env` atau file privat di sana.

### Cleanup otomatis media self-hosted

Kalau memakai opsi 3, tambahkan keduanya di `.env`:

```env
REPLIZ_MEDIA_DIR=/srv/repliz-media
REPLIZ_MEDIA_BASE_URL=https://media.yourdomain.com
```

File **hanya** dihapus jika:
- semua jadwal Repliz yang memakai URL-nya berstatus `success`,
- sudah melewati umur minimum (default `48` jam sejak publish **dan** modifikasi file),
- bukan symlink, dotfile, atau file non-media.

File `pending`, `process`, `error`, belum dirujuk jadwal mana pun, atau terlalu baru **tidak akan dihapus**. Jika paginasi API gagal/tidak lengkap, cleanup dibatalkan tanpa menghapus apa pun.

Dua cara menjalankannya:
- **Lewat Hermes** (saat `REPLIZ_READ_ONLY: "false"`): tool ke-16 `repliz_cleanup_local_media` otomatis muncul (preview dulu tanpa `confirm: true`).
- **Lewat cron VPS** (tanpa perlu approval Hermes):
  ```bash
  # Preview dulu (aman, tidak menghapus apa pun)
  cd ~/repliz-mcp && npm run cleanup

  # Hapus beneran
  cd ~/repliz-mcp && npm run cleanup -- --apply --min-age-hours=48
  ```
  Contoh cron harian jam 03:00:
  ```cron
  0 3 * * * cd /home/USER/repliz-mcp && /usr/bin/node dist/cleanup-cli.js --apply --min-age-hours=48 >> /home/USER/repliz-cleanup.log 2>&1
  ```

## Persetujuan & Cron Hermes

Dengan `trust: untrusted`, tool baca langsung jalan. Tool yang mengubah data (jadwalkan, ubah, ulangi, hapus, upload, cleanup) menunggu persetujuan di chat.

- Pilih setuju **sekali**. Kalau memilih *always*, tool itu tidak akan bertanya lagi.
- Mode YOLO atau `approvals.mode: off` mematikan persetujuan ini.

Di cron Hermes tidak ada yang bisa menyetujui, jadi tool tulis ditolak. Kalau memang mau posting otomatis tanpa persetujuan, batasi hanya tool yang diperlukan:

```yaml
    trust: full
    tools:
      include:
        - repliz_get_profile
        - repliz_list_accounts
        - repliz_list_schedules
        - repliz_get_schedule
        - repliz_create_schedule
```

Pengaturan ini berlaku untuk semua sesi Hermes, bukan cuma cron. Artinya posting bisa terbit tanpa kamu lihat dulu.

## Update versi

Di VPS:

```bash
cd ~/repliz-mcp
git pull
npm ci
npm run build
```

Setelah itu [muat ulang](#muat-ke-hermes).

## Hermes di Docker

Container hanya bisa melihat folder yang di-mount. Biasanya `~/.hermes` di VPS menjadi `/opt/data` di container, jadi clone repo di dalamnya:

1. Di langkah 1, clone ke `~/.hermes/repliz-mcp`.
2. Di langkah 2, isi `.env` dan build di `~/.hermes/repliz-mcp`.
3. Di langkah 3, isi `args` dengan path versi container: `["/opt/data/repliz-mcp/dist/index.js"]`.
4. Tes dengan `docker exec NAMA_CONTAINER hermes mcp test repliz`, lalu `docker restart NAMA_CONTAINER`.

Kalau mount-nya berbeda, cek dengan `docker inspect NAMA_CONTAINER --format '{{json .Mounts}}'`.

## Kalau bermasalah

| Gejala | Solusi |
|---|---|
| `Cannot find module .../dist/index.js` | Belum `npm run build`, atau path di `args` salah. Harus path lengkap, bukan `~` |
| `Repliz credentials are missing` | `.env` tidak ada di folder `repliz-mcp`, atau isinya kosong |
| `EACCES` atau `permission denied` pada `.env` | Pemilik file bukan user yang menjalankan Hermes. Perbaiki dengan `chown` |
| `Repliz returned 401` | Access Key atau Secret Key salah. Buat ulang di Repliz: **Settings → Public API** |
| `Repliz returned 402` | Plan atau kuota addon tidak cukup |
| `REPLIZ_MEDIA_DIR and REPLIZ_MEDIA_BASE_URL must be set together` | Isi keduanya di `.env`, atau kosongkan keduanya |
| Tool untuk posting tidak muncul | `REPLIZ_READ_ONLY` masih `true`, Hermes belum dimuat ulang, atau Hermes Desktop sedang memakai koneksi lokal |
| `The user did not approve...` | Permintaan ditolak atau tidak dijawab. Di cron memang selalu terjadi, lihat bagian cron |
| Posting berstatus `error` | Minta Hermes membaca `errorMessage`-nya, perbaiki isinya, lalu ulangi |

Kalau key bocor, buat yang baru di dashboard Repliz, ganti isi `.env` di VPS, lalu [muat ulang](#muat-ke-hermes).

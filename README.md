# repliz-mcp

MCP server untuk menjadwalkan posting ke Instagram, TikTok, Facebook, Threads, YouTube, dan platform lain lewat [Repliz API](https://api.repliz.com/public-json). Jalan lokal via stdio.

## Prasyarat

- Node.js `>=20.12`
- Plan Repliz **Premium** ke atas untuk penjadwalan (API Schedule & Addon)
- Media berupa **URL publik HTTPS** (bisa dari VPS sendiri, R2/S3, atau addon **Storage** Repliz)

## Setup

```bash
git clone <URL_REPO> repliz-mcp
cd repliz-mcp
npm ci
npm run build
cp .env.example .env   # isi REPLIZ_ACCESS_KEY dan REPLIZ_SECRET_KEY
chmod 600 .env
```

Claude Code:

```bash
claude mcp add repliz --scope user -- node /path/to/repliz-mcp/dist/index.js
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "repliz": {
      "command": "node",
      "args": ["/path/to/repliz-mcp/dist/index.js"]
    }
  }
}
```

Hermes Agent di VPS (termasuk setup media self-hosted & cron cleanup): lihat [DEPLOY.md](DEPLOY.md).

Key dibaca dari `.env` di folder ini (atau dari `env` pada config MCP client, yang akan menimpa nilai `.env`).

## Environment Variables

| Variable | Wajib | Default | Fungsi |
|---|---|---|---|
| `REPLIZ_ACCESS_KEY` | Ya | - | Access Key dari Repliz (**Settings → Public API**) |
| `REPLIZ_SECRET_KEY` | Ya | - | Secret Key dari Repliz |
| `REPLIZ_TIMEZONE` | Tidak | `Asia/Jakarta` | Zona waktu tampilan jadwal (IANA) |
| `REPLIZ_READ_ONLY` | Tidak | `false` | `true` = hanya daftarkan 9 tool baca |
| `REPLIZ_UPLOAD_DIRS` | Tidak | kosong | Allowlist folder (pisah koma) untuk `repliz_upload_media` |
| `REPLIZ_MEDIA_DIR` | Tidak | kosong | Folder lokal media self-hosted (wajib berpasangan dengan `REPLIZ_MEDIA_BASE_URL`) |
| `REPLIZ_MEDIA_BASE_URL` | Tidak | kosong | Base URL publik untuk `REPLIZ_MEDIA_DIR` (mengaktifkan cleanup) |

## Tool

| Tool | Fungsi |
|---|---|
| `repliz_get_profile` | Cek koneksi, plan, dan kuota addon |
| `repliz_list_accounts` | Daftar akun sosial media dan ID-nya |
| `repliz_get_account_statistics` | Statistik akun sekitar 30 hari terakhir |
| `repliz_list_schedules`, `repliz_get_schedule` | Kalender konten, status, alasan gagal, link posting |
| `repliz_list_destinations` | Board Pinterest, channel WhatsApp/Telegram, playlist YouTube, produk Shopee |
| `repliz_search_music` | Musik TikTok dan audio Instagram |
| `repliz_get_link_metadata` | Preview link untuk posting link Facebook |
| `repliz_list_files` | File, folder, dan sisa storage |
| `repliz_upload_media` * | Upload file lokal ke Repliz Storage, hasilnya URL publik |
| `repliz_create_schedule` * | Jadwalkan satu konten ke banyak akun, caption bisa beda per akun |
| `repliz_update_schedule`, `repliz_retry_schedule` * | Ubah atau ulangi posting |
| `repliz_delete_schedules`, `repliz_delete_files` * | Hapus, wajib `confirm: true` |
| `repliz_cleanup_local_media` ** | Hapus file media self-hosted yang semua jadwalnya sudah `success` & melewati umur minimum, wajib `confirm: true` |

\* Tidak tersedia kalau `REPLIZ_READ_ONLY=true`.
\*\* Hanya muncul kalau `REPLIZ_READ_ONLY=false` serta `REPLIZ_MEDIA_DIR` dan `REPLIZ_MEDIA_BASE_URL` diisi berpasangan. Bisa juga dijalankan lewat CLI/cron:

```bash
npm run cleanup                                # preview saja (aman)
npm run cleanup -- --apply --min-age-hours=48  # hapus beneran
```

## Pengaman

- Semua akun tujuan dicek dulu. Kalau satu saja tidak valid, tidak ada yang dijadwalkan.
- Jadwal di masa lalu ditolak, karena Repliz akan langsung menerbitkannya. Untuk posting langsung pakai `publishNow`.
- Permintaan yang mengubah data tidak pernah diulang otomatis, supaya tidak ada posting dobel.
- Upload hanya menerima gambar, video, dan PDF. Bisa dibatasi ke folder tertentu lewat `REPLIZ_UPLOAD_DIRS`.
- Cleanup media self-hosted hanya menghapus file yang **seluruh** jadwalnya berstatus `success` dan sudah melewati umur minimum, serta mengabaikan symlink, dotfile, dan file non-media. Jika paginasi API bermasalah, cleanup dibatalkan.
- Token akun sosial media dari Repliz tidak pernah diteruskan ke AI.

## Tes

```bash
npm test
```

Memakai API tiruan, tidak menyentuh akun asli.

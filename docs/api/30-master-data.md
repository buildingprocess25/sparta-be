# Spesifikasi API: Master Data (Cabang, Area, & Toko)

Modul ini menyediakan data master cabang, area, dan toko yang disinkronkan secara otomatis setiap hari pukul **01:00 WIB** (maupun manual) dari **SPARTA Login Portal** ke tabel lokal Building (`sparta_master_area`, `sparta_master_branch`, `sparta_master_store`, dan `sparta_master_sync_state`).

Semua endpoint di bawah prefix `/api/master-data` memerlukan sesi pengguna Building yang terautentikasi (`apiAuthMiddleware`).

> Lihat juga [Panduan Integrasi SPARTA Login & Master Data](../sparta-login-integration.md).

---

## 1. Master Cabang & Area

### `GET /api/master-data/branches`
Mengambil daftar master cabang lokal hasil sinkronisasi Portal.

- **Query Parameters**:
  - `activeOnly`: `"true"` (opsional) — hanya tampilkan cabang dengan `is_active = true`.
  - `search`: `string` (opsional) — filter pencarian kode/nama cabang.
- **Response `200 OK`**:
  - `{ "status": "success", "data": [...] }`

### `GET /api/master-data/areas`
Mengambil daftar master area dari `sparta_master_area`.

- **Query Parameters**:
  - `activeOnly`: `"true"` (opsional).
- **Response `200 OK`**:
  - `{ "status": "success", "data": [...] }`

### `POST /api/master-data/sync-branches`
Memicu sinkronisasi master area & cabang dari Portal ke database Building secara manual, sekaligus menjalankan backfill `branch_code` / `covered_branch_code` pada tabel operasional terkait.

- **Otorisasi**: Hanya role yang mengandung `SUPER HUMAN` atau `STORE & BRANCH CONTROLLING`. Role lain ditolak dengan `403 Forbidden`.
- **Request Body (JSON, opsional)**:
  ```json
  {
    "fullSync": false
  }
  ```
- **Response `200 OK`**: Mengembalikan ringkasan jumlah area/cabang yang disinkronkan, hasil backfill, serta daftar nama cabang yang belum terpetakan ke master (jika ada).

---

## 2. Master Toko

### `GET /api/master-data/stores`
Mengambil daftar master toko lokal dari `sparta_master_store`.

- **Query Parameters**:
  - `branchCode`: `string` (opsional) — filter berdasarkan kode cabang resmi (contoh: `KZ01`).
  - `branchName`: `string` (opsional) — filter berdasarkan nama/alias cabang.
  - `search`: `string` (opsional) — filter pencarian kode atau nama toko.
  - `activeOnly`: `"true"` (opsional) — hanya tampilkan toko dengan `is_active = true`.
  - `limit`: `number` (opsional, positif) — batasi jumlah baris yang dikembalikan.
- **Response `200 OK`**:
  - `{ "status": "success", "data": [...] }`

### `GET /api/master-data/stores/:code/validate`
Memvalidasi apakah kode toko terdaftar dan aktif pada `sparta_master_store`.

- **Path Parameters**:
  - `code`: kode toko (contoh: `T968`).
- **Response `200 OK`**:
  ```json
  {
    "status": "success",
    "data": {
      "valid": true,
      "existsInMaster": true,
      "isActive": true,
      "masterSynced": true,
      "store": { "...": "..." }
    }
  }
  ```
  - Catatan: jika `sparta_master_store` belum pernah disinkronkan (`masterSynced: false`), endpoint mengembalikan `valid: true` agar operasional tetap aman selama masa transisi.

### `GET /api/master-data/stores/:code`
Mengambil detail satu toko dari `sparta_master_store`. Mengembalikan `404 Not Found` jika kode toko tidak ditemukan.

### `POST /api/master-data/sync-stores`
Memicu sinkronisasi master toko (`GET /v1/master/stores?moduleId=building`) secara manual.

- **Otorisasi**: Hanya role yang mengandung `SUPER HUMAN` atau `STORE & BRANCH CONTROLLING`. Role lain ditolak dengan `403 Forbidden`.
- **Request Body (JSON, opsional)**:
  ```json
  {
    "fullSync": false
  }
  ```
- **Response `200 OK`**: `{ "status": "success", "data": { "storesSynced": 123, "syncedAt": "..." } }`

---

## 3. Status Sinkronisasi

### `GET /api/master-data/sync-status`
Menampilkan status sinkronisasi terakhir (waktu sync, jumlah record, jumlah kegagalan beruntun, dan error terakhir bila ada) untuk entitas `areas`, `branches`, dan `stores`, beserta informasi cabang yang belum terpetakan.

---

## 4. Pengaruh Environment Flag pada Modul Terkait

- **`STORE_MASTER_SOURCE`** (default: `portal`):
  - Pada `/api/maintenance-stores`, bila `portal` dan `sparta_master_store` tidak kosong, daftar toko dibaca dari `sparta_master_store` (`is_active = true`, mengecualikan brand `LAWSON`). Jika `sparta_master_store` masih kosong atau diset ke `maintenance`, sistem membaca database Maintenance lama.
- **`VALIDATE_STORE_CODE_AGAINST_MASTER`** (default: `false`):
  - Jika `true`, input toko baru pada `/api/toko` menolak `kode_toko` yang belum terdaftar atau tidak aktif di `sparta_master_store`.

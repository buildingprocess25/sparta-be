# Dokumentasi Integrasi SPARTA Login Portal & Master Data (SPARTA Building)

Dokumen ini menjelaskan arsitektur, perubahan skema/kode, kontrak API, konfigurasi environment, serta panduan aktivasi produksi untuk integrasi **SPARTA Building** (`sparta-be` dan `sparta-fe`) dengan **SPARTA Login Portal** (`login-sparta`).

---

## 1. Keputusan Arsitektur yang Disepakati

1. **Satu Portal untuk Karyawan & Kontraktor (`login-sparta`)**
   - Seluruh pengguna Building—baik karyawan Alfamart maupun kontraktor—tetap masuk melalui satu portal (`login-sparta`).
   - Kolom `User.employeeId` (NIK) di Portal bersifat opsional (`nullable`), dan sinkronisasi user dari Building (`POST /v1/admin/users/sync`) tidak mewajibkan NIK agar akun kontraktor dan user lama tetap berjalan lancar.
2. **Aturan Coverage Cabang Lokal Building Dipertahankan (`user_branch_coverage`)**
   - Building tetap mempertahankan tabel lokal `user_branch_coverage` untuk membatasi cakupan kerja operasional di dalam cabang induk yang digabung (misalnya pembagian area kerja di dalam induk **Cikokol / `KZ01`** dan **Cileungsi 2 / `JZ01`**), sementara kode cabang resminya (`branch_code` dan `covered_branch_code`) diselaraskan dengan Master Cabang Portal.
   - Sesuai kontrak Portal (`login-sparta/docs/integration/module-sso-contract.md`), pembatasan internal ini hanya menyaring akses di dalam cabang induk dan tidak menggantikan kode cabang resmi Alfamart.
3. **Katalog Jabatan Building di Portal (`ModuleRole`)**
   - Ke-24 jabatan Building didaftarkan di katalog `ModuleRole` Portal agar admin Portal hanya memilih jabatan yang valid.
   - Jabatan urutan ke-1 adalah `BRANCH BUILDING SUPPORT` (default non-admin yang aman).
   - Jabatan admin modul (`isModuleAdmin = true`) adalah `STORE & BRANCH CONTROLLING SPECIALIST` (urutan 23) dan `BUILDING & MAINTENANCE SUPER HUMAN` (urutan 24).

---

## 2. Ringkasan Implementasi per Tahap (Branch `development`)

### Tahap 1 — SSO v2 Identity Linking & S2S Sync
- **Perubahan Skema (`user_cabang`)**:
  - Menambahkan kolom `sparta_user_id` (`text`, nullable) dan `employee_id` (`text`, nullable) beserta partial index `idx_user_cabang_sparta_user_id` dan `idx_user_cabang_employee_id`.
  - Kedua kolom sengaja **tidak dibuat `UNIQUE`** karena satu user Building dapat memiliki lebih dari satu baris di `user_cabang` (multi-cabang / multi-role).
- **Alur SSO Callback & Resolve (`sso.service.ts`, `sso.controllers.ts`, `sso.controller.ts`)**:
  - Mendukung kontrak payload v2 (`contractVersion`, `spartaUserId`, `employeeId`, `email`, `fullName`, `branch`, `branchCode`, `access`) maupun payload v1 selama transisi.
  - Menolak login jika daftar `access` Portal tidak memuat `"building"` (`sso_no_access`).
  - Urutan pencarian akun lokal: `spartaUserId` → `employeeId` → `email_sat`. Setelah cocok, sistem otomatis menyimpan `sparta_user_id` dan memperbarui email bila berubah (dengan proteksi agar tidak bentrok dengan user Portal lain).
  - Menolak akun dengan status `is_active = false` (`user_inactive`).
- **Sinkronisasi Admin Building → Portal (`user-cabang.service-factory.ts`, `user-cabang.service.ts`)**:
  - Menyimpan `spartaUserId` yang dikembalikan `POST /v1/admin/users/sync` ke seluruh baris email terkait di `user_cabang`.
  - Memanggil `POST /v1/admin/users/sync-delete` **hanya** ketika baris terakhir untuk user tersebut dihapus.
- **Frontend (`sparta-fe`)**:
  - `app/auth/page.tsx` memetakan kode error SSO (termasuk `sso_no_access` dan `user_inactive`).
  - `context/SessionContext.tsx` menyimpan identitas portal (`sparta_user_id`, `employee_id`).

### Tahap 2 — Centralized Provisioning & Pemutusan Sesi Instan
- **Endpoint Penerima Event Portal (`POST /api/sparta/provisioning`)**:
  - Memverifikasi header `x-sparta-timestamp` (toleransi ±5 menit) dan `x-sparta-signature` (`sha256=` HMAC-SHA256 atas `${timestamp}.${rawBody}`) menggunakan `rawBody` asli yang ditangkap di `src/app.ts`.
  - Mengembalikan `503` jika `SPARTA_PROVISIONING_SECRET` belum diset, `401` jika tanda tangan tidak valid/kedaluwarsa, dan `409` jika perubahan email bentrok dengan akun lain.
- **Perilaku per Jenis Event (`provisioning.service.ts`)**:
  - `access.granted`: membuat akun baru di `user_cabang` jika belum ada (mapping `USER` → `BRANCH BUILDING SUPPORT`), atau mengaktifkan kembali akun yang ada (`is_active = true`) tanpa menimpa role spesifik user multi-role/multi-cabang.
  - `user.updated`: memperbarui `sparta_user_id`, `employee_id`, `email_sat`, `nama_lengkap` tanpa mengubah `jabatan` atau `cabang` lokal; menyinkronkan email baru ke baris `auth_session` yang sedang aktif (`syncEmailForActiveSessions`).
  - `access.revoked` & `user.deactivated`: mengatur `is_active = false` (tanpa menghapus histori proyek) dan langsung memutus semua sesi aktif di `auth_session` beserta eviksi `authenticatedUserCache`.
  - Idempoten melalui kolom `last_provisioned_at`: event yang lebih lama atau sama dengan perubahan terakhir dibalas `200` (`ignored` / `stale_event`).
- **Portal (`login-sparta`)**:
  - Migrasi `20261130100000_building_module_roles` dan `seed.ts` mendaftarkan 24 jabatan Building.
  - Skrip aktivasi URL provisioning: `apps/api/prisma/ops/provisioning-building.sql` dan `apps/api/src/scripts/set-provisioning-url.ts --module=BUILDING`.
- **Frontend (`sparta-fe`)**:
  - `app/users/page.tsx` menampilkan badge status **Aktif** / **Nonaktif** dan **Dikelola SSO**, mengunci field identitas yang dikelola Portal (`email_sat`, `nama_lengkap`, `employee_id`) untuk user yang sudah terhubung `sparta_user_id`, dan menggunakan SweetAlert2 (`Swal.fire`) untuk notifikasi.

### Tahap 3 — Master Cabang & Area Sync
- **Tabel Master Lokal**:
  - `sparta_master_area`, `sparta_master_branch`, dan `sparta_master_sync_state` (dibuat otomatis lewat `masterBranchRepository.ensureSchema()`).
- **Penyelarasan `branch_code` pada Tabel Operasional**:
  - Kolom `branch_code` (nullable) ditambahkan pada `user_cabang`, `toko`, `projek_planning`, `dc_project`, `dc_archive_project`, dan `spk_backdate_branch_policy`.
  - Kolom `covered_branch_code` (nullable) ditambahkan pada `user_branch_coverage`.
- **Mekanisme Sinkronisasi & Backfill (`master-branch.service.ts`)**:
  - Menarik `GET /v1/master/areas` dan `GET /v1/master/branches` menggunakan `updatedSince` dari `meta.syncedAt` terakhir.
  - Memetakan nama cabang lama ke cabang aktif/induk dengan urutan: `code` → `name` → `aliases` (diutamakan cabang `is_active = true`).
  - Menjalankan backfill `branch_code` / `covered_branch_code`, mencatat nama cabang yang belum terpetakan di `last_error` / log (`listUnmappedBranchNames`), dan mencetak alert error setelah gagal >= 2 kali berturut-turut.
  - Dijadwalkan otomatis setiap hari pukul **01:00 WIB** di `src/index.ts`, serta dapat dipicu manual lewat `POST /api/master-data/sync-branches` dan tombol **Sync Cabang** di halaman manajemen user FE (`app/users/page.tsx`).

### Tahap 4 — Master Toko Sync
- **Tabel Master Lokal**:
  - `sparta_master_store` (`sql/schema/01_tables/sparta_master_store.sql` + `masterStoreRepository.ensureSchema()`).
- **Mekanisme Sinkronisasi (`master-store.service.ts`)**:
  - Menarik `GET /v1/master/stores?moduleId=building` dengan `updatedSince` setiap hari pukul **01:00 WIB** (setelah sync cabang selesai) atau manual lewat `POST /api/master-data/sync-stores` / tombol **Sync Toko** di FE.
- **Migrasi `maintenance-store` & Validasi `toko`**:
  - `maintenance-store.service-factory.ts`: jika `STORE_MASTER_SOURCE=portal` (default) dan `sparta_master_store` sudah terisi, daftar toko dibaca dari master lokal (toko aktif, mengecualikan `LAWSON`). Jika masih kosong, sistem fallback otomatis ke database Maintenance dengan log peringatan.
  - `toko.service.ts`: memperkaya response `toko` dengan data master (`master_store_verified`, `master_store_name`, `master_store_address`, `master_store_branch_code`, `master_store_is_active`). Jika `VALIDATE_STORE_CODE_AGAINST_MASTER=true`, pembuatan toko baru menolak kode toko yang tidak valid/nonaktif di `sparta_master_store`.

---

## 3. Konfigurasi Environment Variables

### Backend Building (`sparta-be`)
| Variable | Wajib | Default | Fungsi |
|---|---|---|---|
| `SPARTA_SSO_API_URL` | Ya | `http://localhost:10000` | Base URL API Portal untuk SSO exchange, user sync, dan master sync |
| `SPARTA_INTERNAL_API_KEY` | Ya | *(dev key di non-prod)* | API key internal untuk komunikasi S2S Building ↔ Portal |
| `SSO_JWT_SECRET` | Ya | *(dev secret di non-prod)* | Secret JWT sementara untuk `sso_payload` redirect callback → resolve |
| `SPARTA_PROVISIONING_SECRET` | Wajib untuk provisioning | *(kosong → HTTP 503)* | Secret HMAC-SHA256 minimal 32 karakter, harus identik dengan `SPARTA_PROVISIONING_SECRET_BUILDING` di Portal |
| `STORE_MASTER_SOURCE` | Opsional | `portal` | Sumber data modul maintenance-store (`portal` atau `maintenance` untuk rollback cepat) |
| `VALIDATE_STORE_CODE_AGAINST_MASTER` | Opsional | `false` | Set `true` jika ingin mewajibkan `kode_toko` terdaftar & aktif di `sparta_master_store` saat input toko baru |

### Portal (`login-sparta`)
| Variable | Fungsi |
|---|---|
| `SPARTA_PROVISIONING_SECRET_BUILDING` | Secret HMAC-SHA256 minimal 32 karakter (identik dengan `SPARTA_PROVISIONING_SECRET` di `sparta-be`) |
| `SPARTA_PROVISIONING_WORKER_ENABLED` | Set `true` agar worker Portal mengirim event provisioning ke URL modul yang terdaftar |

---

## 4. Checklist Aktivasi Produksi & Rollback

1. **Backup Database** produksi `sparta-be` dan `login-sparta`.
2. **Jalankan Migrasi Portal** `login-sparta` (`20261130100000_building_module_roles`) agar 24 jabatan Building masuk ke `ModuleRole`.
3. **Pasang Environment Variables** di produksi:
   - Samakan `SPARTA_PROVISIONING_SECRET` (`sparta-be`) dengan `SPARTA_PROVISIONING_SECRET_BUILDING` (`login-sparta`).
   - Pastikan `SPARTA_SSO_API_URL` dan `SPARTA_INTERNAL_API_KEY` sudah sesuai produksi.
   - Selama masa awal transisi, biarkan `VALIDATE_STORE_CODE_AGAINST_MASTER=false` terlebih dahulu.
4. **Deploy `sparta-be` dan `sparta-fe`** versi integrasi terbaru.
5. **Aktifkan URL Provisioning di Portal** (pilih salah satu):
   - Jalankan `apps/api/prisma/ops/provisioning-building.sql` (ganti `ROLLBACK` ke `COMMIT` setelah verifikasi), **atau**
   - Jalankan `set-provisioning-url.ts --module=BUILDING`.
6. **Jalankan Sinkronisasi Awal Manual** dari akun Super Human / Controlling di menu Manajemen User FE (atau API `/api/master-data`):
   - Klik **Sync Cabang** lalu periksa `/api/master-data/sync-status` bila ada nama cabang lama yang masih belum terpetakan untuk dibuatkan alias di Portal.
   - Klik **Sync Toko** dan pastikan `sparta_master_store` terisi sebelum mengaktifkan `VALIDATE_STORE_CODE_AGAINST_MASTER=true`.
7. **Verifikasi End-to-End** pada kondisi aman: login SSO user baru & existing, edit user di Portal memicu provisioning, nonaktif user langsung memutus sesi Building.

**Opsi Rollback Cepat (tanpa revert kode):**
- **Hentikan sementara pengiriman provisioning dari Portal:** set `"provisioningUrl" = NULL` pada baris `AppModule` dengan `id = 'BUILDING'`.
- **Kembalikan sumber master toko ke DB Maintenance lama:** ubah `STORE_MASTER_SOURCE=maintenance` di `sparta-be`.
- **Longgarkan validasi input kode toko:** ubah `VALIDATE_STORE_CODE_AGAINST_MASTER=false` di `sparta-be`.

---

## 5. Pengujian Otomatis

Seluruh rangkaian pengujian berikut telah dijalankan dan lulus pada branch `development`:

- **`sparta-be`**:
  - `npm run typecheck`
  - `npm run test:sso` (13 test unit & integrasi SSO)
  - `npm run test:provisioning` (7 test unit & integrasi Provisioning)
  - `npm run test:master-branch` (4 test unit & integrasi Master Branch & Area)
  - `npm run test:master-store` (5 test unit & integrasi Master Store)
- **`sparta-fe`**:
  - `npx next typegen && npx tsc --noEmit`
- **`login-sparta`**:
  - `pnpm --filter @sparta/api prisma:generate`
  - `pnpm --filter @sparta/api typecheck`
  - `pnpm --filter @sparta/api test` (12 file / 108 test)

---

## 6. Sisa Pekerjaan Lanjutan (Menunggu Pengembangan Portal)

1. **Endpoint Handover Toko Baru ke Portal (`POST /v1/master/stores/handover`)**: belum tersedia di `login-sparta`, sehingga pelaporan toko baru yang selesai serah terima dari Building ke Portal akan ditambahkan setelah endpoint Portal siap.
2. **Tahap 5 — Master Facilities (`GET /v1/master/facilities`)**: sinkronisasi master fasilitas DC untuk `dc_project` dan `dc_archive_project` akan dikerjakan setelah kontrak dan endpoint Master Facilities tersedia di `login-sparta`.

---

## Referensi Terkait
- Kontrak API Auth, SSO, & Provisioning Building: [docs/api/01-auth-sso.md](api/01-auth-sso.md)
- Kontrak API Master Data Building: [docs/api/30-master-data.md](api/30-master-data.md)
- Kontrak SSO & Provisioning Lintas Modul (`login-sparta`): `login-sparta/docs/integration/module-sso-contract.md`

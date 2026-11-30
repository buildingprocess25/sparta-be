# Spesifikasi API: Auth & SSO

Modul ini bertanggung jawab atas otentikasi pengguna, baik menggunakan metode OTP (One Time Password) yang dikirim ke email maupun integrasi _Single Sign-On_ (SSO).

---

## 1. Login OTP (Standard)

### `POST /api/auth/login`
Digunakan untuk meminta kode OTP ke email pengguna yang terdaftar.

- **Request Body (JSON)**:
  ```json
  {
    "email_sat": "string (format email, wajib)",
    "cabang": "string (wajib)",
    "user_cabang_id": "number (opsional, jika satu email memiliki banyak role)"
  }
  ```
- **Response**:
  - `200 OK`: Mengirimkan OTP ke email.
  - Jika email terdaftar lebih dari satu cabang/role dan `cabang`/`user_cabang_id` tidak disertakan, sistem akan meminta pengguna memilih role.

### `POST /api/auth/verify-otp`
Digunakan untuk memvalidasi token dan kode OTP.

- **Request Body (JSON)**:
  ```json
  {
    "email_sat": "string (format email, wajib)",
    "cabang": "string (wajib)",
    "user_cabang_id": "number (opsional)",
    "otp_token": "string (token yang didapat dari respons login)",
    "otp_code": "string (wajib, 6 digit angka numerik regex: /^\\d{6}$/)"
  }
  ```
- **Response**:
  - `200 OK`: Mengembalikan *user object* beserta token sesi.
  - `401 Unauthorized`: Jika OTP salah atau kedaluwarsa.

---

## 2. Single Sign-On (SSO)

Integrasi SSO dilakukan dengan **SPARTA Login Portal** (`login-sparta`) menggunakan kontrak SSO v2 (tetap kompatibel dengan v1). Portal mengarahkan pengguna dengan launch token sekali pakai ke backend Building, lalu frontend menyelesaikan pembuatan sesi lokal.

> Untuk panduan menyeluruh lintas tahap dan daftar environment variable, lihat [Panduan Integrasi SPARTA Login & Master Data](../sparta-login-integration.md) serta [Spesifikasi API Master Data](./30-master-data.md).

### `GET /api/auth/sso/callback`
Endpoint ini menerima token _launch_ dari SPARTA Login Portal.

- **Query Parameters**:
  - `token`: `string` (Launch token dari Portal)
- **Workflow / Response**:
  1. Memanggil `POST <SPARTA_SSO_API_URL>/v1/sso/exchange` dengan `moduleId: "building"`, `launchToken`, dan header `x-sparta-internal-key`.
  2. Menerima payload user (v2: `spartaUserId`, `employeeId`, `email`, `fullName`, `branch`, `branchCode`, `access`). Menolak akses jika `access` tidak berisi `"building"` (`sso_no_access`).
  3. Mencocokkan user di tabel `user_cabang` secara berurutan: `sparta_user_id` → `employee_id` → `email_sat`, lalu melakukan _auto-linking_ `sparta_user_id` (serta menjaga konsistensi email dengan proteksi konflik).
  4. Menolak akun yang dinonaktifkan (`is_active = false`) dengan error `user_inactive`.
  5. Jika berhasil, men-_generate_ `sso_payload` JWT (kedaluwarsa 5 menit) dan mengarahkan pengguna ke `${FRONTEND_URL}/auth?sso_payload={payload}`.
  6. Jika gagal, mengarahkan ke `${FRONTEND_URL}/auth?error={kode_error}` (kode: `invalid_sso_token`, `sso_exchange_failed`, `sso_no_email`, `sso_no_access`, `user_not_found`, `user_inactive`, `sso_server_error`).

### `POST /api/auth/sso/resolve`
Dipanggil oleh *frontend* setelah menerima `sso_payload` dari proses *redirect* di atas.

- **Request Body (JSON)**:
  ```json
  {
    "payload": "string (JWT sso_payload dari URL, wajib)",
    "cabang": "string (opsional, jika kosong dan punya banyak role, sistem akan mengembalikan list accounts)",
    "user_cabang_id": "number (opsional)"
  }
  ```
- **Response**:
  - `200 OK`:
    ```json
    {
      "status": "success",
      "data": {
        "id": 1,
        "sparta_user_id": "clx0abc123",
        "employee_id": "2010123456",
        "email_sat": "admin@alfamart.com",
        "cabang": "CIKOKOL",
        "jabatan": "BRANCH BUILDING SUPPORT",
        "coverage": ["BALARAJA", "CIKOKOL"],
        "access_token": "session_token_here",
        "expires_at": "2026-11-30T20:00:00.000Z",
        "alamat_cabang": "Jl. Raya..."
      }
    }
    ```
  - **Kondisi Khusus (Butuh Pemilihan Akun)**:
    Jika `cabang` / `user_cabang_id` kosong dan *user* memiliki lebih dari satu akun/role aktif pada `user_cabang`, response mengembalikan `requires_account_selection: true` dan daftar `accounts`.
  - **Error**:
    - `403 Forbidden`: jika seluruh akun user berstatus nonaktif (`is_active = false`).

---

## 3. Webhook Email (Legacy Fallback)

### `POST /api/sso/webhook/email`
Endpoint _legacy fallback_ untuk pembaruan email langsung dari layanan pusat (peran utamanya kini telah digantikan oleh `POST /api/sparta/provisioning` dengan event `user.updated`).

- **Headers**:
  - `x-sparta-internal-key`: `string` (Wajib, cocok dengan `SPARTA_INTERNAL_API_KEY`)
- **Request Body (JSON)**:
  ```json
  {
    "spartaUserId": "string (opsional)",
    "oldEmail": "string",
    "newEmail": "string"
  }
  ```
- **Response**:
  - `200 OK`: Memperbarui `email_sat` pada tabel `user_cabang`.
  - `401 Unauthorized`: Jika header *secret key* tidak valid.
  - `400 Bad Request`: Jika `oldEmail` atau `newEmail` tidak valid.

---

## 4. Provisioning Terpusat dari Portal

### `POST /api/sparta/provisioning`
Menerima event perubahan akses/identitas user secara real-time dari **SPARTA Login Portal**.

- **Headers Wajib**:
  - `x-sparta-event-id`: ID unik event dari Portal
  - `x-sparta-timestamp`: Unix timestamp detik saat pengiriman (maksimal selisih ±300 detik)
  - `x-sparta-signature`: `sha256=` + hex HMAC-SHA256 atas `${timestamp}.${rawBody}` menggunakan `SPARTA_PROVISIONING_SECRET`
- **Tipe Event (`type`)**:
  - `access.granted`: Membuat akun baru di `user_cabang` (memetakan `USER` → `BRANCH BUILDING SUPPORT`) jika belum ada, atau mengaktifkan kembali akun (`is_active = true`) tanpa menimpa jabatan spesifik pada user multi-role/multi-cabang.
  - `user.updated`: Memperbarui `sparta_user_id`, `employee_id`, `email_sat`, `nama_lengkap` tanpa menimpa `jabatan` atau `cabang` lokal, serta menyinkronkan email baru ke sesi aktif (`auth_session`).
  - `access.revoked` / `user.deactivated`: Menonaktifkan akun (`is_active = false`, data historis tetap dipertahankan) dan langsung memutus seluruh sesi aktif (`auth_session` + cache otentikasi).
- **Idempotensi**:
  - Event dengan `occurredAt <= last_provisioned_at` dibalas `200 OK` (`{ "status": "success", "result": "ignored", "reason": "stale_event" }`).
  - Event `user.updated` / `access.revoked` / `user.deactivated` untuk user yang belum ada di Building dibalas `200 OK` (`{ "status": "success", "result": "ignored", "reason": "unknown_user" }`).
- **Response Error**:
  - `400 Bad Request`: Payload tidak valid atau `moduleId` bukan `"building"`.
  - `401 Unauthorized`: Tanda tangan HMAC atau timestamp tidak valid.
  - `409 Conflict`: `email` pada event sudah dipakai oleh `sparta_user_id` lain di Building.
  - `503 Service Unavailable`: `SPARTA_PROVISIONING_SECRET` belum dikonfigurasi di `sparta-be`.

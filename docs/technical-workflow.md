# Workflow teknis Addy

Dokumen ini menjadi acuan pemeliharaan Addy. Bagian **Baseline audit** mencatat perbaikan yang sudah masuk beserta perilaku yang harus dipertahankan. Saat mengubah salah satu alur, perbarui bagian terkait dan ulangi pemeriksaan regresinya.

## Lingkungan dan rilis

| Lingkungan | Jalur kode | Penggunaan |
| --- | --- | --- |
| Lokal | Checkout `test` | Dashboard di `http://localhost:3001` dan API pengembangan di `http://localhost:5001`. Gunakan MongoDB lokal dan data QA untuk uji yang menulis data. |
| Staging | `origin/test` | Dashboard di `https://admin-staging.destinasian.com`. Push ke `test` memicu jalur staging. |
| Production | `origin/main` | Push ke `main` memicu jalur production. Promosikan kode yang telah diuji melalui proses merge yang disetujui. |

[Workflow deploy](../.github/workflows/deploy.yml) membatasi target server berdasarkan branch. Konfigurasi dan database dikelola per lingkungan. Deploy kode, pengaturan server, dan migrasi data adalah operasi terpisah. Saat mengubah deploy, periksa workflow GitHub dan skrip deploy yang dirujuknya untuk memastikan file pengujian, konfigurasi lokal, dan data lokal terpisah dari artefak server. Simpan hanya contoh konfigurasi tanpa kredensial di Git.

## Jalur utama aplikasi

| Alur | Titik masuk dan sumber data |
| --- | --- |
| Dashboard | [App.js](../frontend/src/App.js) → [AuthContext.js](../frontend/src/contexts/AuthContext.js) dan [api.js](../frontend/src/services/api.js) → [server.js](../backend/server.js). |
| Account dan role | [accountAuthorizationService.js](../backend/services/accountAuthorizationService.js) membaca akses. [accountMembershipService.js](../backend/services/accountMembershipService.js) menangani pemberian dan pencabutan akses serta perpindahan Owner. |
| Channel dan banner | [Inventory.js](../frontend/src/pages/Inventory.js) memakai [inventories.js](../backend/routes/inventories.js). Banner Ad memakai [adUnits.js](../backend/routes/adUnits.js). Istilah internal `Inventory` dan `AdUnit` masih dipakai dalam API dan model. |
| Media | [mediaLibrary.js](../backend/routes/mediaLibrary.js) dan [mediaLibraryService.js](../backend/services/mediaLibraryService.js) membatasi aset per akun. Cek duplikasi dalam akun yang sama dan pertahankan proteksi penghapusan gambar yang sedang digunakan. |
| Penayangan dan pengukuran | Website klien memuat [ad-client.js](../ad-client.js). API [serve.js](../backend/routes/serve.js) menayangkan iklan. [tracking.js](../backend/routes/tracking.js) menerima impression dan klik. [trackingController.js](../backend/controllers/trackingController.js) memperbarui statistik harian di [AdDailyStat.js](../backend/models/AdDailyStat.js). |
| Reporting dan n8n | Dashboard memakai [Reporting.js](../frontend/src/pages/Reporting.js). [reports.js](../backend/routes/reports.js) menyajikan Reporting API dari [performanceReportService.js](../backend/services/performanceReportService.js). Kontrak filter dan kolom ada di [Reporting API](reporting-integrations.md). |

Pertahankan atribusi event pada akun, banner, dan channel saat event tercatat. Perubahan penempatan banner di kemudian hari tidak boleh memindahkan histori. Sebelum menghapus file tracking atau reporting, telusuri pemanggilan dari website klien, route API, dan pembacaan statistik di dashboard. Validasi impression dan klik sampai ke baris banner dan channel yang benar di Reporting.

## Baseline audit

### Poin 1 — Otorisasi dan isolasi akun

- **Create Channel Ad dan Duplicate.** Form mengirim `expectedAccountId`. [inventoryController.js](../backend/controllers/inventoryController.js) mencocokkannya dengan akun sesi dan mengembalikan `409 CHANNEL_ACCOUNT_CHANGED` jika berbeda, sebelum membuat channel. Pertahankan pemeriksaan frontend dan backend saat menambah jalur pembuatan channel.
- **Pemulihan akun Owner.** [userController.js](../backend/controllers/userController.js) melindungi reset password dan perubahan email pemulihan terlepas dari label role global pengguna. Gunakan pemilik akun dan versi sesi saat memeriksa target perubahan. [Users.js](../frontend/src/pages/Users.js) mengikuti kemampuan pemulihan yang dikirim API.
- **Daftar anggota dan Edit Name.** [accountController.js](../backend/controllers/accountController.js) membatasi `sharedUsers` pada Owner atau Administrator dengan akses yang sesuai. Editor, termasuk pada akun legacy, tidak menerima daftar tersebut dan tidak dapat mengganti nama akun. [AccountManagement.js](../frontend/src/pages/AccountManagement.js) memakai role efektif yang dikirim backend.

Role efektif berlaku per akun. Gunakan `AccountMembership` untuk akun canonical dan jalur kompatibilitas `Account.owner` / `sharedUsers` untuk akun legacy. Hak sistem untuk mengelola login global diperiksa secara terpisah. Status Administrator pada satu akun tidak memberikan akses ke akun lain atau hak mengelola pengguna global.

Pada akun canonical, hanya Owner yang mengubah akses Administrator atau Editor. Transfer Ownership menukar peran pada akun yang dipilih. Penerima harus aktif, sudah menyiapkan 2FA, dan memiliki akses Administrator pada seluruh akun canonical aktif yang dimiliki pemberi. Pertahankan transaksi dan pemeriksaan versi membership, termasuk perlindungan terhadap akun tanpa Owner aktif.

### Poin 2 — Login, sesi, dan 2FA

| Alur | Perilaku yang dipertahankan |
| --- | --- |
| Login | [authController.js](../backend/controllers/authController.js) memakai [authRateLimitService.js](../backend/services/authRateLimitService.js). Percobaan password dibatasi menurut sumber dan email yang dinormalisasi. Percobaan 2FA dibatasi menurut sumber dan pengguna, termasuk saat login mengeluarkan challenge baru. |
| Akses dan refresh | [auth.js](../backend/middleware/auth.js) dan [authSessionService.js](../backend/services/authSessionService.js) memeriksa sesi server dan versi pengguna. Rotasi refresh berlaku sekali. Jika dua tab refresh bersamaan, respons konflik tidak menghapus cookie yang baru diterbitkan. Pertahankan koordinasi refresh di `api.js`. |
| Logout antartab | Logout mencabut sesi di backend. `AuthContext` mengirim identitas sesi yang dicabut melalui `BroadcastChannel` dan event storage. Hanya tab dengan sesi yang cocok kembali ke Login tanpa reload. Sesi lain tetap aktif. |
| Perubahan akses | Perubahan role, membership, atau transfer memperbarui versi sesi dan mencabut sesi pengguna terdampak. Terapkan pola yang sama pada perubahan akses legacy. Access dan refresh token lama harus ditolak. |
| Aksi sensitif | [twoFactorService.js](../backend/services/twoFactorService.js) memakai kode autentikator yang baru dan hanya sekali. Tolak kode kosong, salah, kedaluwarsa, atau sudah dipakai. Gunakan [OwnerTwoFactorDialog.js](../frontend/src/components/OwnerTwoFactorDialog.js) saat pengguna mengeksekusi aksi. Verifikasi tetap wajib di backend. |

Gunakan [transactionService.js](../backend/services/transactionService.js) untuk mutasi yang perlu menyimpan perubahan akses, pemakaian 2FA, dan pencabutan sesi bersama. MongoDB lokal perlu mendukung transaksi untuk memvalidasi alur tersebut. Access token dashboard lama tanpa identitas sesi tidak diterima oleh middleware baru. Saat rilis, cek refresh sesi yang masih valid dan login ulang bila sesi sudah berakhir. Konfigurasi dan nilai bawaan autentikasi ada di [backend/.env.example](../backend/.env.example) dan kode autentikasi.

## Reporting API dan pengiriman n8n

- Token Reporting berlaku per akun dan terpisah dari sesi dashboard. Validasi token terhadap account ID di URL. Pertahankan kelangsungan token yang sah saat transfer dan tetap hormati pencabutan serta masa berlaku. Pengelolaan token memerlukan izin pada akun aktif dan verifikasi 2FA untuk mutasi.
- Pisahkan kredensial, workbook, dan jalur kirim DestinAsian (DA) dan DestinAsian Indonesia (DAI). Untuk setiap akun, tetapkan tujuan Daily, Weekly, dan Monthly secara eksplisit di n8n. Ambil seluruh halaman report dari account ID yang sama sebelum menulis.
- Tulis laporan setelah baris sebelumnya. Gunakan pasangan `Report Version` dan `Row Key` untuk melewati baris yang sudah ditulis saat workflow diulang. Pertahankan ID dan kolom teknis meski disembunyikan di Sheets. Jalur aktif menggunakan Reporting API melalui n8n.

## Alur pemeliharaan dan validasi

1. Mulai dari `git status --short --branch` dan baca diff staged maupun unstaged. Gunakan baseline di atas untuk menemukan pemeriksaan yang relevan. Untuk perubahan izin atau data, lacak alurnya dari UI ke route, middleware, service, dan query akun sebelum mengedit.
2. Jalankan `npm run dev` dari root untuk pengujian lokal. Gunakan dua akun dan dua sesi atau tab untuk pengujian isolasi. Jalankan suite backend lokal dengan MongoDB sementara bila tersedia, `CI=true npm --prefix frontend test -- --watchAll=false` untuk tes frontend, dan `npm run build` untuk build.
3. Review `git diff --cached --check` dan `git diff --cached --name-status`. Saat scope commit hanya runtime, pisahkan file QA dan konfigurasi tes. Untuk memvalidasi commit terpilih, jalankan build dari salinan isi staging. Catat tes yang benar-benar dijalankan dan kondisi yang belum dicek.
4. Commit lokal setelah verifikasi. Push ke staging dan smoke test staging mengikuti persetujuan rilis. Promosi ke production menggunakan jalur `main` yang terpisah. Untuk perubahan data, siapkan backup, periksa hasil dry run per akun, dan tentukan rollback sebelum eksekusi.

| Jika mengubah | Pemeriksaan minimum |
| --- | --- |
| Channel, role, atau My Accounts | Form yang terbuka di DA tetap tidak dapat menyimpan saat sesi aktif di DAI. Uji Owner, Administrator, dan Editor pada akun canonical dan legacy. Ulangi test perlindungan pemulihan akun setelah transfer. |
| Login, 2FA, refresh, atau logout | Uji login normal setelah pembatasan berakhir, verifikasi kode baru, refresh dua tab, logout kedua tab tanpa reload, dan invalidasi setelah perubahan akses. Cek sesi yang berbeda tetap aktif saat logout biasa. |
| Tracking atau Reporting | Gunakan akun QA dan cek impression dan klik pada channel yang benar. Cek UI dan Reporting API, termasuk histori saat hubungan banner–channel berubah. |
| Token API atau n8n | Uji token akun asal dan tolak penggunaan lintas akun. Verifikasi tab tujuan tiap periode, baris lama tetap utuh, dan pengulangan workflow tidak menggandakan baris. |

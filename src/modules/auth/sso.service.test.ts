import assert from "node:assert/strict";
import test from "node:test";
import jwt from "jsonwebtoken";
import type { UserCabangRow } from "../user-cabang/user-cabang.schema";
import { createUserCabangService } from "../user-cabang/user-cabang.service-factory";
import { createSsoService, matchAndLinkBuildingUsers, parseSsoExchangePayload } from "./sso.service";

function createInMemoryUserRepo(initialRows: UserCabangRow[]) {
    let rows = initialRows.map((row) => ({ ...row }));
    let nextId = rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;
    const lastLoginCalls: number[] = [];

    return {
        get rows() {
            return rows;
        },
        get lastLoginCalls() {
            return lastLoginCalls;
        },
        async create(input: {
            cabang: string;
            email_sat: string;
            nama_lengkap?: string;
            jabatan?: string;
            nama_pt?: string;
            employee_id?: string | null;
        }): Promise<UserCabangRow> {
            const row: UserCabangRow = {
                id: nextId++,
                cabang: input.cabang,
                nama_lengkap: input.nama_lengkap ?? null,
                jabatan: input.jabatan ?? null,
                email_sat: input.email_sat,
                nama_pt: input.nama_pt ?? null,
                sparta_user_id: null,
                employee_id: input.employee_id ?? null
            };
            rows.push(row);
            return { ...row };
        },
        async findById(id: number): Promise<UserCabangRow | null> {
            const found = rows.find((r) => r.id === id);
            return found ? { ...found } : null;
        },
        async findAll(): Promise<UserCabangRow[]> {
            return rows.map((r) => ({ ...r }));
        },
        async updateById(id: number, input: Partial<UserCabangRow>): Promise<UserCabangRow | null> {
            const idx = rows.findIndex((r) => r.id === id);
            if (idx === -1) return null;
            rows[idx] = { ...rows[idx], ...input };
            return { ...rows[idx] };
        },
        async deleteById(id: number): Promise<UserCabangRow | null> {
            const idx = rows.findIndex((r) => r.id === id);
            if (idx === -1) return null;
            const [removed] = rows.splice(idx, 1);
            return { ...removed };
        },
        async findAllBySpartaUserId(spartaUserId: string): Promise<UserCabangRow[]> {
            return rows.filter((r) => r.sparta_user_id === spartaUserId).map((r) => ({ ...r }));
        },
        async findAllByEmployeeId(employeeId: string): Promise<UserCabangRow[]> {
            const normalized = employeeId.trim().toLowerCase();
            return rows
                .filter((r) => (r.employee_id ?? "").trim().toLowerCase() === normalized)
                .map((r) => ({ ...r }));
        },
        async findAllByEmailSat(emailSat: string): Promise<UserCabangRow[]> {
            const normalized = emailSat.trim().toLowerCase();
            return rows.filter((r) => r.email_sat.trim().toLowerCase() === normalized).map((r) => ({ ...r }));
        },
        async linkSpartaIdentityByIds(
            ids: number[],
            identity: { spartaUserId?: string | null; employeeId?: string | null; emailSat?: string | null }
        ): Promise<void> {
            const idSet = new Set(ids);
            rows = rows.map((row) => {
                if (!idSet.has(row.id)) return row;
                return {
                    ...row,
                    sparta_user_id: identity.spartaUserId ?? row.sparta_user_id ?? null,
                    employee_id: identity.employeeId ?? row.employee_id ?? null,
                    email_sat: identity.emailSat ?? row.email_sat
                };
            });
        },
        async updateEmailByIdentity(input: {
            spartaUserId?: string | null;
            oldEmail?: string | null;
            newEmail: string;
        }): Promise<number> {
            let count = 0;
            if (input.spartaUserId) {
                rows = rows.map((row) => {
                    if (row.sparta_user_id === input.spartaUserId) {
                        count++;
                        return { ...row, email_sat: input.newEmail };
                    }
                    return row;
                });
                if (count > 0) return count;
            }
            if (input.oldEmail) {
                const target = input.oldEmail.trim().toLowerCase();
                rows = rows.map((row) => {
                    if (row.email_sat.trim().toLowerCase() === target) {
                        count++;
                        return { ...row, email_sat: input.newEmail };
                    }
                    return row;
                });
            }
            return count;
        },
        async updateLastLoginById(id: number): Promise<void> {
            lastLoginCalls.push(id);
        },
        async countOtherRowsForUser(
            excludeId: number,
            identity: { spartaUserId?: string | null; emailSat: string }
        ): Promise<number> {
            const targetEmail = identity.emailSat.trim().toLowerCase();
            return rows.filter((row) => {
                if (row.id === excludeId) return false;
                if (identity.spartaUserId) {
                    return (
                        row.sparta_user_id === identity.spartaUserId
                        || (row.sparta_user_id == null && row.email_sat.trim().toLowerCase() === targetEmail)
                    );
                }
                return row.email_sat.trim().toLowerCase() === targetEmail;
            }).length;
        }
    };
}

test("parseSsoExchangePayload menerima payload v2 lengkap dan menormalkan field", () => {
    const result = parseSsoExchangePayload({
        data: {
            user: {
                contractVersion: 2,
                spartaUserId: "  clx_123  ",
                employeeId: " 2010123456 ",
                email: " Andi.Halim@Alfamart.co.id ",
                fullName: "Andi Halim",
                branch: "CIKOKOL",
                branchCode: "KZ01",
                access: ["BUILDING", "MAINTENANCE"]
            }
        }
    });

    assert.equal(result.ok, true);
    if (result.ok) {
        assert.equal(result.user.contractVersion, 2);
        assert.equal(result.user.spartaUserId, "clx_123");
        assert.equal(result.user.employeeId, "2010123456");
        assert.equal(result.user.email, "andi.halim@alfamart.co.id");
        assert.equal(result.user.branchCode, "KZ01");
        assert.deepEqual(result.user.access, ["building", "maintenance"]);
    }
});

test("parseSsoExchangePayload menerima payload v1 lama tanpa spartaUserId dan employeeId", () => {
    const result = parseSsoExchangePayload({
        data: {
            user: {
                email: "kontraktor@vendor.co.id",
                fullName: "PT Vendor Jaya",
                branch: "BANDUNG",
                access: ["building"]
            }
        }
    });

    assert.equal(result.ok, true);
    if (result.ok) {
        assert.equal(result.user.spartaUserId, null);
        assert.equal(result.user.employeeId, null);
        assert.equal(result.user.email, "kontraktor@vendor.co.id");
    }
});

test("parseSsoExchangePayload menolak bila access tidak memuat building", () => {
    const result = parseSsoExchangePayload({
        data: {
            user: {
                spartaUserId: "clx_999",
                email: "user@sat.co.id",
                access: ["energy", "maintenance"]
            }
        }
    });

    assert.deepEqual(result, { ok: false, errorCode: "sso_no_access" });
});

test("parseSsoExchangePayload menolak bila spartaUserId dan email sama-sama kosong", () => {
    const result = parseSsoExchangePayload({
        data: {
            user: {
                email: "   ",
                spartaUserId: ""
            }
        }
    });

    assert.deepEqual(result, { ok: false, errorCode: "sso_no_email" });
});

test("matchAndLinkBuildingUsers mencocokkan lewat spartaUserId meski email di Portal sudah berubah", async () => {
    const repo = createInMemoryUserRepo([
        {
            id: 1,
            cabang: "CIKOKOL",
            nama_lengkap: "Budi",
            jabatan: "BRANCH BUILDING COORDINATOR",
            email_sat: "budi.lama@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_budi",
            employee_id: "10001"
        }
    ]);

    const matched = await matchAndLinkBuildingUsers(
        {
            spartaUserId: "sparta_budi",
            employeeId: "10001",
            email: "budi.baru@sat.co.id"
        },
        { userRepo: repo, logger: { warn: () => {}, error: () => {} } }
    );

    assert.equal(matched.length, 1);
    assert.equal(matched[0].email_sat, "budi.baru@sat.co.id");
    assert.equal(repo.rows[0].email_sat, "budi.baru@sat.co.id");
});

test("matchAndLinkBuildingUsers mencegah email_sat tertimpa jika email baru sudah dimiliki sparta_user_id lain", async () => {
    const warnLogs: unknown[] = [];
    const repo = createInMemoryUserRepo([
        {
            id: 1,
            cabang: "CIKOKOL",
            nama_lengkap: "User A",
            jabatan: "BRANCH BUILDING SUPPORT",
            email_sat: "a@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_a",
            employee_id: "10001"
        },
        {
            id: 2,
            cabang: "MEDAN",
            nama_lengkap: "User B",
            jabatan: "BRANCH BUILDING SUPPORT",
            email_sat: "bentrok@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_b",
            employee_id: "10002"
        }
    ]);

    const matched = await matchAndLinkBuildingUsers(
        {
            spartaUserId: "sparta_a",
            employeeId: "10001",
            email: "bentrok@sat.co.id"
        },
        {
            userRepo: repo,
            logger: { warn: (...args: unknown[]) => warnLogs.push(args), error: () => {} }
        }
    );

    assert.equal(matched.length, 1);
    assert.equal(matched[0].email_sat, "a@sat.co.id");
    assert.equal(repo.rows[0].email_sat, "a@sat.co.id");
    assert.equal(warnLogs.length, 1);
});

test("matchAndLinkBuildingUsers mencocokkan lewat employeeId (NIK) dan menyimpan spartaUserId ke semua baris", async () => {
    const repo = createInMemoryUserRepo([
        {
            id: 10,
            cabang: "BANDUNG",
            nama_lengkap: "Sari",
            jabatan: "BRANCH BUILDING COORDINATOR",
            email_sat: "sari.lama@sat.co.id",
            nama_pt: null,
            sparta_user_id: null,
            employee_id: "2020555"
        },
        {
            id: 11,
            cabang: "CIANJUR",
            nama_lengkap: "Sari",
            jabatan: "BRANCH BUILDING SUPPORT",
            email_sat: "sari.lama@sat.co.id",
            nama_pt: null,
            sparta_user_id: null,
            employee_id: "2020555"
        }
    ]);

    const matched = await matchAndLinkBuildingUsers(
        {
            spartaUserId: "sparta_sari",
            employeeId: "2020555",
            email: "sari.baru@sat.co.id"
        },
        { userRepo: repo, logger: { warn: () => {}, error: () => {} } }
    );

    assert.equal(matched.length, 2);
    assert.deepEqual(
        repo.rows.map((r) => ({ id: r.id, sparta_user_id: r.sparta_user_id, email_sat: r.email_sat })),
        [
            { id: 10, sparta_user_id: "sparta_sari", email_sat: "sari.baru@sat.co.id" },
            { id: 11, sparta_user_id: "sparta_sari", email_sat: "sari.baru@sat.co.id" }
        ]
    );
});

test("matchAndLinkBuildingUsers mencocokkan kontraktor tanpa NIK via email dan menyimpan spartaUserId", async () => {
    const repo = createInMemoryUserRepo([
        {
            id: 21,
            cabang: "SEMARANG",
            nama_lengkap: "Kontraktor Hebat",
            jabatan: "KONTRAKTOR",
            email_sat: "kontraktor@pt.co.id",
            nama_pt: "PT Hebat",
            sparta_user_id: null,
            employee_id: null
        },
        {
            id: 22,
            cabang: "TEGAL",
            nama_lengkap: "Kontraktor Hebat",
            jabatan: "KONTRAKTOR",
            email_sat: "kontraktor@pt.co.id",
            nama_pt: "PT Hebat",
            sparta_user_id: null,
            employee_id: null
        }
    ]);

    const matched = await matchAndLinkBuildingUsers(
        {
            spartaUserId: "sparta_ktk_1",
            employeeId: null,
            email: "kontraktor@pt.co.id"
        },
        { userRepo: repo, logger: { warn: () => {}, error: () => {} } }
    );

    assert.equal(matched.length, 2);
    assert.equal(repo.rows[0].sparta_user_id, "sparta_ktk_1");
    assert.equal(repo.rows[1].sparta_user_id, "sparta_ktk_1");
    assert.equal(repo.rows[0].employee_id, null);
});

test("matchAndLinkBuildingUsers mengembalikan array kosong bila user tidak ada di Building", async () => {
    const repo = createInMemoryUserRepo([]);
    const matched = await matchAndLinkBuildingUsers(
        {
            spartaUserId: "sparta_none",
            employeeId: "99999",
            email: "tidakada@sat.co.id"
        },
        { userRepo: repo }
    );
    assert.deepEqual(matched, []);
});

test("resolveSsoPayload mendukung single account, multi-account selection, dan JWT v1 lama", async () => {
    const jwtSecret = "test_secret_minimal_16_chars";
    const repo = createInMemoryUserRepo([
        {
            id: 1,
            cabang: "HEAD OFFICE",
            nama_lengkap: "Rina",
            jabatan: "BUILDING & MAINTENANCE SUPER HUMAN",
            email_sat: "rina@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_rina",
            employee_id: "30001"
        },
        {
            id: 2,
            cabang: "CIKOKOL",
            nama_lengkap: "Rina",
            jabatan: "BRANCH BUILDING COORDINATOR",
            email_sat: "rina@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_rina",
            employee_id: "30001"
        },
        {
            id: 3,
            cabang: "LAMPUNG",
            nama_lengkap: "Doni",
            jabatan: "BRANCH MANAGER",
            email_sat: "doni@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_doni",
            employee_id: null
        }
    ]);

    const ssoService = createSsoService({
        ssoExchangeUrl: "http://portal.local/v1/sso/exchange",
        jwtSecret,
        expectedInternalApiKey: "internal_key_12345678",
        fetchFn: fetch,
        userRepo: repo,
        findAlamatCabangByCabang: async (cabang) => ({ cabang, alamat: `Alamat ${cabang}` }),
        findCoveredBranchesByUserCabangId: async (id) => (id === 2 ? ["BALARAJA"] : []),
        createAuthSession: async (input) => ({
            access_token: `token_${input.cabang}`,
            expires_at: "2026-12-01T00:00:00.000Z"
        }),
        cleanUpBranchGroups: (users) => users
    });

    // 1. Single account
    const singleJwt = jwt.sign({ spartaUserId: "sparta_doni", email: "doni@sat.co.id" }, jwtSecret);
    const singleRes = await ssoService.resolveSsoPayload({ payload: singleJwt });
    assert.equal("access_token" in singleRes, true);
    if ("access_token" in singleRes) {
        assert.equal(singleRes.sparta_user_id, "sparta_doni");
        assert.equal(singleRes.access_token, "token_LAMPUNG");
    }

    // 2. Multi-account -> requires_account_selection lalu pilih akun
    const multiJwt = jwt.sign({ spartaUserId: "sparta_rina", employeeId: "30001", email: "rina@sat.co.id" }, jwtSecret);
    const step1 = await ssoService.resolveSsoPayload({ payload: multiJwt });
    assert.equal("requires_account_selection" in step1, true);
    if ("requires_account_selection" in step1) {
        assert.equal(step1.available_roles.length, 2);
    }

    const step2 = await ssoService.resolveSsoPayload({
        payload: multiJwt,
        cabang: "CIKOKOL",
        user_cabang_id: 2
    });
    assert.equal("access_token" in step2, true);
    if ("access_token" in step2) {
        assert.equal(step2.sparta_user_id, "sparta_rina");
        assert.equal(step2.employee_id, "30001");
        assert.deepEqual(step2.coverage, ["BALARAJA"]);
    }

    // 3. Kompatibilitas JWT v1 yang hanya berisi { email }
    const legacyJwt = jwt.sign({ email: "doni@sat.co.id" }, jwtSecret);
    const legacyRes = await ssoService.resolveSsoPayload({ payload: legacyJwt });
    assert.equal("access_token" in legacyRes, true);
});

test("userCabangService S2S sync menyimpan spartaUserId saat create dan menjaga sync-delete untuk multi-row", async () => {
    const repo = createInMemoryUserRepo([]);
    const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        fetchCalls.push({ url: String(url), body });

        if (String(url).endsWith("/v1/admin/users/sync")) {
            return new Response(
                JSON.stringify({ data: { id: "sparta_created_1", spartaUserId: "sparta_created_1" } }),
                { status: 200, headers: { "Content-Type": "application/json" } }
            );
        }

        return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const service = createUserCabangService({
        repository: repo,
        fetchFn: mockFetch,
        getSsoConfig: async () => ({
            ssoApiUrl: "http://portal.local",
            internalApiKey: "internal_key_12345678"
        }),
        logger: { error: () => {}, warn: () => {} }
    });

    // Create baris 1 -> simpan spartaUserId dari response Portal
    const row1 = await service.create({
        cabang: "CIKOKOL",
        email_sat: "multi@sat.co.id",
        nama_lengkap: "Multi User",
        jabatan: "BRANCH BUILDING COORDINATOR",
        employee_id: "88001"
    });
    assert.equal(row1.sparta_user_id, "sparta_created_1");
    assert.equal(repo.rows[0].sparta_user_id, "sparta_created_1");
    assert.equal(fetchCalls[0].body.employeeId, "88001");

    // Create baris 2 (multi-cabang untuk user sama)
    const row2 = await service.create({
        cabang: "BANDUNG",
        email_sat: "multi@sat.co.id",
        nama_lengkap: "Multi User",
        jabatan: "BRANCH BUILDING SUPPORT",
        employee_id: "88001"
    });

    // Hapus baris 1 -> sisa masih ada 1 baris, TIDAK boleh panggil /sync-delete
    const countBeforeDelete = fetchCalls.length;
    await service.deleteById(row1.id);
    assert.equal(fetchCalls.length, countBeforeDelete);

    // Hapus baris 2 (baris terakhir) -> HARUS panggil /sync-delete dengan spartaUserId + email
    await service.deleteById(row2.id);
    assert.equal(fetchCalls.length, countBeforeDelete + 1);
    const deleteCall = fetchCalls[fetchCalls.length - 1];
    assert.equal(deleteCall.url, "http://portal.local/v1/admin/users/sync-delete");
    assert.equal(deleteCall.body.spartaUserId, "sparta_created_1");
    assert.equal(deleteCall.body.email, "multi@sat.co.id");
    assert.equal(deleteCall.body.moduleId, "building");
});

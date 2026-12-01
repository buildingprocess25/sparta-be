import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { AppError } from "../../common/app-error";
import type { UserCabangRow } from "../user-cabang/user-cabang.schema";
import {
    createProvisioningService,
    verifySpartaProvisioningSignature
} from "./provisioning.service";
import { createSsoService } from "./sso.service";

const TEST_SECRET = "test_provisioning_secret_32_characters_long";

function signEvent(rawBody: string, timestampSec: number, secret = TEST_SECRET) {
    const signature = "sha256=" + createHmac("sha256", secret).update(`${timestampSec}.${rawBody}`).digest("hex");
    return {
        "x-sparta-event-id": "evt_1",
        "x-sparta-timestamp": String(timestampSec),
        "x-sparta-signature": signature
    };
}

function createInMemoryProvisioningRepo(initialRows: UserCabangRow[]) {
    let rows = initialRows.map((row) => ({ is_active: true, last_provisioned_at: null, ...row }));
    let nextId = rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;

    return {
        get rows() {
            return rows;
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
        async updateEmailByIdentity(): Promise<number> {
            return 0;
        },
        async updateLastLoginById(): Promise<void> {},
        async createProvisionedUser(input: {
            spartaUserId: string;
            employeeId?: string | null;
            emailSat: string;
            namaLengkap: string;
            cabang: string;
            jabatan: string;
            occurredAt: string;
        }): Promise<UserCabangRow> {
            const created: UserCabangRow = {
                id: nextId++,
                cabang: input.cabang,
                nama_lengkap: input.namaLengkap,
                jabatan: input.jabatan,
                email_sat: input.emailSat,
                nama_pt: null,
                sparta_user_id: input.spartaUserId,
                employee_id: input.employeeId ?? null,
                is_active: true,
                last_provisioned_at: input.occurredAt
            };
            rows.push(created);
            return { ...created };
        },
        async updateProvisionedIdentityByIds(
            ids: number[],
            input: {
                spartaUserId: string;
                employeeId?: string | null;
                emailSat?: string | null;
                namaLengkap?: string | null;
                jabatan?: string | null;
                isActive?: boolean;
                occurredAt: string;
            }
        ): Promise<void> {
            const idSet = new Set(ids);
            rows = rows.map((row) => {
                if (!idSet.has(row.id)) return row;
                return {
                    ...row,
                    sparta_user_id: input.spartaUserId,
                    employee_id: input.employeeId ?? row.employee_id ?? null,
                    email_sat: input.emailSat ?? row.email_sat,
                    nama_lengkap: input.namaLengkap ?? row.nama_lengkap,
                    jabatan: input.jabatan ?? row.jabatan,
                    is_active: typeof input.isActive === "boolean" ? input.isActive : row.is_active,
                    last_provisioned_at: input.occurredAt
                };
            });
        },
        async deactivateProvisionedByIds(
            ids: number[],
            input: { spartaUserId?: string | null; occurredAt: string }
        ): Promise<void> {
            const idSet = new Set(ids);
            rows = rows.map((row) => {
                if (!idSet.has(row.id)) return row;
                return {
                    ...row,
                    is_active: false,
                    sparta_user_id: input.spartaUserId ?? row.sparta_user_id ?? null,
                    last_provisioned_at: input.occurredAt
                };
            });
        }
    };
}

test("verifySpartaProvisioningSignature memvalidasi tanda tangan valid, menolak signature salah, dan timestamp kedaluwarsa", () => {
    const nowMs = Date.UTC(2026, 10, 30, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const rawBody = JSON.stringify({ hello: "world" });

    assert.equal(
        verifySpartaProvisioningSignature(rawBody, signEvent(rawBody, nowSec), TEST_SECRET, nowMs),
        true
    );
    assert.equal(
        verifySpartaProvisioningSignature(rawBody, { ...signEvent(rawBody, nowSec), "x-sparta-signature": "sha256=deadbeef" }, TEST_SECRET, nowMs),
        false
    );
    assert.equal(
        verifySpartaProvisioningSignature(rawBody, signEvent(rawBody, nowSec - 301), TEST_SECRET, nowMs),
        false
    );
});

test("processEvent menolak 503 bila secret kosong dan 401 bila signature tidak valid", async () => {
    const repo = createInMemoryProvisioningRepo([]);
    const nowMs = Date.UTC(2026, 10, 30, 12, 0, 0);

    const unconfigured = createProvisioningService({
        secret: undefined,
        userRepo: repo,
        revokeAllForEmails: async () => 0,
        now: () => nowMs
    });

    await assert.rejects(
        () => unconfigured.processEvent({ rawBody: "{}", headers: {} }),
        (err: unknown) => err instanceof AppError && err.statusCode === 503
    );

    const configured = createProvisioningService({
        secret: TEST_SECRET,
        userRepo: repo,
        revokeAllForEmails: async () => 0,
        now: () => nowMs
    });

    await assert.rejects(
        () =>
            configured.processEvent({
                rawBody: "{}",
                headers: {
                    "x-sparta-timestamp": String(Math.floor(nowMs / 1000)),
                    "x-sparta-signature": "sha256=invalid"
                }
            }),
        (err: unknown) => err instanceof AppError && err.statusCode === 401
    );
});

test("access.granted membuat user baru (memetakan USER -> BRANCH BUILDING SUPPORT), reaktivasi, dan menjaga multi-role", async () => {
    const nowMs = Date.UTC(2026, 10, 30, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const repo = createInMemoryProvisioningRepo([
        {
            id: 10,
            cabang: "CIKOKOL",
            nama_lengkap: "Multi Lama",
            jabatan: "BRANCH BUILDING COORDINATOR",
            email_sat: "multi@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_multi",
            employee_id: "70001",
            is_active: false,
            last_provisioned_at: null
        },
        {
            id: 11,
            cabang: "BANDUNG",
            nama_lengkap: "Multi Lama",
            jabatan: "BRANCH MANAGER",
            email_sat: "multi@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_multi",
            employee_id: "70001",
            is_active: false,
            last_provisioned_at: null
        }
    ]);

    const service = createProvisioningService({
        secret: TEST_SECRET,
        userRepo: repo,
        revokeAllForEmails: async () => 0,
        now: () => nowMs
    });

    // 1. User baru dengan role legacy "USER" -> "BRANCH BUILDING SUPPORT"
    const createPayload = {
        eventId: "evt_create_1",
        type: "access.granted",
        occurredAt: "2026-11-30T11:55:00.000Z",
        moduleId: "building",
        user: {
            spartaUserId: "sparta_baru",
            employeeId: "80001",
            email: "baru@sat.co.id",
            fullName: "Karyawan Baru",
            branch: "LAMPUNG"
        },
        access: { isActive: true, role: "USER" }
    };
    const createRaw = JSON.stringify(createPayload);
    const createRes = await service.processEvent({
        rawBody: createRaw,
        headers: signEvent(createRaw, nowSec)
    });
    assert.equal(createRes.body.action, "created");
    const createdRow = repo.rows.find((r) => r.sparta_user_id === "sparta_baru");
    assert.ok(createdRow);
    assert.equal(createdRow.jabatan, "BRANCH BUILDING SUPPORT");
    assert.equal(createdRow.cabang, "LAMPUNG");
    assert.equal(createdRow.is_active, true);

    // 2. Reaktivasi user multi-role -> kedua baris aktif kembali dan role masing-masing TIDAK ditimpa
    const reactivatePayload = {
        eventId: "evt_reactivate_1",
        type: "access.granted",
        occurredAt: "2026-11-30T11:56:00.000Z",
        moduleId: "building",
        user: {
            spartaUserId: "sparta_multi",
            employeeId: "70001",
            email: "multi@sat.co.id",
            fullName: "Multi Baru"
        },
        access: { isActive: true, role: "BRANCH BUILDING SUPPORT" }
    };
    const reactivateRaw = JSON.stringify(reactivatePayload);
    const reactivateRes = await service.processEvent({
        rawBody: reactivateRaw,
        headers: signEvent(reactivateRaw, nowSec)
    });
    assert.equal(reactivateRes.body.action, "reactivated");
    const multiRows = repo.rows.filter((r) => r.sparta_user_id === "sparta_multi");
    assert.equal(multiRows.every((r) => r.is_active === true), true);
    assert.equal(multiRows[0].jabatan, "BRANCH BUILDING COORDINATOR");
    assert.equal(multiRows[1].jabatan, "BRANCH MANAGER");
});

test("user.updated memperbarui identitas tanpa mengubah jabatan, menolak email bentrok (409), dan mengabaikan user tak dikenal", async () => {
    const nowMs = Date.UTC(2026, 10, 30, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const repo = createInMemoryProvisioningRepo([
        {
            id: 1,
            cabang: "CIKOKOL",
            nama_lengkap: "Andi Lama",
            jabatan: "BRANCH BUILDING COORDINATOR",
            email_sat: "andi@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_andi",
            employee_id: "10001",
            is_active: true,
            last_provisioned_at: null
        },
        {
            id: 2,
            cabang: "MEDAN",
            nama_lengkap: "Budi",
            jabatan: "BRANCH MANAGER",
            email_sat: "budi@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_budi",
            employee_id: "10002",
            is_active: true,
            last_provisioned_at: null
        }
    ]);

    const syncedSessionEmails: Array<{ oldEmails: string[]; newEmail: string }> = [];
    const service = createProvisioningService({
        secret: TEST_SECRET,
        userRepo: repo,
        revokeAllForEmails: async () => 0,
        syncSessionEmail: async (oldEmails, newEmail) => {
            syncedSessionEmails.push({ oldEmails, newEmail });
            return oldEmails.length;
        },
        now: () => nowMs
    });

    // Update identitas sukses tanpa mengubah jabatan
    const updateBody = JSON.stringify({
        eventId: "evt_upd_1",
        type: "user.updated",
        occurredAt: "2026-11-30T11:50:00.000Z",
        moduleId: "building",
        user: {
            spartaUserId: "sparta_andi",
            employeeId: "10001",
            email: "andi.baru@sat.co.id",
            fullName: "Andi Baru"
        },
        access: { isActive: true, role: "BRANCH BUILDING SUPPORT" }
    });
    const updRes = await service.processEvent({ rawBody: updateBody, headers: signEvent(updateBody, nowSec) });
    assert.equal(updRes.body.action, "updated");
    assert.equal(repo.rows[0].nama_lengkap, "Andi Baru");
    assert.equal(repo.rows[0].email_sat, "andi.baru@sat.co.id");
    assert.equal(repo.rows[0].jabatan, "BRANCH BUILDING COORDINATOR");
    assert.deepEqual(syncedSessionEmails, [{ oldEmails: ["andi@sat.co.id"], newEmail: "andi.baru@sat.co.id" }]);

    // Stale event (occurredAt sama / lebih tua) -> ignored stale_event
    const staleRes = await service.processEvent({ rawBody: updateBody, headers: signEvent(updateBody, nowSec) });
    assert.equal(staleRes.body.result, "ignored");
    assert.equal(staleRes.body.reason, "stale_event");

    // Unknown user -> 200 ignored unknown_user
    const unknownBody = JSON.stringify({
        eventId: "evt_unknown_1",
        type: "user.updated",
        occurredAt: "2026-11-30T11:51:00.000Z",
        moduleId: "building",
        user: {
            spartaUserId: "sparta_ghost",
            email: "ghost@sat.co.id",
            fullName: "Ghost"
        }
    });
    const unknownRes = await service.processEvent({ rawBody: unknownBody, headers: signEvent(unknownBody, nowSec) });
    assert.equal(unknownRes.body.result, "ignored");
    assert.equal(unknownRes.body.reason, "unknown_user");

    // Email bentrok -> 409
    const conflictBody = JSON.stringify({
        eventId: "evt_conflict_1",
        type: "user.updated",
        occurredAt: "2026-11-30T11:52:00.000Z",
        moduleId: "building",
        user: {
            spartaUserId: "sparta_andi",
            employeeId: "10001",
            email: "budi@sat.co.id",
            fullName: "Andi Bentrok"
        }
    });
    await assert.rejects(
        () => service.processEvent({ rawBody: conflictBody, headers: signEvent(conflictBody, nowSec) }),
        (err: unknown) => err instanceof AppError && err.statusCode === 409
    );
});

test("access.revoked dan user.deactivated menonaktifkan akun tanpa menghapus baris, mencabut sesi, dan memblokir login SSO", async () => {
    const nowMs = Date.UTC(2026, 10, 30, 12, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);
    const revokedEmailsCalls: string[][] = [];

    const repo = createInMemoryProvisioningRepo([
        {
            id: 1,
            cabang: "CIKOKOL",
            nama_lengkap: "Sari",
            jabatan: "BRANCH BUILDING COORDINATOR",
            email_sat: "sari@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_sari",
            employee_id: "50001",
            is_active: true,
            last_provisioned_at: null
        }
    ]);

    const provService = createProvisioningService({
        secret: TEST_SECRET,
        userRepo: repo,
        revokeAllForEmails: async (emails) => {
            revokedEmailsCalls.push(emails);
            return emails.length;
        },
        now: () => nowMs
    });

    const revokeBody = JSON.stringify({
        eventId: "evt_revoke_1",
        type: "user.deactivated",
        occurredAt: "2026-11-30T11:55:00.000Z",
        moduleId: "building",
        user: {
            spartaUserId: "sparta_sari",
            employeeId: "50001",
            email: "sari@sat.co.id",
            fullName: "Sari"
        }
    });

    const res = await provService.processEvent({ rawBody: revokeBody, headers: signEvent(revokeBody, nowSec) });
    assert.equal(res.body.action, "deactivated");
    assert.equal(repo.rows.length, 1);
    assert.equal(repo.rows[0].is_active, false);
    assert.deepEqual(revokedEmailsCalls, [["sari@sat.co.id"]]);

    // SSO login guard harus menolak user nonaktif
    const ssoService = createSsoService({
        ssoExchangeUrl: "http://portal.local/v1/sso/exchange",
        jwtSecret: "test_jwt_secret_min_16",
        expectedInternalApiKey: "internal_key_12345678",
        fetchFn: (async () =>
            new Response(
                JSON.stringify({
                    data: {
                        user: {
                            contractVersion: 2,
                            spartaUserId: "sparta_sari",
                            employeeId: "50001",
                            email: "sari@sat.co.id",
                            access: ["building"]
                        }
                    }
                }),
                { status: 200, headers: { "Content-Type": "application/json" } }
            )) as typeof fetch,
        userRepo: repo,
        findAlamatCabangByCabang: async () => null,
        findCoveredBranchesByUserCabangId: async () => [],
        createAuthSession: async () => ({ access_token: "unused", expires_at: "2026-12-01T00:00:00.000Z" }),
        cleanUpBranchGroups: (users) => users,
        logger: { warn: () => {}, error: () => {} }
    });

    const cbRes = await ssoService.handleCallbackToken("tok_sari");
    assert.deepEqual(cbRes, { ok: false, errorCode: "user_inactive" });
});

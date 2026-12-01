import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { ZodError } from "zod";
import { AppError } from "../../common/app-error";
import type { UserCabangRow } from "../user-cabang/user-cabang.schema";
import { createUserCabangService } from "../user-cabang/user-cabang.service-factory";
import { createSsoControllers } from "./sso.controllers";
import { createSsoService } from "./sso.service";

function createIntegrationUserRepo(initialRows: UserCabangRow[]) {
    let rows = initialRows.map((row) => ({ ...row }));
    let nextId = rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;

    return {
        get rows() {
            return rows;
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
        async updateLastLoginById(): Promise<void> {},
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

async function startTestServers(initialRows: UserCabangRow[]) {
    const tokenResponses = new Map<string, { status: number; body: unknown }>();
    const portalRequests: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: unknown }> = [];

    const portalServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
            const rawBody = Buffer.concat(chunks).toString("utf8");
            const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
            portalRequests.push({
                method: req.method ?? "GET",
                url: req.url ?? "/",
                headers: req.headers,
                body
            });

            if (req.method === "POST" && req.url === "/v1/sso/exchange") {
                const launchToken = String(body.launchToken ?? "");
                const entry = tokenResponses.get(launchToken);
                if (!entry) {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: { code: "INVALID_SSO_TOKEN" } }));
                    return;
                }
                res.writeHead(entry.status, { "Content-Type": "application/json" });
                res.end(JSON.stringify(entry.body));
                return;
            }

            if (req.method === "POST" && req.url === "/v1/admin/users/sync") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(
                    JSON.stringify({
                        data: {
                            id: "sparta_s2s_user_1",
                            spartaUserId: "sparta_s2s_user_1"
                        }
                    })
                );
                return;
            }

            if (req.method === "POST" && req.url === "/v1/admin/users/sync-delete") {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: true }));
                return;
            }

            res.writeHead(404);
            res.end();
        });
    });

    await new Promise<void>((resolve) => portalServer.listen(0, "127.0.0.1", () => resolve()));
    const portalPort = (portalServer.address() as AddressInfo).port;
    const portalBaseUrl = `http://127.0.0.1:${portalPort}`;

    const repo = createIntegrationUserRepo(initialRows);
    const ssoService = createSsoService({
        ssoExchangeUrl: `${portalBaseUrl}/v1/sso/exchange`,
        jwtSecret: "integration_test_jwt_secret_1234",
        expectedInternalApiKey: "integration_internal_key_1234",
        fetchFn: fetch,
        userRepo: repo,
        findAlamatCabangByCabang: async (cabang) => ({ cabang, alamat: `Jl. ${cabang}` }),
        findCoveredBranchesByUserCabangId: async () => [],
        createAuthSession: async (input) => ({
            access_token: `sparta_sess_${input.cabang}`,
            expires_at: "2026-12-01T00:00:00.000Z"
        }),
        cleanUpBranchGroups: (users) => users,
        logger: { warn: () => {}, error: () => {} }
    });

    const controllers = createSsoControllers(ssoService, "http://frontend.local");
    const app = express();
    app.use(express.json());
    app.get("/api/auth/sso/callback", controllers.ssoCallback);
    app.post("/api/auth/sso/resolve", controllers.ssoResolve);
    app.post("/api/sso/webhook/email", controllers.ssoWebhookEmail);
    app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        if (error instanceof ZodError) {
            return res.status(422).json({ status: "error", message: "Validasi gagal" });
        }
        if (error instanceof AppError) {
            return res.status(error.statusCode).json({ status: "error", message: error.message });
        }
        return res.status(500).json({ status: "error", message: "Internal error" });
    });

    const apiServer = http.createServer(app);
    await new Promise<void>((resolve) => apiServer.listen(0, "127.0.0.1", () => resolve()));
    const apiPort = (apiServer.address() as AddressInfo).port;
    const apiBaseUrl = `http://127.0.0.1:${apiPort}`;

    return {
        portalBaseUrl,
        apiBaseUrl,
        repo,
        tokenResponses,
        portalRequests,
        async close() {
            await new Promise<void>((resolve) => apiServer.close(() => resolve()));
            await new Promise<void>((resolve) => portalServer.close(() => resolve()));
        }
    };
}

test("Integration SSO v2: callback -> exchange -> resolve -> ganti email -> kontraktor tanpa NIK -> legacy v1 -> multi-role", async () => {
    const env = await startTestServers([
        {
            id: 1,
            cabang: "CIKOKOL",
            nama_lengkap: "Andi Halim",
            jabatan: "BRANCH BUILDING COORDINATOR",
            email_sat: "andi@sat.co.id",
            nama_pt: null,
            sparta_user_id: null,
            employee_id: "2010123456"
        },
        {
            id: 2,
            cabang: "SEMARANG",
            nama_lengkap: "Kontraktor Karya",
            jabatan: "KONTRAKTOR",
            email_sat: "ktk@vendor.co.id",
            nama_pt: "PT Karya",
            sparta_user_id: null,
            employee_id: null
        },
        {
            id: 3,
            cabang: "BANDUNG",
            nama_lengkap: "Dewi Legacy",
            jabatan: "BRANCH MANAGER",
            email_sat: "dewi@sat.co.id",
            nama_pt: null,
            sparta_user_id: null,
            employee_id: null
        },
        {
            id: 4,
            cabang: "HEAD OFFICE",
            nama_lengkap: "Multi Role User",
            jabatan: "PROJECT PLANNING & DEVELOPMENT MANAGER",
            email_sat: "multi@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_multi",
            employee_id: "99001"
        },
        {
            id: 5,
            cabang: "LAMPUNG",
            nama_lengkap: "Multi Role User",
            jabatan: "BRANCH BUILDING & MAINTENANCE MANAGER",
            email_sat: "multi@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_multi",
            employee_id: "99001"
        }
    ]);

    try {
        // 1. Alur SSO v2 karyawan (pertama kali login, tautkan spartaUserId)
        env.tokenResponses.set("tok_andi_1", {
            status: 200,
            body: {
                data: {
                    user: {
                        contractVersion: 2,
                        spartaUserId: "sparta_andi",
                        employeeId: "2010123456",
                        email: "andi@sat.co.id",
                        fullName: "Andi Halim",
                        branch: "CIKOKOL",
                        branchCode: "KZ01",
                        access: ["building"]
                    }
                }
            }
        });

        const cbRes1 = await fetch(`${env.apiBaseUrl}/api/auth/sso/callback?token=tok_andi_1`, {
            redirect: "manual"
        });
        assert.equal(cbRes1.status, 302);
        const location1 = cbRes1.headers.get("location") ?? "";
        const payload1 = new URL(location1).searchParams.get("sso_payload");
        assert.ok(payload1);
        assert.equal(env.repo.rows[0].sparta_user_id, "sparta_andi");

        const resolve1 = await fetch(`${env.apiBaseUrl}/api/auth/sso/resolve`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ payload: payload1 })
        });
        assert.equal(resolve1.status, 200);
        const body1 = (await resolve1.json()) as { data: Record<string, unknown> };
        assert.equal(body1.data.sparta_user_id, "sparta_andi");
        assert.equal(body1.data.employee_id, "2010123456");
        assert.equal(body1.data.access_token, "sparta_sess_CIKOKOL");

        // 2. Karyawan ganti email di Portal, login kedua dengan spartaUserId yang sama tetap berhasil & email diperbarui
        env.tokenResponses.set("tok_andi_2", {
            status: 200,
            body: {
                data: {
                    user: {
                        contractVersion: 2,
                        spartaUserId: "sparta_andi",
                        employeeId: "2010123456",
                        email: "andi.new@sat.co.id",
                        fullName: "Andi Halim",
                        branch: "CIKOKOL",
                        branchCode: "KZ01",
                        access: ["building"]
                    }
                }
            }
        });
        const cbRes2 = await fetch(`${env.apiBaseUrl}/api/auth/sso/callback?token=tok_andi_2`, {
            redirect: "manual"
        });
        const payload2 = new URL(cbRes2.headers.get("location") ?? "").searchParams.get("sso_payload");
        const resolve2 = await fetch(`${env.apiBaseUrl}/api/auth/sso/resolve`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ payload: payload2 })
        });
        assert.equal(resolve2.status, 200);
        const body2 = (await resolve2.json()) as { data: Record<string, unknown> };
        assert.equal(body2.data.email_sat, "andi.new@sat.co.id");

        // 3. Kontraktor tanpa NIK (employeeId: null)
        env.tokenResponses.set("tok_ktk", {
            status: 200,
            body: {
                data: {
                    user: {
                        contractVersion: 2,
                        spartaUserId: "sparta_ktk",
                        employeeId: null,
                        email: "ktk@vendor.co.id",
                        fullName: "Kontraktor Karya",
                        branch: "SEMARANG",
                        branchCode: "HZ01",
                        access: ["building"]
                    }
                }
            }
        });
        const cbKtk = await fetch(`${env.apiBaseUrl}/api/auth/sso/callback?token=tok_ktk`, {
            redirect: "manual"
        });
        const payloadKtk = new URL(cbKtk.headers.get("location") ?? "").searchParams.get("sso_payload");
        const resolveKtk = await fetch(`${env.apiBaseUrl}/api/auth/sso/resolve`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ payload: payloadKtk })
        });
        assert.equal(resolveKtk.status, 200);
        const bodyKtk = (await resolveKtk.json()) as { data: Record<string, unknown> };
        assert.equal(bodyKtk.data.sparta_user_id, "sparta_ktk");
        assert.equal(bodyKtk.data.employee_id, null);

        // 4. Legacy SSO v1 (tanpa contractVersion, spartaUserId, employeeId)
        env.tokenResponses.set("tok_v1", {
            status: 200,
            body: {
                data: {
                    user: {
                        email: "dewi@sat.co.id",
                        fullName: "Dewi Legacy",
                        branch: "BANDUNG",
                        access: ["building"]
                    }
                }
            }
        });
        const cbV1 = await fetch(`${env.apiBaseUrl}/api/auth/sso/callback?token=tok_v1`, {
            redirect: "manual"
        });
        const payloadV1 = new URL(cbV1.headers.get("location") ?? "").searchParams.get("sso_payload");
        const resolveV1 = await fetch(`${env.apiBaseUrl}/api/auth/sso/resolve`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ payload: payloadV1 })
        });
        assert.equal(resolveV1.status, 200);

        // 5. Multi-role / multi-cabang end-to-end
        env.tokenResponses.set("tok_multi", {
            status: 200,
            body: {
                data: {
                    user: {
                        contractVersion: 2,
                        spartaUserId: "sparta_multi",
                        employeeId: "99001",
                        email: "multi@sat.co.id",
                        access: ["building"]
                    }
                }
            }
        });
        const cbMulti = await fetch(`${env.apiBaseUrl}/api/auth/sso/callback?token=tok_multi`, {
            redirect: "manual"
        });
        const payloadMulti = new URL(cbMulti.headers.get("location") ?? "").searchParams.get("sso_payload");

        const resolveMulti1 = await fetch(`${env.apiBaseUrl}/api/auth/sso/resolve`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ payload: payloadMulti })
        });
        const bodyMulti1 = (await resolveMulti1.json()) as {
            data: { requires_account_selection: boolean; available_roles: UserCabangRow[] };
        };
        assert.equal(bodyMulti1.data.requires_account_selection, true);
        assert.equal(bodyMulti1.data.available_roles.length, 2);

        const resolveMulti2 = await fetch(`${env.apiBaseUrl}/api/auth/sso/resolve`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                payload: payloadMulti,
                cabang: "LAMPUNG",
                user_cabang_id: 5
            })
        });
        assert.equal(resolveMulti2.status, 200);
        const bodyMulti2 = (await resolveMulti2.json()) as { data: Record<string, unknown> };
        assert.equal(bodyMulti2.data.access_token, "sparta_sess_LAMPUNG");
    } finally {
        await env.close();
    }
});

test("Integration SSO error paths, webhook email, dan S2S sync end-to-end", async () => {
    const env = await startTestServers([
        {
            id: 10,
            cabang: "SURABAYA",
            nama_lengkap: "User Webhook",
            jabatan: "BRANCH MANAGER",
            email_sat: "wh.lama@sat.co.id",
            nama_pt: null,
            sparta_user_id: "sparta_wh_1",
            employee_id: "55001"
        }
    ]);

    try {
        // Error: token kosong -> invalid_sso_token
        const emptyRes = await fetch(`${env.apiBaseUrl}/api/auth/sso/callback`, { redirect: "manual" });
        assert.equal(emptyRes.headers.get("location"), "http://frontend.local/auth?error=invalid_sso_token");

        // Error: token ditolak Portal -> sso_exchange_failed
        const failedRes = await fetch(`${env.apiBaseUrl}/api/auth/sso/callback?token=unknown`, { redirect: "manual" });
        assert.equal(failedRes.headers.get("location"), "http://frontend.local/auth?error=sso_exchange_failed");

        // Error: tanpa akses building -> sso_no_access
        env.tokenResponses.set("tok_no_access", {
            status: 200,
            body: {
                data: {
                    user: {
                        contractVersion: 2,
                        spartaUserId: "sparta_wh_1",
                        email: "wh.lama@sat.co.id",
                        access: ["maintenance"]
                    }
                }
            }
        });
        const noAccessRes = await fetch(`${env.apiBaseUrl}/api/auth/sso/callback?token=tok_no_access`, {
            redirect: "manual"
        });
        assert.equal(noAccessRes.headers.get("location"), "http://frontend.local/auth?error=sso_no_access");

        // Error: user tidak ditemukan di Building -> user_not_found
        env.tokenResponses.set("tok_missing_user", {
            status: 200,
            body: {
                data: {
                    user: {
                        contractVersion: 2,
                        spartaUserId: "sparta_ghost",
                        email: "ghost@sat.co.id",
                        access: ["building"]
                    }
                }
            }
        });
        const missingUserRes = await fetch(`${env.apiBaseUrl}/api/auth/sso/callback?token=tok_missing_user`, {
            redirect: "manual"
        });
        assert.equal(missingUserRes.headers.get("location"), "http://frontend.local/auth?error=user_not_found");

        // Error: JWT tidak valid di /resolve -> 401
        const badResolveRes = await fetch(`${env.apiBaseUrl}/api/auth/sso/resolve`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ payload: "not.a.valid.jwt" })
        });
        assert.equal(badResolveRes.status, 401);

        // Webhook email: key salah -> 401
        const badKeyRes = await fetch(`${env.apiBaseUrl}/api/sso/webhook/email`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-sparta-internal-key": "wrong_key"
            },
            body: JSON.stringify({ oldEmail: "wh.lama@sat.co.id", newEmail: "wh.baru@sat.co.id" })
        });
        assert.equal(badKeyRes.status, 401);

        // Webhook email: update via spartaUserId
        const whByIdRes = await fetch(`${env.apiBaseUrl}/api/sso/webhook/email`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-sparta-internal-key": "integration_internal_key_1234"
            },
            body: JSON.stringify({ spartaUserId: "sparta_wh_1", newEmail: "wh.viaid@sat.co.id" })
        });
        assert.equal(whByIdRes.status, 200);
        assert.equal(env.repo.rows[0].email_sat, "wh.viaid@sat.co.id");

        // Webhook email: fallback update via oldEmail
        const whByEmailRes = await fetch(`${env.apiBaseUrl}/api/sso/webhook/email`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-sparta-internal-key": "integration_internal_key_1234"
            },
            body: JSON.stringify({ oldEmail: "wh.viaid@sat.co.id", newEmail: "wh.viaemail@sat.co.id" })
        });
        assert.equal(whByEmailRes.status, 200);
        assert.equal(env.repo.rows[0].email_sat, "wh.viaemail@sat.co.id");

        // S2S Sync end-to-end melawan mock Portal HTTP server
        const userCabangService = createUserCabangService({
            repository: env.repo,
            fetchFn: fetch,
            getSsoConfig: async () => ({
                ssoApiUrl: env.portalBaseUrl,
                internalApiKey: "integration_internal_key_1234"
            }),
            logger: { error: () => {}, warn: () => {} }
        });

        const created1 = await userCabangService.create({
            cabang: "MAKASSAR",
            email_sat: "s2s@sat.co.id",
            nama_lengkap: "User S2S",
            jabatan: "BRANCH BUILDING SUPPORT",
            employee_id: "77001"
        });
        assert.equal(created1.sparta_user_id, "sparta_s2s_user_1");

        const created2 = await userCabangService.create({
            cabang: "LUWU",
            email_sat: "s2s@sat.co.id",
            nama_lengkap: "User S2S",
            jabatan: "BRANCH BUILDING COORDINATOR",
            employee_id: "77001"
        });

        await userCabangService.updateById(created1.id, { nama_lengkap: "User S2S Updated" });

        const syncDeletesBefore = env.portalRequests.filter((r) => r.url === "/v1/admin/users/sync-delete").length;
        await userCabangService.deleteById(created1.id);
        const syncDeletesAfterFirst = env.portalRequests.filter((r) => r.url === "/v1/admin/users/sync-delete").length;
        assert.equal(syncDeletesAfterFirst, syncDeletesBefore);

        await userCabangService.deleteById(created2.id);
        const syncDeleteRequests = env.portalRequests.filter((r) => r.url === "/v1/admin/users/sync-delete");
        assert.equal(syncDeleteRequests.length, syncDeletesBefore + 1);
        assert.equal((syncDeleteRequests[0].body as Record<string, unknown>).spartaUserId, "sparta_s2s_user_1");
    } finally {
        await env.close();
    }
});

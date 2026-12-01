import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { ZodError } from "zod";
import { AppError } from "../../common/app-error";
import type { UserCabangRow } from "../user-cabang/user-cabang.schema";
import { createProvisioningController } from "./provisioning.controllers";
import { createProvisioningService } from "./provisioning.service";
import { createSsoControllers } from "./sso.controllers";
import { createSsoService } from "./sso.service";

const PROVISIONING_SECRET = "integration_provisioning_secret_32chars";

function buildHeaders(rawBody: string, secret = PROVISIONING_SECRET) {
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
    return {
        "Content-Type": "application/json",
        "x-sparta-event-id": "evt_int_1",
        "x-sparta-timestamp": String(timestamp),
        "x-sparta-signature": signature
    };
}

function createFullInMemoryRepo(initialRows: UserCabangRow[] = []) {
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

async function startProvisioningTestEnv(options: { secret?: string; initialRows?: UserCabangRow[] } = {}) {
    const tokenPayloads = new Map<string, unknown>();
    const activeSessions = new Map<string, { email_sat: string }>();
    let sessionSeq = 1;

    const portalServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
            const userPayload = tokenPayloads.get(String(body.launchToken ?? ""));
            if (!userPayload) {
                res.writeHead(400);
                res.end(JSON.stringify({ error: "invalid" }));
                return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ data: { user: userPayload } }));
        });
    });

    await new Promise<void>((resolve) => portalServer.listen(0, "127.0.0.1", () => resolve()));
    const portalPort = (portalServer.address() as AddressInfo).port;

    const repo = createFullInMemoryRepo(options.initialRows);
    const revokeAllForEmails = async (emails: string[]) => {
        const target = new Set(emails.map((e) => e.trim().toLowerCase()));
        let count = 0;
        for (const [token, sess] of activeSessions.entries()) {
            if (target.has(sess.email_sat.trim().toLowerCase())) {
                activeSessions.delete(token);
                count++;
            }
        }
        return count;
    };

    const syncSessionEmail = async (oldEmails: string[], newEmail: string) => {
        const target = new Set(oldEmails.map((e) => e.trim().toLowerCase()));
        const normalizedNew = newEmail.trim().toLowerCase();
        let count = 0;
        for (const sess of activeSessions.values()) {
            if (target.has(sess.email_sat.trim().toLowerCase())) {
                sess.email_sat = normalizedNew;
                count++;
            }
        }
        return count;
    };

    const provService = createProvisioningService({
        secret: "secret" in options ? options.secret : PROVISIONING_SECRET,
        userRepo: repo,
        revokeAllForEmails,
        syncSessionEmail
    });

    const ssoService = createSsoService({
        ssoExchangeUrl: `http://127.0.0.1:${portalPort}/v1/sso/exchange`,
        jwtSecret: "integration_jwt_secret_16chars",
        expectedInternalApiKey: "internal_key_123456",
        fetchFn: fetch,
        userRepo: repo,
        findAlamatCabangByCabang: async (cabang) => ({ cabang, alamat: `Jl. ${cabang}` }),
        findCoveredBranchesByUserCabangId: async () => [],
        createAuthSession: async (input) => {
            const token = `sess_${sessionSeq++}`;
            activeSessions.set(token, { email_sat: input.email_sat });
            return { access_token: token, expires_at: "2026-12-01T00:00:00.000Z" };
        },
        cleanUpBranchGroups: (users) => users,
        logger: { warn: () => {}, error: () => {} }
    });

    const ssoControllers = createSsoControllers(ssoService, "http://frontend.local");
    const provController = createProvisioningController(provService);

    const app = express();
    app.use(
        express.json({
            limit: "10mb",
            verify: (req, _res, buf) => {
                (req as express.Request & { rawBody?: string }).rawBody = buf.toString("utf8");
            }
        })
    );
    app.post("/api/sparta/provisioning", provController);
    app.get("/api/auth/sso/callback", ssoControllers.ssoCallback);
    app.post("/api/auth/sso/resolve", ssoControllers.ssoResolve);
    app.get("/api/session-check", (req, res) => {
        const auth = req.get("authorization") ?? "";
        const token = auth.replace(/^Bearer\s+/i, "").trim();
        if (!activeSessions.has(token)) {
            return res.status(401).json({ status: "error" });
        }
        return res.json({ status: "ok" });
    });
    app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        if (error instanceof ZodError) {
            return res.status(422).json({ status: "error", message: "Validasi request gagal" });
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
        apiBaseUrl,
        repo,
        tokenPayloads,
        activeSessions,
        async close() {
            await new Promise<void>((resolve) => apiServer.close(() => resolve()));
            await new Promise<void>((resolve) => portalServer.close(() => resolve()));
        }
    };
}

test("Integration Provisioning lifecycle: create -> SSO login -> user.updated -> duplicate stale -> user.deactivated -> reactivated", async () => {
    const env = await startProvisioningTestEnv();

    try {
        // 1. access.granted buat akun baru
        const grantBody = JSON.stringify({
            eventId: "evt_1",
            type: "access.granted",
            occurredAt: "2026-11-30T10:00:00.000Z",
            moduleId: "building",
            user: {
                spartaUserId: "sparta_u1",
                employeeId: "90001",
                email: "rino@sat.co.id",
                fullName: "Rino Awal",
                branch: "CIKOKOL"
            },
            access: { isActive: true, role: "BRANCH BUILDING COORDINATOR" }
        });
        const grantRes = await fetch(`${env.apiBaseUrl}/api/sparta/provisioning`, {
            method: "POST",
            headers: buildHeaders(grantBody),
            body: grantBody
        });
        assert.equal(grantRes.status, 200);
        assert.equal(env.repo.rows.length, 1);
        assert.equal(env.repo.rows[0].jabatan, "BRANCH BUILDING COORDINATOR");

        // 2. User login lewat SSO dan mendapat sesi aktif
        env.tokenPayloads.set("tok_1", {
            contractVersion: 2,
            spartaUserId: "sparta_u1",
            employeeId: "90001",
            email: "rino@sat.co.id",
            access: ["building"]
        });
        const cb1 = await fetch(`${env.apiBaseUrl}/api/auth/sso/callback?token=tok_1`, { redirect: "manual" });
        const payload1 = new URL(cb1.headers.get("location") ?? "").searchParams.get("sso_payload");
        const resolve1 = await fetch(`${env.apiBaseUrl}/api/auth/sso/resolve`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ payload: payload1 })
        });
        const sessionToken = ((await resolve1.json()) as { data: { access_token: string } }).data.access_token;
        const sessCheck1 = await fetch(`${env.apiBaseUrl}/api/session-check`, {
            headers: { Authorization: `Bearer ${sessionToken}` }
        });
        assert.equal(sessCheck1.status, 200);

        // 3. user.updated ubah nama & email, jabatan tetap
        const updateBody = JSON.stringify({
            eventId: "evt_2",
            type: "user.updated",
            occurredAt: "2026-11-30T10:05:00.000Z",
            moduleId: "building",
            user: {
                spartaUserId: "sparta_u1",
                employeeId: "90001",
                email: "rino.baru@sat.co.id",
                fullName: "Rino Baru"
            }
        });
        const updRes = await fetch(`${env.apiBaseUrl}/api/sparta/provisioning`, {
            method: "POST",
            headers: buildHeaders(updateBody),
            body: updateBody
        });
        assert.equal(updRes.status, 200);
        assert.equal(env.repo.rows[0].email_sat, "rino.baru@sat.co.id");
        assert.equal(env.repo.rows[0].nama_lengkap, "Rino Baru");
        assert.equal(env.repo.rows[0].jabatan, "BRANCH BUILDING COORDINATOR");

        // 4. Replay event duplikat -> ignored stale_event
        const replayRes = await fetch(`${env.apiBaseUrl}/api/sparta/provisioning`, {
            method: "POST",
            headers: buildHeaders(updateBody),
            body: updateBody
        });
        assert.equal(replayRes.status, 200);
        assert.equal(((await replayRes.json()) as { reason: string }).reason, "stale_event");

        // 5. user.deactivated -> sesi lama langsung mati dan SSO login ditolak user_inactive
        const deactivateBody = JSON.stringify({
            eventId: "evt_3",
            type: "user.deactivated",
            occurredAt: "2026-11-30T10:10:00.000Z",
            moduleId: "building",
            user: {
                spartaUserId: "sparta_u1",
                employeeId: "90001",
                email: "rino.baru@sat.co.id",
                fullName: "Rino Baru"
            }
        });
        const deactRes = await fetch(`${env.apiBaseUrl}/api/sparta/provisioning`, {
            method: "POST",
            headers: buildHeaders(deactivateBody),
            body: deactivateBody
        });
        assert.equal(deactRes.status, 200);

        const sessCheckAfterDeact = await fetch(`${env.apiBaseUrl}/api/session-check`, {
            headers: { Authorization: `Bearer ${sessionToken}` }
        });
        assert.equal(sessCheckAfterDeact.status, 401);

        env.tokenPayloads.set("tok_2", {
            contractVersion: 2,
            spartaUserId: "sparta_u1",
            employeeId: "90001",
            email: "rino.baru@sat.co.id",
            access: ["building"]
        });
        const cbInactive = await fetch(`${env.apiBaseUrl}/api/auth/sso/callback?token=tok_2`, { redirect: "manual" });
        assert.equal(cbInactive.headers.get("location"), "http://frontend.local/auth?error=user_inactive");

        // 6. access.granted mengaktifkan kembali -> SSO login berhasil lagi
        const regrantBody = JSON.stringify({
            eventId: "evt_4",
            type: "access.granted",
            occurredAt: "2026-11-30T10:15:00.000Z",
            moduleId: "building",
            user: {
                spartaUserId: "sparta_u1",
                employeeId: "90001",
                email: "rino.baru@sat.co.id",
                fullName: "Rino Baru"
            },
            access: { isActive: true, role: "BRANCH BUILDING COORDINATOR" }
        });
        const regrantRes = await fetch(`${env.apiBaseUrl}/api/sparta/provisioning`, {
            method: "POST",
            headers: buildHeaders(regrantBody),
            body: regrantBody
        });
        assert.equal(regrantRes.status, 200);

        const cbActiveAgain = await fetch(`${env.apiBaseUrl}/api/auth/sso/callback?token=tok_2`, { redirect: "manual" });
        assert.ok(cbActiveAgain.headers.get("location")?.includes("sso_payload="));
    } finally {
        await env.close();
    }
});

test("Integration Provisioning error paths: 401 signature, 400 moduleId, 409 email conflict, dan 503 secret kosong", async () => {
    const env = await startProvisioningTestEnv({
        initialRows: [
            {
                id: 1,
                cabang: "CIKOKOL",
                nama_lengkap: "User A",
                jabatan: "BRANCH MANAGER",
                email_sat: "a@sat.co.id",
                nama_pt: null,
                sparta_user_id: "sparta_a",
                employee_id: "101"
            },
            {
                id: 2,
                cabang: "MEDAN",
                nama_lengkap: "User B",
                jabatan: "BRANCH MANAGER",
                email_sat: "b@sat.co.id",
                nama_pt: null,
                sparta_user_id: "sparta_b",
                employee_id: "102"
            }
        ]
    });

    try {
        // 401 signature salah
        const badSigRes = await fetch(`${env.apiBaseUrl}/api/sparta/provisioning`, {
            method: "POST",
            headers: buildHeaders("{}", "wrong_secret_32_characters_minimum"),
            body: "{}"
        });
        assert.equal(badSigRes.status, 401);

        // 400 moduleId salah
        const wrongModuleBody = JSON.stringify({
            eventId: "evt_mod",
            type: "user.updated",
            occurredAt: "2026-11-30T10:00:00.000Z",
            moduleId: "energy",
            user: { spartaUserId: "sparta_a", email: "a@sat.co.id", fullName: "User A" }
        });
        const wrongModuleRes = await fetch(`${env.apiBaseUrl}/api/sparta/provisioning`, {
            method: "POST",
            headers: buildHeaders(wrongModuleBody),
            body: wrongModuleBody
        });
        assert.equal(wrongModuleRes.status, 400);

        // 409 email bentrok
        const conflictBody = JSON.stringify({
            eventId: "evt_conf",
            type: "user.updated",
            occurredAt: "2026-11-30T10:00:00.000Z",
            moduleId: "building",
            user: { spartaUserId: "sparta_a", email: "b@sat.co.id", fullName: "User A" }
        });
        const conflictRes = await fetch(`${env.apiBaseUrl}/api/sparta/provisioning`, {
            method: "POST",
            headers: buildHeaders(conflictBody),
            body: conflictBody
        });
        assert.equal(conflictRes.status, 409);
    } finally {
        await env.close();
    }

    // 503 secret belum diset
    const envUnconfigured = await startProvisioningTestEnv({ secret: undefined });
    try {
        const res503 = await fetch(`${envUnconfigured.apiBaseUrl}/api/sparta/provisioning`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}"
        });
        assert.equal(res503.status, 503);
    } finally {
        await envUnconfigured.close();
    }
});

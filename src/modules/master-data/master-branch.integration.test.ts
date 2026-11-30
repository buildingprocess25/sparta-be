import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { AppError } from "../../common/app-error";
import { createMasterBranchService, normalizeMasterBranchKey, resolveBranchFromMaster } from "./master-branch.service";
import type {
    BranchBackfillSummary,
    MasterAreaRow,
    MasterBranchRepository,
    MasterBranchRow,
    MasterSyncStateRow,
    UpsertAreaInput,
    UpsertBranchInput
} from "./master-branch.types";
import { createMasterDataRouter } from "./master-data.controllers";

function createIntegrationMasterEnv(options: {
    initialTexts?: string[];
    portalStatus?: number;
} = {}) {
    const areas = new Map<string, MasterAreaRow>();
    const branches = new Map<string, MasterBranchRow>();
    const syncStates = new Map<string, MasterSyncStateRow>();
    const localTexts = new Map<string, string | null>(
        (options.initialTexts ?? []).map((text) => [text, null])
    );

    const repo: MasterBranchRepository = {
        async upsertAreas(inputs: UpsertAreaInput[]): Promise<number> {
            for (const item of inputs) {
                areas.set(item.code, {
                    code: item.code,
                    name: item.name,
                    is_active: item.isActive,
                    portal_updated_at: item.updatedAt ?? null,
                    synced_at: new Date().toISOString()
                });
            }
            return inputs.length;
        },
        async listAreas(filter?: { activeOnly?: boolean }): Promise<MasterAreaRow[]> {
            return Array.from(areas.values()).filter((a) => !filter?.activeOnly || a.is_active);
        },
        async upsertBranches(inputs: UpsertBranchInput[]): Promise<number> {
            for (const item of inputs) {
                branches.set(item.code, {
                    code: item.code,
                    name: item.name,
                    address: item.address ?? null,
                    area_code: item.areaCode ?? null,
                    is_active: item.isActive,
                    aliases: Array.from(new Set((item.aliases ?? []).map(normalizeMasterBranchKey).filter(Boolean))),
                    portal_updated_at: item.updatedAt ?? null,
                    synced_at: new Date().toISOString()
                });
            }
            return inputs.length;
        },
        async listBranches(filter?: { activeOnly?: boolean; search?: string }): Promise<MasterBranchRow[]> {
            const q = filter?.search?.trim().toLowerCase() ?? "";
            return Array.from(branches.values()).filter((b) => {
                if (filter?.activeOnly && !b.is_active) return false;
                if (!q) return true;
                return b.code.toLowerCase().includes(q) || b.name.toLowerCase().includes(q);
            });
        },
        async findBranchByCodeOrName(input: string): Promise<MasterBranchRow | null> {
            const resolved = resolveBranchFromMaster(input, Array.from(branches.values()));
            return resolved.matched ? resolved.branch : null;
        },
        async getSyncState(entityKey: string): Promise<MasterSyncStateRow | null> {
            return syncStates.get(entityKey) ?? null;
        },
        async recordSyncSuccess(entityKey: string, input: { syncedAt: string; count: number }): Promise<void> {
            syncStates.set(entityKey, {
                entity_key: entityKey,
                last_synced_at: input.syncedAt,
                last_run_at: new Date().toISOString(),
                last_status: "SUCCESS",
                last_count: input.count,
                consecutive_failures: 0,
                last_error: null
            });
        },
        async recordSyncFailure(entityKey: string, errorMessage: string): Promise<number> {
            const prev = syncStates.get(entityKey);
            const next = (prev?.consecutive_failures ?? 0) + 1;
            syncStates.set(entityKey, {
                entity_key: entityKey,
                last_synced_at: prev?.last_synced_at ?? null,
                last_run_at: new Date().toISOString(),
                last_status: "FAILED",
                last_count: prev?.last_count ?? 0,
                consecutive_failures: next,
                last_error: errorMessage
            });
            return next;
        },
        async listDistinctUnmappedBranchTexts(): Promise<string[]> {
            return Array.from(localTexts.entries())
                .filter(([, code]) => code === null)
                .map(([text]) => text);
        },
        async applyBranchCodeBackfill(mappings: Array<{ rawText: string; branchCode: string }>): Promise<BranchBackfillSummary> {
            let count = 0;
            for (const m of mappings) {
                if (localTexts.get(m.rawText) === null) {
                    localTexts.set(m.rawText, m.branchCode);
                    count++;
                }
            }
            return {
                user_cabang: count,
                user_branch_coverage: 0,
                toko: 0,
                projek_planning: 0,
                dc_project: 0,
                dc_archive_project: 0,
                spk_backdate_branch_policy: 0,
                total: count
            };
        }
    };

    return { repo, localTexts, branches, areas, syncStates };
}

test("Integration Master Branch: full sync, incremental updatedSince, otorisasi role, activeOnly filter, dan error tracking", async () => {
    const store = createIntegrationMasterEnv({
        initialTexts: ["CIKOKOL", "BALARAJA", "BEKASI", "CILEUNGSI_2", "CABANG_MISTERIUS"]
    });
    const portalCalls: Array<{ url: string; key: string | undefined }> = [];
    let portalErrorCode: number | null = null;
    let syncPhase = 1;

    const portalServer = http.createServer((req, res) => {
        const keyHeader = req.headers["x-sparta-internal-key"];
        const key = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader;
        portalCalls.push({ url: req.url ?? "/", key });

        if (key !== "portal_internal_secret_1234") {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "unauthorized" }));
            return;
        }

        if (portalErrorCode) {
            res.writeHead(portalErrorCode, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "portal down" }));
            return;
        }

        const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
        if (parsedUrl.pathname === "/v1/master/areas") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    data:
                        syncPhase === 1
                            ? [
                                  { code: "BANTEN", name: "Banten", isActive: true, updatedAt: "2026-11-30T00:00:00.000Z" },
                                  { code: "JABODETABEK", name: "Jabodetabek", isActive: true, updatedAt: "2026-11-30T00:00:00.000Z" }
                              ]
                            : [],
                    meta: { syncedAt: syncPhase === 1 ? "2026-11-30T01:00:00.000Z" : "2026-11-30T02:00:00.000Z" }
                })
            );
            return;
        }

        if (parsedUrl.pathname === "/v1/master/branches") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    data:
                        syncPhase === 1
                            ? [
                                  {
                                      code: "KZ01",
                                      name: "CIKOKOL",
                                      address: "Jl. MH Thamrin No. 9",
                                      areaCode: "BANTEN",
                                      isActive: true,
                                      aliases: ["CIKOKOL", "BALARAJA", "SERANG", "PARUNG", "TZ01"],
                                      updatedAt: "2026-11-30T00:00:00.000Z"
                                  },
                                  {
                                      code: "JZ01",
                                      name: "CILEUNGSI 2",
                                      address: "Jl. Raya Narogong",
                                      areaCode: "JABODETABEK",
                                      isActive: true,
                                      aliases: ["CILEUNGSI", "CILEUNGSI_2", "BEKASI", "KARAWANG", "BOGOR"],
                                      updatedAt: "2026-11-30T00:00:00.000Z"
                                  },
                                  {
                                      code: "TZ01",
                                      name: "BALARAJA",
                                      address: null,
                                      areaCode: "BANTEN",
                                      isActive: false,
                                      aliases: ["BALARAJA"],
                                      updatedAt: "2026-11-30T00:00:00.000Z"
                                  }
                              ]
                            : [
                                  {
                                      code: "KZ01",
                                      name: "CIKOKOL",
                                      address: "Jl. MH Thamrin No. 9",
                                      areaCode: "BANTEN",
                                      isActive: true,
                                      aliases: ["CIKOKOL", "BALARAJA", "SERANG", "PARUNG", "TZ01", "CABANG_MISTERIUS"],
                                      updatedAt: "2026-11-30T01:30:00.000Z"
                                  }
                              ],
                    meta: { syncedAt: syncPhase === 1 ? "2026-11-30T01:00:05.000Z" : "2026-11-30T02:00:05.000Z" }
                })
            );
            return;
        }

        res.writeHead(404);
        res.end();
    });

    await new Promise<void>((resolve) => portalServer.listen(0, "127.0.0.1", () => resolve()));
    const portalPort = (portalServer.address() as AddressInfo).port;

    const service = createMasterBranchService({
        repository: store.repo,
        fetchFn: fetch,
        getPortalConfig: async () => ({
            ssoApiUrl: `http://127.0.0.1:${portalPort}`,
            internalApiKey: "portal_internal_secret_1234"
        }),
        logger: { warn: () => {}, log: () => {}, error: () => {} }
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        const roleHeader = req.get("x-test-role") ?? "BRANCH BUILDING SUPPORT";
        req.user = {
            session_id: 1,
            email_sat: "tester@sat.co.id",
            cabang: "HEAD OFFICE",
            nama_lengkap: "Tester",
            jabatan: roleHeader,
            roles: [roleHeader],
            nama_pt: null,
            expires_at: "2026-12-01T00:00:00.000Z"
        };
        next();
    });
    app.use("/api/master-data", createMasterDataRouter(service));
    app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        if (error instanceof AppError) {
            return res.status(error.statusCode).json({ status: "error", message: error.message });
        }
        return res.status(500).json({ status: "error", message: "Internal error" });
    });

    const apiServer = http.createServer(app);
    await new Promise<void>((resolve) => apiServer.listen(0, "127.0.0.1", () => resolve()));
    const apiPort = (apiServer.address() as AddressInfo).port;
    const apiBaseUrl = `http://127.0.0.1:${apiPort}`;

    try {
        // 1. Role biasa ditolak 403
        const forbiddenRes = await fetch(`${apiBaseUrl}/api/master-data/sync-branches`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-test-role": "BRANCH BUILDING COORDINATOR" },
            body: JSON.stringify({})
        });
        assert.equal(forbiddenRes.status, 403);

        // 2. Super Human berhasil full sync pertama
        const sync1Res = await fetch(`${apiBaseUrl}/api/master-data/sync-branches`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-test-role": "BUILDING & MAINTENANCE SUPER HUMAN" },
            body: JSON.stringify({})
        });
        assert.equal(sync1Res.status, 200);
        const sync1Body = (await sync1Res.json()) as {
            data: { areasSynced: number; branchesSynced: number; backfilledCount: number; unmappedBranches: string[] };
        };
        assert.equal(sync1Body.data.areasSynced, 2);
        assert.equal(sync1Body.data.branchesSynced, 3);
        assert.equal(sync1Body.data.backfilledCount, 4);
        assert.deepEqual(sync1Body.data.unmappedBranches, ["CABANG MISTERIUS"]);
        assert.equal(store.localTexts.get("BALARAJA"), "KZ01");
        assert.equal(store.localTexts.get("BEKASI"), "JZ01");

        // 3. GET /branches?activeOnly=true hanya mengembalikan 2 cabang aktif (TZ01 nonaktif tidak ikut)
        const activeBranchesRes = await fetch(`${apiBaseUrl}/api/master-data/branches?activeOnly=true`);
        const activeBranchesBody = (await activeBranchesRes.json()) as { data: MasterBranchRow[] };
        assert.equal(activeBranchesBody.data.length, 2);
        assert.equal(activeBranchesBody.data.some((b) => b.code === "TZ01"), false);

        // 4. Incremental sync dengan alias baru dari Portal memetakan CABANG_MISTERIUS
        syncPhase = 2;
        const sync2Res = await fetch(`${apiBaseUrl}/api/master-data/sync-branches`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-test-role": "STORE & BRANCH CONTROLLING SPECIALIST" },
            body: JSON.stringify({})
        });
        assert.equal(sync2Res.status, 200);
        const sync2Body = (await sync2Res.json()) as {
            data: { backfilledCount: number; unmappedBranches: string[] };
        };
        assert.equal(sync2Body.data.backfilledCount, 1);
        assert.deepEqual(sync2Body.data.unmappedBranches, []);
        assert.ok(portalCalls.some((c) => c.url.includes("updatedSince=2026-11-30T01%3A00%3A05.000Z")));

        // 5. Error Portal tercatat di sync-status
        portalErrorCode = 500;
        const errRes = await fetch(`${apiBaseUrl}/api/master-data/sync-branches`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-test-role": "BUILDING & MAINTENANCE SUPER HUMAN" },
            body: JSON.stringify({})
        });
        assert.equal(errRes.status, 502);

        const statusRes = await fetch(`${apiBaseUrl}/api/master-data/sync-status`);
        const statusBody = (await statusRes.json()) as {
            data: { areas: MasterSyncStateRow; branches: MasterSyncStateRow; unmappedBranches: string[] };
        };
        assert.equal(statusBody.data.areas.last_status, "FAILED");
        assert.equal(statusBody.data.areas.consecutive_failures, 1);
    } finally {
        await new Promise<void>((resolve) => apiServer.close(() => resolve()));
        await new Promise<void>((resolve) => portalServer.close(() => resolve()));
    }
});

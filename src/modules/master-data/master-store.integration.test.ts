import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { AppError } from "../../common/app-error";
import { createMaintenanceStoreService } from "../maintenance-store/maintenance-store.service-factory";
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
import { createMasterStoreService } from "./master-store.service";
import type {
    MasterStoreListFilter,
    MasterStoreListItem,
    MasterStoreRepository,
    UpsertStoreInput
} from "./master-store.types";

function createIntegrationStoreAndBranchRepo() {
    const areas = new Map<string, MasterAreaRow>();
    const branches = new Map<string, MasterBranchRow>();
    const stores = new Map<string, MasterStoreListItem>();
    const syncStates = new Map<string, MasterSyncStateRow>();

    const branchRepo: MasterBranchRepository = {
        async upsertAreas(inputs: UpsertAreaInput[]) {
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
        async listAreas() {
            return Array.from(areas.values());
        },
        async upsertBranches(inputs: UpsertBranchInput[]) {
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
        async listBranches() {
            return Array.from(branches.values());
        },
        async findBranchByCodeOrName(input: string) {
            const resolved = resolveBranchFromMaster(input, Array.from(branches.values()));
            return resolved.matched ? resolved.branch : null;
        },
        async getSyncState(entityKey: string) {
            return syncStates.get(entityKey) ?? null;
        },
        async recordSyncSuccess(entityKey: string, input: { syncedAt: string; count: number }) {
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
        async recordSyncFailure(entityKey: string, errorMessage: string) {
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
        async listDistinctUnmappedBranchTexts() {
            return [];
        },
        async applyBranchCodeBackfill(): Promise<BranchBackfillSummary> {
            return {
                user_cabang: 0,
                user_branch_coverage: 0,
                toko: 0,
                projek_planning: 0,
                dc_project: 0,
                dc_archive_project: 0,
                spk_backdate_branch_policy: 0,
                total: 0
            };
        }
    };

    const storeRepo: MasterStoreRepository = {
        async upsertStores(inputs: UpsertStoreInput[]) {
            for (const item of inputs) {
                const code = item.code.trim().toUpperCase();
                const branch = branches.get(item.branchCode);
                stores.set(code, {
                    code,
                    name: item.name,
                    branch_code: item.branchCode,
                    branch_name: branch?.name ?? item.branchCode,
                    sub_area: item.subArea ?? null,
                    brand: item.brand ?? null,
                    ownership_type: item.ownershipType ?? null,
                    address: item.address ?? null,
                    latitude: item.latitude ?? null,
                    longitude: item.longitude ?? null,
                    is_active: item.isActive,
                    portal_updated_at: item.updatedAt ?? null,
                    synced_at: new Date().toISOString()
                });
            }
            return inputs.length;
        },
        async countStores() {
            return stores.size;
        },
        async findByCode(code: string) {
            return stores.get(code.trim().toUpperCase()) ?? null;
        },
        async findByCodes(codes: string[]) {
            return codes
                .map((c) => stores.get(c.trim().toUpperCase()))
                .filter((s): s is MasterStoreListItem => Boolean(s));
        },
        async listStores(filter: MasterStoreListFilter = {}) {
            return Array.from(stores.values()).filter((s) => {
                if (filter.activeOnly && !s.is_active) return false;
                if (filter.excludeLawson && (s.brand ?? "").toUpperCase().includes("LAWSON")) return false;
                if (filter.branchCode && s.branch_code.toUpperCase() !== filter.branchCode.toUpperCase()) return false;
                if (filter.branchName) {
                    const q = normalizeMasterBranchKey(filter.branchName);
                    const b = branches.get(s.branch_code);
                    const matches =
                        s.branch_code.toUpperCase() === q
                        || normalizeMasterBranchKey(s.branch_name) === q
                        || Boolean(b?.aliases.includes(q))
                        || normalizeMasterBranchKey(s.sub_area).includes(q);
                    if (!matches) return false;
                }
                if (filter.search) {
                    const q = filter.search.trim().toLowerCase();
                    if (!s.code.toLowerCase().includes(q) && !s.name.toLowerCase().includes(q)) return false;
                }
                return true;
            });
        }
    };

    return { branchRepo, storeRepo, stores, syncStates };
}

test("Integration Master Store: sync-stores, filter RAB maintenance-stores, incremental deactivation, validate, dan sync-status", async () => {
    const { branchRepo, storeRepo, stores } = createIntegrationStoreAndBranchRepo();
    const portalCalls: Array<{ url: string; key: string | undefined }> = [];
    let phase = 1;

    const portalServer = http.createServer((req, res) => {
        const keyHeader = req.headers["x-sparta-internal-key"];
        const key = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader;
        portalCalls.push({ url: req.url ?? "/", key });

        const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
        if (parsedUrl.pathname === "/v1/master/areas") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ data: [], meta: { syncedAt: "2026-11-30T01:00:00.000Z" } }));
            return;
        }

        if (parsedUrl.pathname === "/v1/master/branches") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    data: [
                        {
                            code: "KZ01",
                            name: "CIKOKOL",
                            address: "Jl. MH Thamrin",
                            areaCode: "BANTEN",
                            isActive: true,
                            aliases: ["CIKOKOL", "BALARAJA"]
                        }
                    ],
                    meta: { syncedAt: "2026-11-30T01:00:00.000Z" }
                })
            );
            return;
        }

        if (parsedUrl.pathname === "/v1/master/stores") {
            if (parsedUrl.searchParams.get("moduleId") !== "building") {
                res.writeHead(400);
                res.end(JSON.stringify({ error: "missing moduleId" }));
                return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    data:
                        phase === 1
                            ? [
                                  {
                                      code: "T968",
                                      name: "RUKO BATAVIA",
                                      branchCode: "KZ01",
                                      subArea: "BALARAJA",
                                      brand: "ALFAMART",
                                      ownershipType: "REGULAR",
                                      address: "Jl. Batavia",
                                      isActive: true
                                  },
                                  {
                                      code: "T969",
                                      name: "SERANG BARU",
                                      branchCode: "KZ01",
                                      brand: "ALFAMART",
                                      ownershipType: "FRANCHISE",
                                      isActive: true
                                  },
                                  {
                                      code: "L001",
                                      name: "LAWSON CIKOKOL",
                                      branchCode: "KZ01",
                                      brand: "LAWSON",
                                      isActive: true
                                  }
                              ]
                            : [
                                  {
                                      code: "T969",
                                      name: "SERANG BARU",
                                      branchCode: "KZ01",
                                      brand: "ALFAMART",
                                      isActive: false
                                  }
                              ],
                    meta: { syncedAt: phase === 1 ? "2026-11-30T01:05:00.000Z" : "2026-11-30T02:05:00.000Z" }
                })
            );
            return;
        }

        res.writeHead(404);
        res.end();
    });

    await new Promise<void>((resolve) => portalServer.listen(0, "127.0.0.1", () => resolve()));
    const portalPort = (portalServer.address() as AddressInfo).port;
    const getPortalConfig = async () => ({
        ssoApiUrl: `http://127.0.0.1:${portalPort}`,
        internalApiKey: "portal_store_secret_1234"
    });

    const branchService = createMasterBranchService({
        repository: branchRepo,
        fetchFn: fetch,
        getPortalConfig
    });
    const storeService = createMasterStoreService({
        storeRepo,
        syncStateRepo: branchRepo,
        fetchFn: fetch,
        getPortalConfig
    });
    const maintStoreService = createMaintenanceStoreService({
        source: "portal",
        countPortalStores: () => storeRepo.countStores(),
        listPortalStores: (filter) => storeRepo.listStores(filter),
        listLegacyMaintenanceStores: async () => []
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        const roleHeader = req.get("x-test-role") ?? "BRANCH BUILDING SUPPORT";
        req.user = {
            session_id: 1,
            email_sat: "tester@sat.co.id",
            cabang: "CIKOKOL",
            nama_lengkap: "Tester",
            jabatan: roleHeader,
            roles: [roleHeader],
            nama_pt: null,
            expires_at: "2026-12-01T00:00:00.000Z"
        };
        next();
    });
    app.use("/api/master-data", createMasterDataRouter(branchService, storeService));
    app.get("/api/maintenance-stores", async (req, res) => {
        const branchName = typeof req.query.branchName === "string" ? req.query.branchName : undefined;
        const data = await maintStoreService.getStores(branchName);
        res.json({ success: true, data });
    });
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
        // Sync cabang dulu agar branch_name terisi
        await branchService.syncFromPortal();

        // 1. Role biasa ditolak 403
        const forbiddenRes = await fetch(`${apiBaseUrl}/api/master-data/sync-stores`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-test-role": "BRANCH BUILDING COORDINATOR" },
            body: JSON.stringify({})
        });
        assert.equal(forbiddenRes.status, 403);

        // 2. Super Human sync stores fase 1
        const sync1Res = await fetch(`${apiBaseUrl}/api/master-data/sync-stores`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-test-role": "BUILDING & MAINTENANCE SUPER HUMAN" },
            body: JSON.stringify({})
        });
        assert.equal(sync1Res.status, 200);
        const sync1Body = (await sync1Res.json()) as { data: { storesSynced: number } };
        assert.equal(sync1Body.data.storesSynced, 3);

        // 3. /api/maintenance-stores?branchName=CIKOKOL mengembalikan 2 toko ALFAMART (LAWSON dikecualikan)
        const rabRes = await fetch(`${apiBaseUrl}/api/maintenance-stores?branchName=CIKOKOL`);
        const rabBody = (await rabRes.json()) as {
            success: boolean;
            data: Array<{ code: string; name: string; branchName: string; brand: string }>;
        };
        assert.equal(rabBody.success, true);
        assert.equal(rabBody.data.length, 2);
        assert.equal(rabBody.data.some((s) => s.code === "L001"), false);
        assert.equal(rabBody.data[0].branchName, "CIKOKOL");

        // 4. Incremental sync menonaktifkan T969 -> hilang dari hasil aktif tetapi masih ada di histori lokal
        phase = 2;
        const sync2Res = await fetch(`${apiBaseUrl}/api/master-data/sync-stores`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-test-role": "STORE & BRANCH CONTROLLING SPECIALIST" },
            body: JSON.stringify({})
        });
        assert.equal(sync2Res.status, 200);
        assert.ok(portalCalls.some((c) => c.url.includes("/v1/master/stores?moduleId=building&updatedSince=")));
        assert.equal(stores.get("T969")?.is_active, false);

        const activeStoresRes = await fetch(`${apiBaseUrl}/api/master-data/stores?branchName=CIKOKOL&activeOnly=true`);
        const activeStoresBody = (await activeStoresRes.json()) as { data: MasterStoreListItem[] };
        assert.equal(activeStoresBody.data.some((s) => s.code === "T969"), false);
        assert.equal(activeStoresBody.data.some((s) => s.code === "T968"), true);

        // 5. Validate & sync-status
        const valRes = await fetch(`${apiBaseUrl}/api/master-data/stores/T968/validate`);
        const valBody = (await valRes.json()) as { data: { valid: boolean; existsInMaster: boolean } };
        assert.equal(valBody.data.valid, true);
        assert.equal(valBody.data.existsInMaster, true);

        const valInactiveRes = await fetch(`${apiBaseUrl}/api/master-data/stores/T969/validate`);
        const valInactiveBody = (await valInactiveRes.json()) as { data: { valid: boolean; existsInMaster: boolean; isActive: boolean } };
        assert.equal(valInactiveBody.data.valid, false);
        assert.equal(valInactiveBody.data.existsInMaster, true);
        assert.equal(valInactiveBody.data.isActive, false);

        const statusRes = await fetch(`${apiBaseUrl}/api/master-data/sync-status`);
        const statusBody = (await statusRes.json()) as {
            data: { areas: unknown; branches: unknown; stores: { last_status: string } };
        };
        assert.equal(statusBody.data.stores.last_status, "SUCCESS");
    } finally {
        await new Promise<void>((resolve) => apiServer.close(() => resolve()));
        await new Promise<void>((resolve) => portalServer.close(() => resolve()));
    }
});

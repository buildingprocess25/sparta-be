import assert from "node:assert/strict";
import test from "node:test";
import { AppError } from "../../common/app-error";
import { createMaintenanceStoreService } from "../maintenance-store/maintenance-store.service-factory";
import type { MasterSyncStateRow } from "./master-branch.types";
import { createMasterStoreService } from "./master-store.service";
import type {
    MasterStoreListFilter,
    MasterStoreListItem,
    MasterStoreRepository,
    UpsertStoreInput
} from "./master-store.types";

function createInMemoryStoreEnv(initialStores: MasterStoreListItem[] = []) {
    const stores = new Map<string, MasterStoreListItem>(
        initialStores.map((s) => [s.code.trim().toUpperCase(), { ...s }])
    );
    const syncStates = new Map<string, MasterSyncStateRow>();

    const storeRepo: MasterStoreRepository = {
        async upsertStores(inputs: UpsertStoreInput[]): Promise<number> {
            for (const item of inputs) {
                const code = item.code.trim().toUpperCase();
                stores.set(code, {
                    code,
                    name: item.name,
                    branch_code: item.branchCode,
                    branch_name: item.branchCode === "KZ01" ? "CIKOKOL" : item.branchCode === "JZ01" ? "CILEUNGSI 2" : item.branchCode,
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
        async countStores(): Promise<number> {
            return stores.size;
        },
        async findByCode(code: string): Promise<MasterStoreListItem | null> {
            return stores.get(code.trim().toUpperCase()) ?? null;
        },
        async findByCodes(codes: string[]): Promise<MasterStoreListItem[]> {
            return codes
                .map((c) => stores.get(c.trim().toUpperCase()))
                .filter((s): s is MasterStoreListItem => Boolean(s));
        },
        async listStores(filter: MasterStoreListFilter = {}): Promise<MasterStoreListItem[]> {
            return Array.from(stores.values()).filter((s) => {
                if (filter.activeOnly && !s.is_active) return false;
                if (filter.excludeLawson && (s.brand ?? "").toUpperCase().includes("LAWSON")) return false;
                if (filter.branchCode && s.branch_code.toUpperCase() !== filter.branchCode.toUpperCase()) return false;
                if (filter.branchName) {
                    const q = filter.branchName.trim().toUpperCase();
                    const matches =
                        s.branch_code.toUpperCase() === q
                        || (s.branch_name ?? "").toUpperCase().includes(q)
                        || (s.sub_area ?? "").toUpperCase().includes(q);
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

    const syncStateRepo = {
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
        }
    };

    return { stores, syncStates, storeRepo, syncStateRepo };
}

test("syncFromPortal stores mengirim moduleId=building, mendukung updatedSince, fullSync, dan mempertahankan toko nonaktif", async () => {
    const env = createInMemoryStoreEnv();
    const requestedUrls: string[] = [];
    let phase = 1;

    const mockFetch = (async (url: string | URL | Request) => {
        requestedUrls.push(String(url));
        if (phase === 1) {
            return new Response(
                JSON.stringify({
                    data: [
                        {
                            code: "T968",
                            name: "RUKO BATAVIA",
                            branchCode: "KZ01",
                            subArea: "BALARAJA",
                            brand: "ALFAMART",
                            ownershipType: "REGULAR",
                            address: "Jl. Raya Batavia No. 1",
                            isActive: true,
                            updatedAt: "2026-11-30T00:00:00.000Z"
                        }
                    ],
                    meta: { syncedAt: "2026-11-30T01:00:00.000Z", count: 1 }
                }),
                { status: 200 }
            );
        }

        return new Response(
            JSON.stringify({
                data: [
                    {
                        code: "T968",
                        name: "RUKO BATAVIA",
                        branchCode: "KZ01",
                        brand: "ALFAMART",
                        isActive: false,
                        updatedAt: "2026-11-30T01:30:00.000Z"
                    }
                ],
                meta: { syncedAt: "2026-11-30T02:00:00.000Z", count: 1 }
            }),
            { status: 200 }
        );
    }) as typeof fetch;

    const service = createMasterStoreService({
        storeRepo: env.storeRepo,
        syncStateRepo: env.syncStateRepo,
        fetchFn: mockFetch,
        getPortalConfig: async () => ({
            ssoApiUrl: "http://portal.local",
            internalApiKey: "test_internal_key_123456"
        })
    });

    // Run 1: initial sync
    const res1 = await service.syncFromPortal();
    assert.equal(res1.storesSynced, 1);
    assert.equal(requestedUrls[0], "http://portal.local/v1/master/stores?moduleId=building");
    assert.equal(env.stores.get("T968")?.is_active, true);

    // Run 2: incremental -> membawa updatedSince & menandai is_active = false tanpa menghapus baris
    phase = 2;
    await service.syncFromPortal();
    assert.equal(
        requestedUrls[1],
        "http://portal.local/v1/master/stores?moduleId=building&updatedSince=2026-11-30T01%3A00%3A00.000Z"
    );
    assert.equal(env.stores.size, 1);
    assert.equal(env.stores.get("T968")?.is_active, false);

    // Run 3: fullSync = true tidak membawa updatedSince
    await service.syncFromPortal({ fullSync: true });
    assert.equal(requestedUrls[2], "http://portal.local/v1/master/stores?moduleId=building");
});

test("syncFromPortal stores mencatat alert pada kegagalan ke-2 berturut-turut dan reset ke 0 saat sukses", async () => {
    const env = createInMemoryStoreEnv();
    const errorLogs: string[] = [];
    let shouldFail = true;

    const service = createMasterStoreService({
        storeRepo: env.storeRepo,
        syncStateRepo: env.syncStateRepo,
        fetchFn: (async () =>
            shouldFail
                ? new Response("Gateway Timeout", { status: 504 })
                : new Response(JSON.stringify({ data: [], meta: { syncedAt: "2026-11-30T03:00:00.000Z" } }), {
                      status: 200
                  })) as typeof fetch,
        getPortalConfig: async () => ({
            ssoApiUrl: "http://portal.local",
            internalApiKey: "test_internal_key_123456"
        }),
        logger: {
            warn: () => {},
            log: () => {},
            error: (msg: unknown) => errorLogs.push(String(msg))
        }
    });

    await assert.rejects(() => service.syncFromPortal(), (err: unknown) => err instanceof AppError && err.statusCode === 502);
    assert.equal(env.syncStates.get("stores")?.consecutive_failures, 1);
    assert.equal(errorLogs.length, 0);

    await assert.rejects(() => service.syncFromPortal(), (err: unknown) => err instanceof AppError && err.statusCode === 502);
    assert.equal(env.syncStates.get("stores")?.consecutive_failures, 2);
    assert.equal(errorLogs.length, 1);
    assert.ok(errorLogs[0].includes("MASTER SYNC ALERT"));

    shouldFail = false;
    await service.syncFromPortal();
    assert.equal(env.syncStates.get("stores")?.consecutive_failures, 0);
});

test("validateStoreCode dan enrichTokoWithMaster bekerja akurat untuk toko aktif, nonaktif, tak dikenal, dan tabel kosong", async () => {
    // 1. Tabel belum pernah di-sync
    const emptyEnv = createInMemoryStoreEnv();
    const emptyService = createMasterStoreService({
        storeRepo: emptyEnv.storeRepo,
        syncStateRepo: emptyEnv.syncStateRepo,
        getPortalConfig: async () => ({ ssoApiUrl: "http://portal.local", internalApiKey: "key" })
    });
    const unSyncedVal = await emptyService.validateStoreCode("T968");
    assert.deepEqual(unSyncedVal, {
        valid: true,
        existsInMaster: false,
        isActive: false,
        masterSynced: false,
        store: null
    });

    // 2. Tabel sudah ter-sync
    const env = createInMemoryStoreEnv([
        {
            code: "T968",
            name: "RUKO BATAVIA RESMI",
            branch_code: "KZ01",
            branch_name: "CIKOKOL",
            sub_area: "BALARAJA",
            brand: "ALFAMART",
            ownership_type: "REGULAR",
            address: "Jl. Resmi Batavia No. 9",
            latitude: -6.2,
            longitude: 106.5,
            is_active: true,
            portal_updated_at: null,
            synced_at: "2026-11-30T00:00:00.000Z"
        },
        {
            code: "T999",
            name: "TOKO TUTUP",
            branch_code: "JZ01",
            branch_name: "CILEUNGSI 2",
            sub_area: null,
            brand: "ALFAMART",
            ownership_type: "FRANCHISE",
            address: "Jl. Lama",
            latitude: null,
            longitude: null,
            is_active: false,
            portal_updated_at: null,
            synced_at: "2026-11-30T00:00:00.000Z"
        }
    ]);
    const service = createMasterStoreService({
        storeRepo: env.storeRepo,
        syncStateRepo: env.syncStateRepo,
        getPortalConfig: async () => ({ ssoApiUrl: "http://portal.local", internalApiKey: "key" })
    });

    const activeVal = await service.validateStoreCode("t968");
    assert.equal(activeVal.valid, true);
    assert.equal(activeVal.existsInMaster, true);
    assert.equal(activeVal.isActive, true);
    assert.equal(activeVal.masterSynced, true);

    const inactiveVal = await service.validateStoreCode("T999");
    assert.equal(inactiveVal.valid, false);
    assert.equal(inactiveVal.existsInMaster, true);
    assert.equal(inactiveVal.isActive, false);

    const unknownVal = await service.validateStoreCode("T000");
    assert.equal(unknownVal.valid, false);
    assert.equal(unknownVal.existsInMaster, false);

    const enrichedList = await service.enrichTokoListWithMaster([
        { id: 1, kode_toko: "T968", nama_toko: "Nama Proyek Lama", alamat: "Alamat Proyek Lama" },
        { id: 2, kode_toko: "T000", nama_toko: "Toko Belum Di Master", alamat: "Alamat Proyek" }
    ]);
    assert.equal(enrichedList[0].nama_toko, "RUKO BATAVIA RESMI");
    assert.equal(enrichedList[0].alamat, "Jl. Resmi Batavia No. 9");
    assert.equal(enrichedList[0].master_store_verified, true);
    assert.equal(enrichedList[1].nama_toko, "Toko Belum Di Master");
    assert.equal(enrichedList[1].master_store_verified, false);
});

test("createMaintenanceStoreService memakai Master Toko Portal (exclude LAWSON & nonaktif) dan fallback saat kosong", async () => {
    const env = createInMemoryStoreEnv([
        {
            code: "T101",
            name: "ALFA CIKOKOL",
            branch_code: "KZ01",
            branch_name: "CIKOKOL",
            sub_area: null,
            brand: "ALFAMART",
            ownership_type: "REGULAR",
            address: null,
            latitude: null,
            longitude: null,
            is_active: true,
            portal_updated_at: null,
            synced_at: "2026-11-30T00:00:00.000Z"
        },
        {
            code: "L202",
            name: "LAWSON CIKOKOL",
            branch_code: "KZ01",
            branch_name: "CIKOKOL",
            sub_area: null,
            brand: "LAWSON",
            ownership_type: "REGULAR",
            address: null,
            latitude: null,
            longitude: null,
            is_active: true,
            portal_updated_at: null,
            synced_at: "2026-11-30T00:00:00.000Z"
        },
        {
            code: "T303",
            name: "ALFA TUTUP",
            branch_code: "KZ01",
            branch_name: "CIKOKOL",
            sub_area: null,
            brand: "ALFAMART",
            ownership_type: "REGULAR",
            address: null,
            latitude: null,
            longitude: null,
            is_active: false,
            portal_updated_at: null,
            synced_at: "2026-11-30T00:00:00.000Z"
        }
    ]);

    let legacyCalls = 0;
    const portalBacked = createMaintenanceStoreService({
        source: "portal",
        countPortalStores: () => env.storeRepo.countStores(),
        listPortalStores: (filter) => env.storeRepo.listStores(filter),
        listLegacyMaintenanceStores: async () => {
            legacyCalls++;
            return [{ name: "LEGACY", code: "LEG1", branchName: "CIKOKOL", brand: "ALFAMART" }];
        },
        logger: { warn: () => {} }
    });

    const portalResult = await portalBacked.getStores("CIKOKOL");
    assert.equal(legacyCalls, 0);
    assert.deepEqual(portalResult, [
        { name: "ALFA CIKOKOL", code: "T101", branchName: "CIKOKOL", brand: "ALFAMART" }
    ]);

    // Saat master kosong -> fallback ke legacy
    const emptyEnv = createInMemoryStoreEnv();
    const emptyPortalFallback = createMaintenanceStoreService({
        source: "portal",
        countPortalStores: () => emptyEnv.storeRepo.countStores(),
        listPortalStores: (filter) => emptyEnv.storeRepo.listStores(filter),
        listLegacyMaintenanceStores: async () => {
            legacyCalls++;
            return [{ name: "LEGACY", code: "LEG1", branchName: "CIKOKOL", brand: "ALFAMART" }];
        },
        logger: { warn: () => {} }
    });

    const fallbackResult = await emptyPortalFallback.getStores("CIKOKOL");
    assert.equal(legacyCalls, 1);
    assert.equal(fallbackResult[0].code, "LEG1");
});

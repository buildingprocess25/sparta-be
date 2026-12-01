import assert from "node:assert/strict";
import test from "node:test";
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

function createInMemoryMasterRepo(initial: {
    areas?: MasterAreaRow[];
    branches?: MasterBranchRow[];
    unmappedTexts?: string[];
} = {}) {
    const areas = new Map<string, MasterAreaRow>((initial.areas ?? []).map((a) => [a.code, { ...a }]));
    const branches = new Map<string, MasterBranchRow>((initial.branches ?? []).map((b) => [b.code, { ...b }]));
    const syncStates = new Map<string, MasterSyncStateRow>();
    const remainingUnmapped = new Set<string>(initial.unmappedTexts ?? []);
    const appliedMappings: Array<{ rawText: string; branchCode: string }> = [];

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
                return (
                    b.code.toLowerCase().includes(q)
                    || b.name.toLowerCase().includes(q)
                    || (b.area_code ?? "").toLowerCase().includes(q)
                );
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
            const nextFailures = (prev?.consecutive_failures ?? 0) + 1;
            syncStates.set(entityKey, {
                entity_key: entityKey,
                last_synced_at: prev?.last_synced_at ?? null,
                last_run_at: new Date().toISOString(),
                last_status: "FAILED",
                last_count: prev?.last_count ?? 0,
                consecutive_failures: nextFailures,
                last_error: errorMessage
            });
            return nextFailures;
        },
        async listDistinctUnmappedBranchTexts(): Promise<string[]> {
            return Array.from(remainingUnmapped.values());
        },
        async applyBranchCodeBackfill(mappings: Array<{ rawText: string; branchCode: string }>): Promise<BranchBackfillSummary> {
            for (const m of mappings) {
                appliedMappings.push(m);
                remainingUnmapped.delete(m.rawText);
            }
            return {
                user_cabang: mappings.length,
                user_branch_coverage: 0,
                toko: 0,
                projek_planning: 0,
                dc_project: 0,
                dc_archive_project: 0,
                spk_backdate_branch_policy: 0,
                total: mappings.length
            };
        }
    };

    return { repo, areas, branches, syncStates, appliedMappings };
}

test("resolveBranchFromMaster mengikuti urutan code aktif -> name aktif -> aliases aktif -> fallback nonaktif", () => {
    const masterList: MasterBranchRow[] = [
        {
            code: "JZ01",
            name: "CILEUNGSI 2",
            address: "Jl. Narogong",
            area_code: "JABODETABEK",
            is_active: true,
            aliases: ["CILEUNGSI", "CILEUNGSI 2", "CILEUNGSI_2", "KARAWANG", "BEKASI", "BOGOR", "1JZ1", "CZ01", "XZ01"],
            portal_updated_at: null,
            synced_at: "2026-11-30T00:00:00.000Z"
        },
        {
            code: "KZ01",
            name: "CIKOKOL",
            address: "Jl. MH Thamrin",
            area_code: "BANTEN",
            is_active: true,
            aliases: ["CIKOKOL", "BALARAJA", "SERANG", "PARUNG", "TZ01", "2GZ1", "1MZ1"],
            portal_updated_at: null,
            synced_at: "2026-11-30T00:00:00.000Z"
        },
        {
            code: "HEAD",
            name: "HEAD OFFICE",
            address: null,
            area_code: null,
            is_active: true,
            aliases: ["HEAD OFFICE", "HO"],
            portal_updated_at: null,
            synced_at: "2026-11-30T00:00:00.000Z"
        },
        {
            code: "TZ01",
            name: "BALARAJA",
            address: null,
            area_code: "BANTEN",
            is_active: false,
            aliases: ["BALARAJA"],
            portal_updated_at: null,
            synced_at: "2026-11-30T00:00:00.000Z"
        }
    ];

    const r1 = resolveBranchFromMaster("CILEUNGSI_2", masterList);
    assert.equal(r1.matched && r1.branch.code, "JZ01");

    // BALARAJA harus mengarah ke induk aktif KZ01 (bukan TZ01 yang nonaktif)
    const r2 = resolveBranchFromMaster("BALARAJA", masterList);
    assert.equal(r2.matched && r2.branch.code, "KZ01");

    const r3 = resolveBranchFromMaster("ho", masterList);
    assert.equal(r3.matched && r3.branch.code, "HEAD");

    const r4 = resolveBranchFromMaster("CABANG ASING", masterList);
    assert.deepEqual(r4, { matched: false, normalizedInput: "CABANG ASING" });
});

test("syncFromPortal mendukung incremental updatedSince, fullSync, backfill, dan laporan unmappedBranches", async () => {
    const { repo, appliedMappings } = createInMemoryMasterRepo({
        unmappedTexts: ["CILEUNGSI_2", "BALARAJA", "CABANG_BELUM_ADA"]
    });
    const requestedUrls: string[] = [];

    const mockFetch = (async (url: string | URL | Request) => {
        requestedUrls.push(String(url));
        if (String(url).includes("/v1/master/areas")) {
            return new Response(
                JSON.stringify({
                    data: [{ code: "BANTEN", name: "Banten", isActive: true, updatedAt: "2026-11-30T00:00:00.000Z" }],
                    meta: { syncedAt: "2026-11-30T01:00:00.000Z", count: 1 }
                }),
                { status: 200, headers: { "Content-Type": "application/json" } }
            );
        }
        return new Response(
            JSON.stringify({
                data: [
                    {
                        code: "KZ01",
                        name: "CIKOKOL",
                        address: "Jl. Cikokol",
                        areaCode: "BANTEN",
                        isActive: true,
                        aliases: ["BALARAJA", "CIKOKOL"],
                        updatedAt: "2026-11-30T00:00:00.000Z"
                    },
                    {
                        code: "JZ01",
                        name: "CILEUNGSI 2",
                        address: "Jl. Narogong",
                        areaCode: "JABODETABEK",
                        isActive: true,
                        aliases: ["CILEUNGSI_2", "CILEUNGSI"],
                        updatedAt: "2026-11-30T00:00:00.000Z"
                    }
                ],
                meta: { syncedAt: "2026-11-30T01:00:05.000Z", count: 2 }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
        );
    }) as typeof fetch;

    const service = createMasterBranchService({
        repository: repo,
        fetchFn: mockFetch,
        getPortalConfig: async () => ({
            ssoApiUrl: "http://portal.local",
            internalApiKey: "test_internal_key_123456"
        })
    });

    // Run 1: belum ada cursor
    const res1 = await service.syncFromPortal();
    assert.equal(res1.areasSynced, 1);
    assert.equal(res1.branchesSynced, 2);
    assert.equal(res1.backfilledCount, 2);
    assert.deepEqual(res1.unmappedBranches, ["CABANG BELUM ADA"]);
    assert.equal(appliedMappings.length, 2);
    assert.equal(requestedUrls[0], "http://portal.local/v1/master/areas");
    assert.equal(requestedUrls[1], "http://portal.local/v1/master/branches");

    // Run 2: incremental harus membawa updatedSince
    await service.syncFromPortal();
    assert.equal(
        requestedUrls[2],
        "http://portal.local/v1/master/areas?updatedSince=2026-11-30T01%3A00%3A00.000Z"
    );
    assert.equal(
        requestedUrls[3],
        "http://portal.local/v1/master/branches?updatedSince=2026-11-30T01%3A00%3A05.000Z"
    );

    // Run 3: fullSync = true tidak membawa updatedSince
    await service.syncFromPortal({ fullSync: true });
    assert.equal(requestedUrls[4], "http://portal.local/v1/master/areas");
    assert.equal(requestedUrls[5], "http://portal.local/v1/master/branches");
});

test("syncFromPortal mencatat kegagalan beruntun, log alert pada kegagalan ke-2, lalu reset ke 0 saat sukses", async () => {
    const { repo, syncStates } = createInMemoryMasterRepo();
    const errorLogs: string[] = [];
    let shouldFail = true;

    const mockFetch = (async (url: string | URL | Request) => {
        if (shouldFail) {
            return new Response("Internal Server Error", { status: 500 });
        }
        if (String(url).includes("/areas")) {
            return new Response(
                JSON.stringify({ data: [], meta: { syncedAt: "2026-11-30T02:00:00.000Z", count: 0 } }),
                { status: 200 }
            );
        }
        return new Response(
            JSON.stringify({ data: [], meta: { syncedAt: "2026-11-30T02:00:00.000Z", count: 0 } }),
            { status: 200 }
        );
    }) as typeof fetch;

    const service = createMasterBranchService({
        repository: repo,
        fetchFn: mockFetch,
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
    assert.equal(syncStates.get("areas")?.consecutive_failures, 1);
    assert.equal(errorLogs.length, 0);

    await assert.rejects(() => service.syncFromPortal(), (err: unknown) => err instanceof AppError && err.statusCode === 502);
    assert.equal(syncStates.get("areas")?.consecutive_failures, 2);
    assert.equal(errorLogs.length, 1);
    assert.ok(errorLogs[0].includes("MASTER SYNC ALERT"));

    // Sukses -> consecutive_failures reset ke 0
    shouldFail = false;
    await service.syncFromPortal();
    assert.equal(syncStates.get("areas")?.consecutive_failures, 0);
    assert.equal(syncStates.get("areas")?.last_status, "SUCCESS");
});

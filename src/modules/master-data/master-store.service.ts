import { AppError } from "../../common/app-error";
import type { MasterBranchRepository } from "./master-branch.types";
import type {
    MasterStoreListFilter,
    MasterStoreListItem,
    MasterStoreRepository,
    StoreCodeValidationResult,
    UpsertStoreInput
} from "./master-store.types";

export type MasterStoreServiceDeps = {
    storeRepo: MasterStoreRepository;
    syncStateRepo: Pick<MasterBranchRepository, "getSyncState" | "recordSyncSuccess" | "recordSyncFailure">;
    fetchFn?: typeof fetch;
    getPortalConfig: () => Promise<{ ssoApiUrl: string; internalApiKey: string }>;
    logger?: Pick<Console, "warn" | "error" | "log">;
};

type PortalStoreResponse = {
    data?: UpsertStoreInput[];
    meta?: { syncedAt?: string; count?: number };
};

export function createMasterStoreService(deps: MasterStoreServiceDeps) {
    const storeRepo = deps.storeRepo;
    const syncStateRepo = deps.syncStateRepo;
    const fetchFn = deps.fetchFn ?? fetch;
    const logger = deps.logger ?? console;

    return {
        async syncFromPortal(options: { fullSync?: boolean } = {}) {
            const fullSync = Boolean(options.fullSync);
            const state = fullSync ? null : await syncStateRepo.getSyncState("stores");

            const { ssoApiUrl, internalApiKey } = await deps.getPortalConfig();
            const url = new URL(`${ssoApiUrl.replace(/\/$/, "")}/v1/master/stores`);
            url.searchParams.set("moduleId", "building");
            if (state?.last_synced_at) {
                url.searchParams.set("updatedSince", state.last_synced_at);
            }

            let response: Response;
            try {
                response = await fetchFn(url.toString(), {
                    method: "GET",
                    headers: {
                        "x-sparta-internal-key": internalApiKey
                    }
                });
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                const failures = await syncStateRepo.recordSyncFailure("stores", message);
                if (failures >= 2) {
                    logger.error(
                        `[MASTER SYNC ALERT] Sinkronisasi master gagal ${failures} kali berturut-turut (stores): ${message}`
                    );
                }
                throw new AppError("Gagal menghubungi Portal SPARTA saat sync stores", 502);
            }

            if (!response.ok) {
                const text = await response.text().catch(() => "");
                const message = `HTTP ${response.status}${text ? `: ${text}` : ""}`;
                const failures = await syncStateRepo.recordSyncFailure("stores", message);
                if (failures >= 2) {
                    logger.error(
                        `[MASTER SYNC ALERT] Sinkronisasi master gagal ${failures} kali berturut-turut (stores): ${message}`
                    );
                }
                throw new AppError(`Gagal sinkronisasi master stores dari Portal (${response.status})`, 502);
            }

            const payload = (await response.json()) as PortalStoreResponse;
            const rows = Array.isArray(payload.data) ? payload.data : [];
            const syncedAt = payload.meta?.syncedAt ?? new Date().toISOString();
            const storesSynced = await storeRepo.upsertStores(rows);
            await syncStateRepo.recordSyncSuccess("stores", { syncedAt, count: storesSynced });

            return {
                storesSynced,
                syncedAt
            };
        },

        async listStores(filter?: MasterStoreListFilter) {
            return storeRepo.listStores(filter);
        },

        async getStoreByCode(code: string) {
            return storeRepo.findByCode(code);
        },

        async getSyncStatus() {
            return syncStateRepo.getSyncState("stores");
        },

        async validateStoreCode(code: string): Promise<StoreCodeValidationResult> {
            const totalCount = await storeRepo.countStores();
            if (totalCount === 0) {
                return {
                    valid: true,
                    existsInMaster: false,
                    isActive: false,
                    masterSynced: false,
                    store: null
                };
            }

            const store = await storeRepo.findByCode(code);
            return {
                valid: Boolean(store && store.is_active),
                existsInMaster: Boolean(store),
                isActive: Boolean(store?.is_active),
                masterSynced: true,
                store
            };
        },

        async enrichTokoWithMaster<T extends { kode_toko?: string | null; nama_toko: string; alamat: string }>(
            row: T
        ): Promise<
            T & {
                master_store_verified: boolean;
                master_store_name?: string;
                master_store_address?: string | null;
                master_store_branch_code?: string;
                master_store_is_active?: boolean;
            }
        > {
            const code = row.kode_toko?.trim();
            if (!code) {
                return { ...row, master_store_verified: false };
            }

            const store = await storeRepo.findByCode(code);
            if (!store) {
                return { ...row, master_store_verified: false };
            }

            return {
                ...row,
                nama_toko: store.name || row.nama_toko,
                alamat: store.address || row.alamat,
                master_store_name: store.name,
                master_store_address: store.address,
                master_store_branch_code: store.branch_code,
                master_store_is_active: store.is_active,
                master_store_verified: true
            };
        },

        async enrichTokoListWithMaster<T extends { kode_toko?: string | null; nama_toko: string; alamat: string }>(
            rows: T[]
        ) {
            const codes = rows
                .map((row) => row.kode_toko?.trim().toUpperCase() ?? "")
                .filter(Boolean);

            const stores = codes.length > 0 ? await storeRepo.findByCodes(codes) : [];
            const byCode = new Map<string, MasterStoreListItem>(
                stores.map((s) => [s.code.trim().toUpperCase(), s])
            );

            return rows.map((row) => {
                const code = row.kode_toko?.trim().toUpperCase() ?? "";
                const store = code ? byCode.get(code) : undefined;
                if (!store) {
                    return { ...row, master_store_verified: false };
                }
                return {
                    ...row,
                    nama_toko: store.name || row.nama_toko,
                    alamat: store.address || row.alamat,
                    master_store_name: store.name,
                    master_store_address: store.address,
                    master_store_branch_code: store.branch_code,
                    master_store_is_active: store.is_active,
                    master_store_verified: true
                };
            });
        }
    };
}

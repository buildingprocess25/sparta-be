import type { MasterStoreListFilter, MasterStoreListItem } from "../master-data/master-store.types";

export type MaintenanceStoreOutput = {
    name: string;
    code: string;
    branchName: string;
    brand: string;
};

export type MaintenanceStoreServiceDeps = {
    source: "portal" | "maintenance";
    countPortalStores: () => Promise<number>;
    listPortalStores: (filter: MasterStoreListFilter) => Promise<MasterStoreListItem[]>;
    listLegacyMaintenanceStores: (branchName?: string) => Promise<MaintenanceStoreOutput[]>;
    logger?: Pick<Console, "warn">;
};

export function createMaintenanceStoreService(deps: MaintenanceStoreServiceDeps) {
    const logger = deps.logger ?? console;
    let warnedEmptyPortalFallback = false;

    return {
        async getStores(branchName?: string): Promise<MaintenanceStoreOutput[]> {
            if (deps.source === "portal") {
                const total = await deps.countPortalStores();
                if (total > 0) {
                    const stores = await deps.listPortalStores({
                        activeOnly: true,
                        excludeLawson: true,
                        branchName: branchName?.trim() || undefined
                    });
                    return stores.map((store) => ({
                        name: store.name,
                        code: store.code,
                        branchName: store.branch_name || store.branch_code,
                        brand: store.brand || "ALFAMART"
                    }));
                }

                if (!warnedEmptyPortalFallback) {
                    warnedEmptyPortalFallback = true;
                    logger.warn(
                        "[Master Store] sparta_master_store masih kosong; fallback sementara ke database Maintenance."
                    );
                }
            }

            return deps.listLegacyMaintenanceStores(branchName);
        }
    };
}

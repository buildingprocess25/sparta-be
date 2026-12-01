import { Pool } from "pg";
import { env } from "../../config/env";
import { masterStoreRepository } from "../master-data/master-store.repository";
import {
    createMaintenanceStoreService,
    type MaintenanceStoreOutput
} from "./maintenance-store.service-factory";

let maintenancePool: Pool | null = null;

function getMaintenancePool(): Pool {
    if (!maintenancePool) {
        const maintenanceDbUrl =
            process.env.maintenance
            || env.MAINTENANCE_DATABASE_URL
            || env.DATABASE_URL.replace("/building", "/maintenance");

        maintenancePool = new Pool({
            connectionString: maintenanceDbUrl,
            ssl: env.DATABASE_URL.includes("sslmode=disable") ? false : { rejectUnauthorized: false },
            max: 5,
            idleTimeoutMillis: 30000
        });

        maintenancePool.on("error", (error) => {
            console.error("Maintenance DB pool error:", error);
        });
    }
    return maintenancePool;
}

async function listLegacyMaintenanceStores(branchName?: string): Promise<MaintenanceStoreOutput[]> {
    let query = `
        SELECT name, code, "branchName", brand
        FROM "Store"
        WHERE "isActive" = true
          AND brand ILIKE '%ALFAMART%'
          AND brand NOT ILIKE '%LAWSON%'
    `;
    const params: string[] = [];

    if (branchName) {
        query += ` AND "branchName" ILIKE $1`;
        params.push(`%${branchName}%`);
    }

    query += ` ORDER BY name ASC`;

    const result = await getMaintenancePool().query<MaintenanceStoreOutput>(query, params);
    return result.rows;
}

export const maintenanceStoreService = createMaintenanceStoreService({
    source: env.STORE_MASTER_SOURCE,
    countPortalStores: () => masterStoreRepository.countStores(),
    listPortalStores: (filter) => masterStoreRepository.listStores(filter),
    listLegacyMaintenanceStores
});

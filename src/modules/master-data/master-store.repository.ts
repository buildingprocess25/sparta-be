import { pool } from "../../db/pool";
import type {
    MasterStoreListFilter,
    MasterStoreListItem,
    MasterStoreRepository,
    UpsertStoreInput
} from "./master-store.types";

const normalizeBranchKey = (value?: string | null): string =>
    String(value ?? "")
        .trim()
        .replace(/_+/g, " ")
        .replace(/\s+/g, " ")
        .toUpperCase();

const STORE_SELECT_COLUMNS = `
    s.code,
    s.name,
    s.branch_code,
    s.sub_area,
    s.brand,
    s.ownership_type,
    s.address,
    s.latitude,
    s.longitude,
    s.is_active,
    s.portal_updated_at::text,
    s.synced_at::text,
    b.name AS branch_name
`;

export const masterStoreRepository: MasterStoreRepository & { ensureSchema(): Promise<void> } = {
    async ensureSchema(): Promise<void> {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS sparta_master_store (
                code TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                branch_code TEXT NOT NULL,
                sub_area TEXT DEFAULT NULL,
                brand TEXT DEFAULT NULL,
                ownership_type TEXT DEFAULT NULL,
                address TEXT DEFAULT NULL,
                latitude DOUBLE PRECISION DEFAULT NULL,
                longitude DOUBLE PRECISION DEFAULT NULL,
                is_active BOOLEAN NOT NULL DEFAULT true,
                portal_updated_at TIMESTAMPTZ DEFAULT NULL,
                synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
            );

            CREATE INDEX IF NOT EXISTS idx_sparta_master_store_branch_code
                ON sparta_master_store (branch_code);

            CREATE INDEX IF NOT EXISTS idx_sparta_master_store_active
                ON sparta_master_store (is_active);

            CREATE INDEX IF NOT EXISTS idx_sparta_master_store_brand
                ON sparta_master_store (brand);

            CREATE INDEX IF NOT EXISTS idx_sparta_master_store_name
                ON sparta_master_store (name);
        `);
    },

    async upsertStores(stores: UpsertStoreInput[]): Promise<number> {
        if (stores.length === 0) return 0;

        for (const store of stores) {
            await pool.query(
                `
                INSERT INTO sparta_master_store (
                    code, name, branch_code, sub_area, brand, ownership_type,
                    address, latitude, longitude, is_active, portal_updated_at, synced_at
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, now())
                ON CONFLICT (code) DO UPDATE
                SET name = EXCLUDED.name,
                    branch_code = EXCLUDED.branch_code,
                    sub_area = EXCLUDED.sub_area,
                    brand = EXCLUDED.brand,
                    ownership_type = EXCLUDED.ownership_type,
                    address = COALESCE(EXCLUDED.address, sparta_master_store.address),
                    latitude = EXCLUDED.latitude,
                    longitude = EXCLUDED.longitude,
                    is_active = EXCLUDED.is_active,
                    portal_updated_at = EXCLUDED.portal_updated_at,
                    synced_at = now()
                `,
                [
                    store.code.trim().toUpperCase(),
                    store.name,
                    store.branchCode,
                    store.subArea ?? null,
                    store.brand ?? null,
                    store.ownershipType ?? null,
                    store.address ?? null,
                    store.latitude ?? null,
                    store.longitude ?? null,
                    store.isActive,
                    store.updatedAt ?? null
                ]
            );
        }

        return stores.length;
    },

    async countStores(): Promise<number> {
        const result = await pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM sparta_master_store`);
        return Number(result.rows[0]?.total ?? 0);
    },

    async findByCode(code: string): Promise<MasterStoreListItem | null> {
        const trimmed = code.trim();
        if (!trimmed) return null;

        const result = await pool.query<MasterStoreListItem>(
            `
            SELECT ${STORE_SELECT_COLUMNS}
            FROM sparta_master_store s
            LEFT JOIN sparta_master_branch b ON b.code = s.branch_code
            WHERE UPPER(TRIM(s.code)) = UPPER(TRIM($1))
            LIMIT 1
            `,
            [trimmed]
        );
        return result.rows[0] ?? null;
    },

    async findByCodes(codes: string[]): Promise<MasterStoreListItem[]> {
        const normalized = Array.from(new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean)));
        if (normalized.length === 0) return [];

        const result = await pool.query<MasterStoreListItem>(
            `
            SELECT ${STORE_SELECT_COLUMNS}
            FROM sparta_master_store s
            LEFT JOIN sparta_master_branch b ON b.code = s.branch_code
            WHERE UPPER(TRIM(s.code)) = ANY($1::text[])
            `,
            [normalized]
        );
        return result.rows;
    },

    async listStores(filter: MasterStoreListFilter = {}): Promise<MasterStoreListItem[]> {
        const conditions: string[] = [];
        const values: Array<string | number> = [];

        if (filter.activeOnly) {
            conditions.push("s.is_active = true");
        }

        if (filter.excludeLawson) {
            conditions.push("COALESCE(s.brand, '') NOT ILIKE '%LAWSON%'");
        }

        if (filter.branchCode?.trim()) {
            values.push(filter.branchCode.trim());
            conditions.push(`UPPER(TRIM(s.branch_code)) = UPPER(TRIM($${values.length}))`);
        }

        if (filter.branchName?.trim()) {
            const normalized = normalizeBranchKey(filter.branchName);
            values.push(normalized);
            const normIdx = values.length;
            values.push(`%${filter.branchName.trim()}%`);
            const likeIdx = values.length;
            conditions.push(`(
                UPPER(TRIM(s.branch_code)) = $${normIdx}
                OR UPPER(REGEXP_REPLACE(REPLACE(TRIM(COALESCE(b.name, '')), '_', ' '), '\\s+', ' ', 'g')) = $${normIdx}
                OR $${normIdx} = ANY(COALESCE(b.aliases, ARRAY[]::text[]))
                OR COALESCE(b.name, '') ILIKE $${likeIdx}
                OR COALESCE(s.sub_area, '') ILIKE $${likeIdx}
            )`);
        }

        if (filter.search?.trim()) {
            values.push(`%${filter.search.trim()}%`);
            const idx = values.length;
            conditions.push(`(s.code ILIKE $${idx} OR s.name ILIKE $${idx})`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
        let limitClause = "";
        if (typeof filter.limit === "number" && filter.limit > 0) {
            values.push(filter.limit);
            limitClause = `LIMIT $${values.length}`;
        }

        const result = await pool.query<MasterStoreListItem>(
            `
            SELECT ${STORE_SELECT_COLUMNS}
            FROM sparta_master_store s
            LEFT JOIN sparta_master_branch b ON b.code = s.branch_code
            ${whereClause}
            ORDER BY s.name ASC, s.code ASC
            ${limitClause}
            `,
            values
        );

        return result.rows;
    }
};

import { pool } from "../../db/pool";
import type {
    BranchBackfillSummary,
    MasterAreaRow,
    MasterBranchRepository,
    MasterBranchRow,
    MasterSyncStateRow,
    UpsertAreaInput,
    UpsertBranchInput
} from "./master-branch.types";

const normalizeBranchKey = (value?: string | null): string =>
    String(value ?? "")
        .trim()
        .replace(/_+/g, " ")
        .replace(/\s+/g, " ")
        .toUpperCase();

export const masterBranchRepository: MasterBranchRepository & { ensureSchema(): Promise<void> } = {
    async ensureSchema(): Promise<void> {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS sparta_master_area (
                code TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT true,
                portal_updated_at TIMESTAMPTZ DEFAULT NULL,
                synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
            );

            CREATE TABLE IF NOT EXISTS sparta_master_branch (
                code TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                address TEXT DEFAULT NULL,
                area_code TEXT DEFAULT NULL,
                is_active BOOLEAN NOT NULL DEFAULT true,
                aliases TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
                portal_updated_at TIMESTAMPTZ DEFAULT NULL,
                synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
            );

            CREATE INDEX IF NOT EXISTS idx_sparta_master_branch_active
                ON sparta_master_branch (is_active);

            CREATE INDEX IF NOT EXISTS idx_sparta_master_branch_area_code
                ON sparta_master_branch (area_code);

            CREATE TABLE IF NOT EXISTS sparta_master_sync_state (
                entity_key TEXT PRIMARY KEY,
                last_synced_at TIMESTAMPTZ DEFAULT NULL,
                last_run_at TIMESTAMPTZ DEFAULT NULL,
                last_status TEXT DEFAULT NULL,
                last_count INTEGER NOT NULL DEFAULT 0,
                consecutive_failures INTEGER NOT NULL DEFAULT 0,
                last_error TEXT DEFAULT NULL
            );

            ALTER TABLE user_cabang ADD COLUMN IF NOT EXISTS branch_code TEXT DEFAULT NULL;
            ALTER TABLE user_branch_coverage ADD COLUMN IF NOT EXISTS covered_branch_code TEXT DEFAULT NULL;
            ALTER TABLE toko ADD COLUMN IF NOT EXISTS branch_code TEXT DEFAULT NULL;
            ALTER TABLE projek_planning ADD COLUMN IF NOT EXISTS branch_code TEXT DEFAULT NULL;
            ALTER TABLE dc_project ADD COLUMN IF NOT EXISTS branch_code TEXT DEFAULT NULL;
            ALTER TABLE dc_archive_project ADD COLUMN IF NOT EXISTS branch_code TEXT DEFAULT NULL;
            ALTER TABLE spk_backdate_branch_policy ADD COLUMN IF NOT EXISTS branch_code TEXT DEFAULT NULL;

            CREATE INDEX IF NOT EXISTS idx_user_cabang_branch_code
                ON user_cabang (branch_code)
                WHERE branch_code IS NOT NULL;

            CREATE INDEX IF NOT EXISTS idx_user_branch_coverage_branch_code
                ON user_branch_coverage (covered_branch_code)
                WHERE covered_branch_code IS NOT NULL;

            CREATE INDEX IF NOT EXISTS idx_toko_branch_code
                ON toko (branch_code)
                WHERE branch_code IS NOT NULL;

            CREATE INDEX IF NOT EXISTS idx_projek_planning_branch_code
                ON projek_planning (branch_code)
                WHERE branch_code IS NOT NULL;

            CREATE INDEX IF NOT EXISTS idx_dc_project_branch_code
                ON dc_project (branch_code)
                WHERE branch_code IS NOT NULL;

            CREATE INDEX IF NOT EXISTS idx_dc_archive_project_branch_code
                ON dc_archive_project (branch_code)
                WHERE branch_code IS NOT NULL;

            CREATE INDEX IF NOT EXISTS idx_spk_backdate_policy_branch_code
                ON spk_backdate_branch_policy (branch_code)
                WHERE branch_code IS NOT NULL;
        `);
    },

    async upsertAreas(areas: UpsertAreaInput[]): Promise<number> {
        if (areas.length === 0) return 0;

        for (const area of areas) {
            await pool.query(
                `
                INSERT INTO sparta_master_area (code, name, is_active, portal_updated_at, synced_at)
                VALUES ($1, $2, $3, $4::timestamptz, now())
                ON CONFLICT (code) DO UPDATE
                SET name = EXCLUDED.name,
                    is_active = EXCLUDED.is_active,
                    portal_updated_at = EXCLUDED.portal_updated_at,
                    synced_at = now()
                `,
                [area.code, area.name, area.isActive, area.updatedAt ?? null]
            );
        }

        return areas.length;
    },

    async listAreas(filter: { activeOnly?: boolean } = {}): Promise<MasterAreaRow[]> {
        const whereClause = filter.activeOnly ? "WHERE is_active = true" : "";
        const result = await pool.query<MasterAreaRow>(
            `
            SELECT code, name, is_active, portal_updated_at::text, synced_at::text
            FROM sparta_master_area
            ${whereClause}
            ORDER BY name ASC, code ASC
            `
        );
        return result.rows;
    },

    async upsertBranches(branches: UpsertBranchInput[]): Promise<number> {
        if (branches.length === 0) return 0;

        for (const branch of branches) {
            const normalizedAliases = Array.from(
                new Set((branch.aliases ?? []).map(normalizeBranchKey).filter(Boolean))
            );
            await pool.query(
                `
                INSERT INTO sparta_master_branch (
                    code, name, address, area_code, is_active, aliases, portal_updated_at, synced_at
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, now())
                ON CONFLICT (code) DO UPDATE
                SET name = EXCLUDED.name,
                    address = EXCLUDED.address,
                    area_code = EXCLUDED.area_code,
                    is_active = EXCLUDED.is_active,
                    aliases = EXCLUDED.aliases,
                    portal_updated_at = EXCLUDED.portal_updated_at,
                    synced_at = now()
                `,
                [
                    branch.code,
                    branch.name,
                    branch.address ?? null,
                    branch.areaCode ?? null,
                    branch.isActive,
                    normalizedAliases,
                    branch.updatedAt ?? null
                ]
            );
        }

        return branches.length;
    },

    async listBranches(filter: { activeOnly?: boolean; search?: string } = {}): Promise<MasterBranchRow[]> {
        const filters: string[] = [];
        const values: string[] = [];

        if (filter.activeOnly) {
            filters.push("is_active = true");
        }

        if (filter.search?.trim()) {
            values.push(`%${filter.search.trim()}%`);
            const idx = values.length;
            filters.push(`(code ILIKE $${idx} OR name ILIKE $${idx} OR COALESCE(area_code, '') ILIKE $${idx})`);
        }

        const whereClause = filters.length > 0 ? `WHERE ${filters.join(" AND ")}` : "";
        const result = await pool.query<MasterBranchRow>(
            `
            SELECT code, name, address, area_code, is_active, aliases, portal_updated_at::text, synced_at::text
            FROM sparta_master_branch
            ${whereClause}
            ORDER BY name ASC, code ASC
            `,
            values
        );
        return result.rows;
    },

    async findBranchByCodeOrName(input: string): Promise<MasterBranchRow | null> {
        const normalized = normalizeBranchKey(input);
        if (!normalized) return null;

        const result = await pool.query<MasterBranchRow>(
            `
            SELECT code, name, address, area_code, is_active, aliases, portal_updated_at::text, synced_at::text
            FROM sparta_master_branch
            WHERE UPPER(TRIM(code)) = $1
               OR UPPER(REGEXP_REPLACE(REPLACE(TRIM(name), '_', ' '), '\s+', ' ', 'g')) = $1
               OR $1 = ANY(aliases)
            ORDER BY
                CASE WHEN is_active THEN 0 ELSE 1 END,
                CASE WHEN UPPER(TRIM(code)) = $1 THEN 0
                     WHEN UPPER(REGEXP_REPLACE(REPLACE(TRIM(name), '_', ' '), '\s+', ' ', 'g')) = $1 THEN 1
                     ELSE 2 END
            LIMIT 1
            `,
            [normalized]
        );

        return result.rows[0] ?? null;
    },

    async getSyncState(entityKey: string): Promise<MasterSyncStateRow | null> {
        const result = await pool.query<MasterSyncStateRow>(
            `
            SELECT entity_key, last_synced_at::text, last_run_at::text, last_status,
                   last_count, consecutive_failures, last_error
            FROM sparta_master_sync_state
            WHERE entity_key = $1
            `,
            [entityKey]
        );
        return result.rows[0] ?? null;
    },

    async recordSyncSuccess(entityKey: string, input: { syncedAt: string; count: number }): Promise<void> {
        await pool.query(
            `
            INSERT INTO sparta_master_sync_state (
                entity_key, last_synced_at, last_run_at, last_status, last_count, consecutive_failures, last_error
            )
            VALUES ($1, $2::timestamptz, now(), 'SUCCESS', $3, 0, NULL)
            ON CONFLICT (entity_key) DO UPDATE
            SET last_synced_at = EXCLUDED.last_synced_at,
                last_run_at = now(),
                last_status = 'SUCCESS',
                last_count = EXCLUDED.last_count,
                consecutive_failures = 0,
                last_error = NULL
            `,
            [entityKey, input.syncedAt, input.count]
        );
    },

    async recordSyncFailure(entityKey: string, errorMessage: string): Promise<number> {
        const result = await pool.query<{ consecutive_failures: number }>(
            `
            INSERT INTO sparta_master_sync_state (
                entity_key, last_run_at, last_status, consecutive_failures, last_error
            )
            VALUES ($1, now(), 'FAILED', 1, $2)
            ON CONFLICT (entity_key) DO UPDATE
            SET last_run_at = now(),
                last_status = 'FAILED',
                consecutive_failures = sparta_master_sync_state.consecutive_failures + 1,
                last_error = EXCLUDED.last_error
            RETURNING consecutive_failures
            `,
            [entityKey, errorMessage]
        );
        return result.rows[0]?.consecutive_failures ?? 1;
    },

    async listDistinctUnmappedBranchTexts(): Promise<string[]> {
        const result = await pool.query<{ raw_text: string }>(
            `
            SELECT DISTINCT raw_text
            FROM (
                SELECT cabang AS raw_text FROM user_cabang WHERE branch_code IS NULL AND TRIM(COALESCE(cabang, '')) <> ''
                UNION
                SELECT covered_cabang AS raw_text FROM user_branch_coverage WHERE covered_branch_code IS NULL AND TRIM(COALESCE(covered_cabang, '')) <> ''
                UNION
                SELECT cabang AS raw_text FROM toko WHERE branch_code IS NULL AND TRIM(COALESCE(cabang, '')) <> ''
                UNION
                SELECT cabang AS raw_text FROM projek_planning WHERE branch_code IS NULL AND TRIM(COALESCE(cabang, '')) <> ''
                UNION
                SELECT branch_name AS raw_text FROM dc_project WHERE branch_code IS NULL AND TRIM(COALESCE(branch_name, '')) <> ''
                UNION
                SELECT branch_name AS raw_text FROM dc_archive_project WHERE branch_code IS NULL AND TRIM(COALESCE(branch_name, '')) <> ''
                UNION
                SELECT branch_name AS raw_text FROM spk_backdate_branch_policy WHERE branch_code IS NULL AND TRIM(COALESCE(branch_name, '')) <> ''
            ) t
            ORDER BY raw_text ASC
            `
        );
        return result.rows.map((r) => r.raw_text);
    },

    async applyBranchCodeBackfill(
        mappings: Array<{ rawText: string; branchCode: string }>
    ): Promise<BranchBackfillSummary> {
        const summary: BranchBackfillSummary = {
            user_cabang: 0,
            user_branch_coverage: 0,
            toko: 0,
            projek_planning: 0,
            dc_project: 0,
            dc_archive_project: 0,
            spk_backdate_branch_policy: 0,
            total: 0
        };

        if (mappings.length === 0) return summary;

        const normalizedByKey = new Map<string, string>();
        for (const item of mappings) {
            const key = normalizeBranchKey(item.rawText);
            if (key && item.branchCode) {
                normalizedByKey.set(key, item.branchCode);
            }
        }

        const keys = Array.from(normalizedByKey.keys());
        const codes = keys.map((k) => normalizedByKey.get(k)!);
        if (keys.length === 0) return summary;

        const tableUpdates: Array<{
            key: keyof Omit<BranchBackfillSummary, "total">;
            table: string;
            textCol: string;
            codeCol: string;
        }> = [
            { key: "user_cabang", table: "user_cabang", textCol: "cabang", codeCol: "branch_code" },
            { key: "user_branch_coverage", table: "user_branch_coverage", textCol: "covered_cabang", codeCol: "covered_branch_code" },
            { key: "toko", table: "toko", textCol: "cabang", codeCol: "branch_code" },
            { key: "projek_planning", table: "projek_planning", textCol: "cabang", codeCol: "branch_code" },
            { key: "dc_project", table: "dc_project", textCol: "branch_name", codeCol: "branch_code" },
            { key: "dc_archive_project", table: "dc_archive_project", textCol: "branch_name", codeCol: "branch_code" },
            { key: "spk_backdate_branch_policy", table: "spk_backdate_branch_policy", textCol: "branch_name", codeCol: "branch_code" }
        ];

        for (const target of tableUpdates) {
            const res = await pool.query(
                `
                UPDATE ${target.table} AS t
                SET ${target.codeCol} = m.branch_code
                FROM UNNEST($1::text[], $2::text[]) AS m(norm_key, branch_code)
                WHERE t.${target.codeCol} IS NULL
                  AND UPPER(REGEXP_REPLACE(REPLACE(TRIM(COALESCE(t.${target.textCol}, '')), '_', ' '), '\\s+', ' ', 'g')) = m.norm_key
                `,
                [keys, codes]
            );
            const count = res.rowCount ?? 0;
            summary[target.key] = count;
            summary.total += count;
        }

        return summary;
    }
};

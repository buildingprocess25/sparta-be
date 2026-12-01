import { pool } from "../../db/pool";
import { getBranchScopeCandidates } from "../../common/branch-scope";
import {
    DC_USER_ROLE_OPTIONS,
    type CreateUserCabangInput,
    type ListUserCabangQueryInput,
    type UpdateUserCabangInput,
    type UserCabangRow
} from "./user-cabang.schema";

export { DC_USER_ROLE_OPTIONS, type UserCabangRow };

const USER_CABANG_COLUMNS = `id, cabang, nama_lengkap, jabatan, email_sat, nama_pt, sparta_user_id, employee_id, branch_code, is_active, last_provisioned_at`;

export const userCabangRepository = {
    async ensureLoginTrackingSchema(): Promise<void> {
        await pool.query(`
            ALTER TABLE user_cabang
                ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ DEFAULT NULL,
                ADD COLUMN IF NOT EXISTS sparta_user_id TEXT DEFAULT NULL,
                ADD COLUMN IF NOT EXISTS employee_id TEXT DEFAULT NULL,
                ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
                ADD COLUMN IF NOT EXISTS last_provisioned_at TIMESTAMPTZ DEFAULT NULL;

            CREATE INDEX IF NOT EXISTS idx_user_cabang_last_login_at
                ON user_cabang (last_login_at DESC);

            CREATE INDEX IF NOT EXISTS idx_user_cabang_sparta_user_id
                ON user_cabang (sparta_user_id)
                WHERE sparta_user_id IS NOT NULL;

            CREATE INDEX IF NOT EXISTS idx_user_cabang_employee_id
                ON user_cabang (employee_id)
                WHERE employee_id IS NOT NULL;
        `);
    },

    async updateLastLoginById(id: number): Promise<void> {
        await pool.query(
            `
            UPDATE user_cabang
            SET last_login_at = now()
            WHERE id = $1
            `,
            [id]
        );
    },

    async create(input: CreateUserCabangInput): Promise<UserCabangRow> {
        const result = await pool.query<UserCabangRow>(
            `
      INSERT INTO user_cabang (cabang, nama_lengkap, jabatan, email_sat, nama_pt, employee_id)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING ${USER_CABANG_COLUMNS}
      `,
            [
                input.cabang,
                input.nama_lengkap ?? null,
                input.jabatan ?? null,
                input.email_sat,
                input.nama_pt ?? null,
                input.employee_id ?? null
            ]
        );

        return result.rows[0];
    },

    async findById(id: number): Promise<UserCabangRow | null> {
        const result = await pool.query<UserCabangRow>(
            `
            SELECT ${USER_CABANG_COLUMNS}, ARRAY[]::text[] AS coverage
      FROM user_cabang
      WHERE id = $1
      `,
            [id]
        );

        return result.rows[0] ?? null;
    },

    async findAll(query: ListUserCabangQueryInput): Promise<UserCabangRow[]> {
        const filters: string[] = [];
        const values: Array<string | string[]> = [];

        if (query.search) {
            values.push(`%${query.search}%`);
            const index = values.length;
            filters.push(`(
                uc.cabang ILIKE $${index}
                OR uc.nama_lengkap ILIKE $${index}
                OR uc.jabatan ILIKE $${index}
                OR uc.email_sat ILIKE $${index}
                OR uc.nama_pt ILIKE $${index}
                OR COALESCE(uc.employee_id, '') ILIKE $${index}
            )`);
        }

        if (query.cabang) {
            if (query.include_branch_scope) {
                values.push(getBranchScopeCandidates(query.cabang));
                filters.push(`UPPER(TRIM(uc.cabang)) = ANY($${values.length}::text[])`);
            } else {
                values.push(query.cabang);
                filters.push(`LOWER(uc.cabang) = LOWER($${values.length})`);
            }
        }

        if (query.email_sat) {
            values.push(query.email_sat.trim());
            filters.push(`LOWER(TRIM(uc.email_sat)) = LOWER($${values.length})`);
        }

        if (query.jabatan) {
            values.push(query.jabatan);
            filters.push(`LOWER(uc.jabatan) = LOWER($${values.length})`);
        }

        if (query.nama_pt) {
            values.push(query.nama_pt);
            filters.push(`LOWER(uc.nama_pt) = LOWER($${values.length})`);
        }

        if (query.workspace === "dc") {
            values.push([...DC_USER_ROLE_OPTIONS]);
            filters.push(`UPPER(TRIM(uc.jabatan)) = ANY($${values.length}::text[])`);
        }

        const whereClause = filters.length > 0 ? `WHERE ${filters.join(" AND ")}` : "";
        const result = await pool.query<UserCabangRow>(
            `
            SELECT
                uc.id,
                uc.cabang,
                uc.nama_lengkap,
                uc.jabatan,
                uc.email_sat,
                uc.nama_pt,
                uc.sparta_user_id,
                uc.employee_id,
                uc.branch_code,
                uc.is_active,
                uc.last_provisioned_at,
                COALESCE(
                    ARRAY_REMOVE(ARRAY_AGG(ubc.covered_cabang ORDER BY ubc.covered_cabang), NULL),
                    ARRAY[]::text[]
                ) AS coverage
      FROM user_cabang uc
      LEFT JOIN user_branch_coverage ubc ON ubc.user_cabang_id = uc.id
      ${whereClause}
      GROUP BY uc.id, uc.cabang, uc.nama_lengkap, uc.jabatan, uc.email_sat, uc.nama_pt, uc.sparta_user_id, uc.employee_id, uc.branch_code, uc.is_active, uc.last_provisioned_at
      ORDER BY cabang ASC, nama_lengkap ASC, email_sat ASC
      `,
            values
        );

        return result.rows;
    },

    async updateById(id: number, input: UpdateUserCabangInput): Promise<UserCabangRow | null> {
        const setParts: string[] = [];
        const values: Array<string | number | null> = [];

        if (typeof input.cabang !== "undefined") {
            values.push(input.cabang);
            setParts.push(`cabang = $${values.length}`);
        }

        if (typeof input.email_sat !== "undefined") {
            values.push(input.email_sat);
            setParts.push(`email_sat = $${values.length}`);
        }

        if (typeof input.nama_lengkap !== "undefined") {
            values.push(input.nama_lengkap);
            setParts.push(`nama_lengkap = $${values.length}`);
        }

        if (typeof input.jabatan !== "undefined") {
            values.push(input.jabatan);
            setParts.push(`jabatan = $${values.length}`);
        }

        if (typeof input.nama_pt !== "undefined") {
            values.push(input.nama_pt);
            setParts.push(`nama_pt = $${values.length}`);
        }

        if (typeof input.employee_id !== "undefined") {
            values.push(input.employee_id);
            setParts.push(`employee_id = $${values.length}`);
        }

        if (setParts.length === 0) {
            return this.findById(id);
        }

        values.push(id);
        const result = await pool.query<UserCabangRow>(
            `
      UPDATE user_cabang
      SET ${setParts.join(", ")}
            WHERE id = $${values.length}
            RETURNING ${USER_CABANG_COLUMNS}
      `,
            values
        );

        return result.rows[0] ?? null;
    },

    /**
     * Cari user berdasarkan cabang dan jabatan.
     * Mengembalikan satu user pertama yang ditemukan (ORDER BY email_sat ASC LIMIT 1).
     */
    async findByCabangAndJabatan(cabang: string, jabatan: string): Promise<UserCabangRow | null> {
        const branchCandidates = getBranchScopeCandidates(cabang);
        const result = await pool.query<UserCabangRow>(
            `
      SELECT uc.id, uc.cabang, uc.nama_lengkap, uc.jabatan, uc.email_sat, uc.nama_pt, uc.sparta_user_id, uc.employee_id, uc.is_active, uc.last_provisioned_at, ARRAY[]::text[] AS coverage
      FROM user_cabang uc
      LEFT JOIN user_branch_coverage ubc
        ON ubc.user_cabang_id = uc.id
       AND UPPER(TRIM(ubc.covered_cabang)) = UPPER(TRIM($3))
      WHERE UPPER(TRIM(uc.cabang)) = ANY($1::text[])
        AND LOWER(uc.jabatan) = LOWER($2)
        AND uc.is_active = true
      ORDER BY
        CASE WHEN UPPER(TRIM(uc.cabang)) = UPPER(TRIM($3)) THEN 0 ELSE 1 END,
        CASE WHEN ubc.id IS NOT NULL THEN 0 ELSE 1 END,
        uc.email_sat ASC
      LIMIT 1
      `,
            [branchCandidates, jabatan, cabang]
        );

        return result.rows[0] ?? null;
    },

    async deleteById(id: number): Promise<UserCabangRow | null> {
        const result = await pool.query<UserCabangRow>(
            `
      DELETE FROM user_cabang
            WHERE id = $1
            RETURNING ${USER_CABANG_COLUMNS}
      `,
            [id]
        );

        return result.rows[0] ?? null;
    },

    async findAllBySpartaUserId(spartaUserId: string): Promise<UserCabangRow[]> {
        const result = await pool.query<UserCabangRow>(
            `
      SELECT ${USER_CABANG_COLUMNS}
      FROM user_cabang
      WHERE sparta_user_id = $1
      ORDER BY jabatan ASC, id ASC
      `,
            [spartaUserId]
        );

        return result.rows;
    },

    async findAllByEmployeeId(employeeId: string): Promise<UserCabangRow[]> {
        const result = await pool.query<UserCabangRow>(
            `
      SELECT ${USER_CABANG_COLUMNS}
      FROM user_cabang
      WHERE LOWER(TRIM(employee_id)) = LOWER(TRIM($1))
      ORDER BY jabatan ASC, id ASC
      `,
            [employeeId]
        );

        return result.rows;
    },

    async findAllByEmailSat(emailSat: string): Promise<UserCabangRow[]> {
        const result = await pool.query<UserCabangRow>(
            `
      SELECT ${USER_CABANG_COLUMNS}
      FROM user_cabang
      WHERE LOWER(TRIM(email_sat)) = LOWER(TRIM($1))
      ORDER BY jabatan ASC, id ASC
      `,
            [emailSat]
        );

        return result.rows;
    },

    async linkSpartaIdentityByIds(
        ids: number[],
        identity: { spartaUserId?: string | null; employeeId?: string | null; emailSat?: string | null; branchCode?: string | null }
    ): Promise<void> {
        if (ids.length === 0) return;

        const setParts = [
            `sparta_user_id = COALESCE($2, sparta_user_id)`,
            `employee_id = COALESCE($3, employee_id)`,
            `branch_code = COALESCE($4, branch_code)`
        ];
        const values: Array<number[] | string | null> = [
            ids,
            identity.spartaUserId ?? null,
            identity.employeeId ?? null,
            identity.branchCode ?? null
        ];

        if (identity.emailSat) {
            values.push(identity.emailSat);
            setParts.push(`email_sat = $${values.length}`);
        }

        await pool.query(
            `
      UPDATE user_cabang
      SET ${setParts.join(", ")}
      WHERE id = ANY($1::int[])
      `,
            values
        );
    },

    async updateEmailByIdentity(input: {
        spartaUserId?: string | null;
        oldEmail?: string | null;
        newEmail: string;
    }): Promise<number> {
        if (input.spartaUserId) {
            const byIdResult = await pool.query(
                `
          UPDATE user_cabang
          SET email_sat = $1
          WHERE sparta_user_id = $2
          `,
                [input.newEmail, input.spartaUserId]
            );
            if ((byIdResult.rowCount ?? 0) > 0) {
                return byIdResult.rowCount ?? 0;
            }
        }

        if (input.oldEmail) {
            const byEmailResult = await pool.query(
                `
          UPDATE user_cabang
          SET email_sat = $1
          WHERE LOWER(TRIM(email_sat)) = LOWER(TRIM($2))
          `,
                [input.newEmail, input.oldEmail]
            );
            return byEmailResult.rowCount ?? 0;
        }

        return 0;
    },

    async countOtherRowsForUser(
        excludeId: number,
        identity: { spartaUserId?: string | null; emailSat: string }
    ): Promise<number> {
        if (identity.spartaUserId) {
            const result = await pool.query<{ total: string }>(
                `
          SELECT COUNT(*)::text AS total
          FROM user_cabang
          WHERE id <> $1
            AND (
                sparta_user_id = $2
                OR (sparta_user_id IS NULL AND LOWER(TRIM(email_sat)) = LOWER(TRIM($3)))
            )
          `,
                [excludeId, identity.spartaUserId, identity.emailSat]
            );
            return Number(result.rows[0]?.total ?? 0);
        }

        const result = await pool.query<{ total: string }>(
            `
      SELECT COUNT(*)::text AS total
      FROM user_cabang
      WHERE id <> $1
        AND LOWER(TRIM(email_sat)) = LOWER(TRIM($2))
      `,
            [excludeId, identity.emailSat]
        );
        return Number(result.rows[0]?.total ?? 0);
    },

    async createProvisionedUser(input: {
        spartaUserId: string;
        employeeId?: string | null;
        emailSat: string;
        namaLengkap: string;
        cabang: string;
        jabatan: string;
        occurredAt: string;
    }): Promise<UserCabangRow> {
        const result = await pool.query<UserCabangRow>(
            `
      INSERT INTO user_cabang (
          cabang,
          nama_lengkap,
          jabatan,
          email_sat,
          sparta_user_id,
          employee_id,
          is_active,
          last_provisioned_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, true, $7::timestamptz)
      RETURNING ${USER_CABANG_COLUMNS}
      `,
            [
                input.cabang,
                input.namaLengkap,
                input.jabatan,
                input.emailSat,
                input.spartaUserId,
                input.employeeId ?? null,
                input.occurredAt
            ]
        );

        return result.rows[0];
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
        if (ids.length === 0) return;

        const setParts = [
            `sparta_user_id = $2`,
            `employee_id = COALESCE($3, employee_id)`,
            `last_provisioned_at = $4::timestamptz`
        ];
        const values: Array<number[] | string | boolean | null> = [
            ids,
            input.spartaUserId,
            input.employeeId ?? null,
            input.occurredAt
        ];

        if (input.emailSat) {
            values.push(input.emailSat);
            setParts.push(`email_sat = $${values.length}`);
        }

        if (input.namaLengkap) {
            values.push(input.namaLengkap);
            setParts.push(`nama_lengkap = $${values.length}`);
        }

        if (input.jabatan) {
            values.push(input.jabatan);
            setParts.push(`jabatan = $${values.length}`);
        }

        if (typeof input.isActive === "boolean") {
            values.push(input.isActive);
            setParts.push(`is_active = $${values.length}`);
        }

        await pool.query(
            `
      UPDATE user_cabang
      SET ${setParts.join(", ")}
      WHERE id = ANY($1::int[])
      `,
            values
        );
    },

    async deactivateProvisionedByIds(
        ids: number[],
        input: { spartaUserId?: string | null; occurredAt: string }
    ): Promise<void> {
        if (ids.length === 0) return;

        await pool.query(
            `
      UPDATE user_cabang
      SET is_active = false,
          sparta_user_id = COALESCE($2, sparta_user_id),
          last_provisioned_at = $3::timestamptz
      WHERE id = ANY($1::int[])
      `,
            [ids, input.spartaUserId ?? null, input.occurredAt]
        );
    }
};

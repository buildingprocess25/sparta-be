import { AppError } from "../../common/app-error";
import {
    DC_USER_ROLE_OPTIONS,
    type CreateUserCabangInput,
    type ListUserCabangQueryInput,
    type UpdateUserCabangInput,
    type UserCabangRow
} from "./user-cabang.schema";

type PgError = {
    code?: string;
};

const toPgError = (error: unknown): PgError => {
    if (typeof error === "object" && error !== null) {
        return error as PgError;
    }

    return {};
};

const isDcRole = (role?: string | null) =>
    DC_USER_ROLE_OPTIONS.includes(String(role ?? "").trim().toUpperCase() as typeof DC_USER_ROLE_OPTIONS[number]);

const assertDcUserPayload = (input: CreateUserCabangInput | UpdateUserCabangInput) => {
    if (input.workspace !== "dc") return;
    if (input.jabatan && !isDcRole(input.jabatan)) {
        throw new AppError("Role tidak termasuk role DC Development", 422);
    }
    if (
        String(input.jabatan ?? "").trim().toUpperCase() === "DC DOCUMENT ADMIN"
        && input.cabang
        && input.cabang.trim().toUpperCase() !== "HEAD OFFICE"
    ) {
        throw new AppError("DC Document Admin wajib menggunakan cabang HEAD OFFICE", 422);
    }
};

export type UserCabangServiceRepository = {
    create(input: CreateUserCabangInput): Promise<UserCabangRow>;
    findById(id: number): Promise<UserCabangRow | null>;
    findAll(query: ListUserCabangQueryInput): Promise<UserCabangRow[]>;
    updateById(id: number, input: UpdateUserCabangInput): Promise<UserCabangRow | null>;
    deleteById(id: number): Promise<UserCabangRow | null>;
    linkSpartaIdentityByIds(
        ids: number[],
        identity: { spartaUserId?: string | null; employeeId?: string | null; emailSat?: string | null; branchCode?: string | null }
    ): Promise<void>;
    countOtherRowsForUser(
        excludeId: number,
        identity: { spartaUserId?: string | null; emailSat: string }
    ): Promise<number>;
};

export type UserCabangServiceDeps = {
    repository: UserCabangServiceRepository;
    fetchFn?: typeof fetch;
    getSsoConfig: () => Promise<{ ssoApiUrl: string; internalApiKey: string }>;
    resolveBranchCode?: (cabang: string) => Promise<string | null>;
    logger?: Pick<Console, "error" | "warn">;
};

const extractSpartaUserId = (payload: unknown): string | null => {
    if (typeof payload !== "object" || payload === null) return null;
    const root = payload as Record<string, unknown>;
    const data = typeof root.data === "object" && root.data !== null ? (root.data as Record<string, unknown>) : root;
    const raw = data.spartaUserId ?? data.id;
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
};

export function createUserCabangService(deps: UserCabangServiceDeps) {
    const repository = deps.repository;
    const fetchFn = deps.fetchFn ?? fetch;
    const getSsoConfig = deps.getSsoConfig;
    const logger = deps.logger ?? console;

    const syncUserToPortal = async (payload: {
        email: string;
        employeeId?: string | null;
        fullName: string;
        branchCode: string;
        branchName: string;
        role: string;
    }): Promise<string | null> => {
        try {
            const { ssoApiUrl, internalApiKey } = await getSsoConfig();
            const response = await fetchFn(`${ssoApiUrl.replace(/\/$/, "")}/v1/admin/users/sync`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-sparta-internal-key": internalApiKey
                },
                body: JSON.stringify({
                    email: payload.email,
                    employeeId: payload.employeeId ?? null,
                    fullName: payload.fullName,
                    branchCode: payload.branchCode,
                    branchName: payload.branchName,
                    role: payload.role,
                    moduleId: "building"
                })
            });

            if (!response.ok) {
                logger.error("[S2S SYNC] Portal returned non-OK status:", response.status);
                return null;
            }

            const body = await response.json().catch(() => null);
            return extractSpartaUserId(body);
        } catch (error) {
            logger.error("[S2S SYNC] Failed to sync user to SSO:", error);
            return null;
        }
    };

    return {
        async create(input: CreateUserCabangInput): Promise<UserCabangRow> {
            assertDcUserPayload(input);
            try {
                let user = await repository.create(input);
                const resolvedBranchCode = (await deps.resolveBranchCode?.(input.cabang)) ?? null;

                const spartaUserId = await syncUserToPortal({
                    email: input.email_sat,
                    employeeId: input.employee_id ?? null,
                    fullName: input.nama_lengkap || input.email_sat,
                    branchCode: resolvedBranchCode ?? input.cabang,
                    branchName: input.cabang,
                    role: input.jabatan || "USER"
                });

                if (spartaUserId || resolvedBranchCode) {
                    await repository.linkSpartaIdentityByIds([user.id], {
                        spartaUserId,
                        employeeId: input.employee_id ?? null,
                        branchCode: resolvedBranchCode
                    });
                    user = {
                        ...user,
                        sparta_user_id: spartaUserId ?? user.sparta_user_id ?? null,
                        branch_code: resolvedBranchCode ?? user.branch_code ?? null
                    };
                }

                return user;
            } catch (error: unknown) {
                const pgError = toPgError(error);
                if (pgError.code === "23505") {
                    throw new AppError("Data user_cabang dengan email_sat dan cabang tersebut sudah ada", 409);
                }

                throw error;
            }
        },

        async getById(id: number) {
            const data = await repository.findById(id);
            if (!data) {
                throw new AppError("Data user_cabang tidak ditemukan", 404);
            }

            return data;
        },

        async list(query: ListUserCabangQueryInput) {
            return repository.findAll(query);
        },

        async updateById(id: number, input: UpdateUserCabangInput): Promise<UserCabangRow> {
            assertDcUserPayload(input);
            try {
                let updated = await repository.updateById(id, input);
                if (!updated) {
                    throw new AppError("Data user_cabang tidak ditemukan", 404);
                }

                if (updated.email_sat) {
                    const resolvedBranchCode = updated.cabang
                        ? ((await deps.resolveBranchCode?.(updated.cabang)) ?? null)
                        : null;

                    const spartaUserId = await syncUserToPortal({
                        email: updated.email_sat,
                        employeeId: updated.employee_id ?? null,
                        fullName: updated.nama_lengkap || updated.email_sat,
                        branchCode: resolvedBranchCode ?? updated.cabang ?? "HEAD",
                        branchName: updated.cabang || "HEAD",
                        role: updated.jabatan || "USER"
                    });

                    const needsBranchCodeSave = Boolean(resolvedBranchCode && resolvedBranchCode !== updated.branch_code);
                    const needsSpartaIdSave = Boolean(spartaUserId && spartaUserId !== updated.sparta_user_id);

                    if (needsSpartaIdSave || needsBranchCodeSave) {
                        await repository.linkSpartaIdentityByIds([updated.id], {
                            spartaUserId: needsSpartaIdSave ? spartaUserId : null,
                            branchCode: needsBranchCodeSave ? resolvedBranchCode : null
                        });
                        updated = {
                            ...updated,
                            sparta_user_id: needsSpartaIdSave ? spartaUserId : updated.sparta_user_id,
                            branch_code: needsBranchCodeSave ? resolvedBranchCode : updated.branch_code
                        };
                    }
                }

                return updated;
            } catch (error: unknown) {
                const pgError = toPgError(error);
                if (pgError.code === "23505") {
                    throw new AppError("Data user_cabang dengan email_sat dan cabang tersebut sudah ada", 409);
                }

                throw error;
            }
        },

        async deleteById(id: number) {
            const user = await repository.findById(id);
            if (!user) {
                throw new AppError("Data user_cabang tidak ditemukan", 404);
            }

            const deleted = await repository.deleteById(id);
            if (!deleted) {
                throw new AppError("Gagal menghapus data user_cabang", 500);
            }

            if (user.email_sat) {
                const remainingCount = await repository.countOtherRowsForUser(id, {
                    spartaUserId: user.sparta_user_id ?? null,
                    emailSat: user.email_sat
                });

                if (remainingCount === 0) {
                    try {
                        const { ssoApiUrl, internalApiKey } = await getSsoConfig();
                        await fetchFn(`${ssoApiUrl.replace(/\/$/, "")}/v1/admin/users/sync-delete`, {
                            method: "POST",
                            headers: {
                                "Content-Type": "application/json",
                                "x-sparta-internal-key": internalApiKey
                            },
                            body: JSON.stringify({
                                ...(user.sparta_user_id ? { spartaUserId: user.sparta_user_id } : {}),
                                email: user.email_sat,
                                moduleId: "building"
                            })
                        });
                    } catch (error) {
                        logger.error("[S2S SYNC] Failed to sync-delete user from SSO", error);
                    }
                }
            }

            return deleted;
        }
    };
}

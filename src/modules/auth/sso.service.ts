import jwt from "jsonwebtoken";
import { AppError } from "../../common/app-error";
import type { UserCabangRow } from "../user-cabang/user-cabang.repository";

export type SpartaSsoUserPayload = {
    contractVersion?: number;
    spartaUserId: string | null;
    employeeId: string | null;
    email: string;
    fullName?: string;
    branch?: string;
    branchCode: string | null;
    access?: string[];
};

export type SsoCallbackErrorCode =
    | "invalid_sso_token"
    | "sso_exchange_failed"
    | "sso_no_email"
    | "sso_no_access"
    | "user_not_found"
    | "user_inactive"
    | "sso_server_error";

export type SsoCallbackResult =
    | { ok: true; ssoPayloadJwt: string }
    | { ok: false; errorCode: SsoCallbackErrorCode };

export type SsoJwtClaims = {
    spartaUserId?: string | null;
    employeeId?: string | null;
    email?: string | null;
};

export type SsoUserRepository = {
    findAllBySpartaUserId(spartaUserId: string): Promise<UserCabangRow[]>;
    findAllByEmployeeId(employeeId: string): Promise<UserCabangRow[]>;
    findAllByEmailSat(emailSat: string): Promise<UserCabangRow[]>;
    linkSpartaIdentityByIds(
        ids: number[],
        identity: { spartaUserId?: string | null; employeeId?: string | null; emailSat?: string | null; branchCode?: string | null }
    ): Promise<void>;
    updateEmailByIdentity(input: {
        spartaUserId?: string | null;
        oldEmail?: string | null;
        newEmail: string;
    }): Promise<number>;
    updateLastLoginById(id: number): Promise<void>;
};

export type SsoServiceDependencies = {
    ssoExchangeUrl: string;
    jwtSecret: string;
    expectedInternalApiKey: string;
    fetchFn: typeof fetch;
    userRepo: SsoUserRepository;
    findAlamatCabangByCabang: (cabang: string) => Promise<{ cabang: string; alamat: string } | null>;
    findCoveredBranchesByUserCabangId: (userCabangId: number) => Promise<string[]>;
    createAuthSession: (input: {
        email_sat: string;
        cabang: string;
        nama_lengkap?: string | null;
        jabatan?: string | null;
        roles?: Array<string | null | undefined>;
        nama_pt?: string | null;
    }) => Promise<{ access_token: string; expires_at: string }>;
    cleanUpBranchGroups: (users: UserCabangRow[]) => UserCabangRow[];
    logger?: Pick<Console, "warn" | "error">;
};

const normalizeOptionalString = (value: unknown): string | null => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
};

export type ParseSsoPayloadResult =
    | { ok: true; user: SpartaSsoUserPayload }
    | { ok: false; errorCode: "sso_no_email" | "sso_no_access" };

export function parseSsoExchangePayload(raw: unknown): ParseSsoPayloadResult {
    const root = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    const data = typeof root.data === "object" && root.data !== null ? (root.data as Record<string, unknown>) : root;
    const rawUser = typeof data.user === "object" && data.user !== null ? (data.user as Record<string, unknown>) : {};

    const spartaUserId = normalizeOptionalString(rawUser.spartaUserId);
    const employeeId = normalizeOptionalString(rawUser.employeeId);
    const email = typeof rawUser.email === "string" ? rawUser.email.trim().toLowerCase() : "";
    const branchCode = normalizeOptionalString(rawUser.branchCode);
    const fullName = typeof rawUser.fullName === "string" ? rawUser.fullName.trim() : undefined;
    const branch = typeof rawUser.branch === "string" ? rawUser.branch.trim() : undefined;
    const contractVersion = typeof rawUser.contractVersion === "number" ? rawUser.contractVersion : undefined;
    const access = Array.isArray(rawUser.access)
        ? rawUser.access.map((item) => String(item).trim().toLowerCase()).filter(Boolean)
        : undefined;

    if (!email && !spartaUserId) {
        return { ok: false, errorCode: "sso_no_email" };
    }

    if (Array.isArray(access) && !access.includes("building")) {
        return { ok: false, errorCode: "sso_no_access" };
    }

    return {
        ok: true,
        user: {
            contractVersion,
            spartaUserId,
            employeeId,
            email,
            fullName,
            branch,
            branchCode,
            access
        }
    };
}

export async function matchAndLinkBuildingUsers(
    ssoUser: Pick<SpartaSsoUserPayload, "spartaUserId" | "employeeId" | "email"> & { branchCode?: string | null },
    deps: Pick<SsoServiceDependencies, "userRepo" | "logger">
): Promise<UserCabangRow[]> {
    let matchedRows: UserCabangRow[] = [];
    let matchedBy: "spartaUserId" | "employeeId" | "email" | null = null;

    if (ssoUser.spartaUserId) {
        matchedRows = await deps.userRepo.findAllBySpartaUserId(ssoUser.spartaUserId);
        if (matchedRows.length > 0) matchedBy = "spartaUserId";
    }

    if (matchedRows.length === 0 && ssoUser.employeeId) {
        matchedRows = await deps.userRepo.findAllByEmployeeId(ssoUser.employeeId);
        if (matchedRows.length > 0) matchedBy = "employeeId";
    }

    if (matchedRows.length === 0 && ssoUser.email) {
        matchedRows = await deps.userRepo.findAllByEmailSat(ssoUser.email);
        if (matchedRows.length > 0) matchedBy = "email";
    }

    if (matchedRows.length === 0) {
        return [];
    }

    const needsSpartaUserId = Boolean(
        ssoUser.spartaUserId && matchedRows.some((row) => row.sparta_user_id !== ssoUser.spartaUserId)
    );
    const needsEmployeeId = Boolean(
        ssoUser.employeeId && matchedRows.some((row) => row.employee_id !== ssoUser.employeeId)
    );
    const needsBranchCode = Boolean(
        ssoUser.branchCode && matchedRows.some((row) => !row.branch_code)
    );
    const needsEmailSync = Boolean(
        ssoUser.email
        && (matchedBy === "spartaUserId" || matchedBy === "employeeId")
        && matchedRows.some((row) => row.email_sat.trim().toLowerCase() !== ssoUser.email.toLowerCase())
    );

    let emailToSync: string | null = null;
    if (needsEmailSync) {
        const matchedIds = new Set(matchedRows.map((row) => row.id));
        const existingEmailRows = await deps.userRepo.findAllByEmailSat(ssoUser.email);
        const hasEmailConflict = existingEmailRows.some(
            (row) =>
                !matchedIds.has(row.id)
                && row.sparta_user_id != null
                && row.sparta_user_id !== ssoUser.spartaUserId
        );

        if (hasEmailConflict) {
            deps.logger?.warn?.("[SSO] Email conflict detected during auto-sync; keeping local email_sat", {
                spartaUserId: ssoUser.spartaUserId,
                email: ssoUser.email
            });
        } else {
            emailToSync = ssoUser.email;
        }
    }

    if (needsSpartaUserId || needsEmployeeId || needsBranchCode || emailToSync) {
        const ids = matchedRows.map((row) => row.id);
        await deps.userRepo.linkSpartaIdentityByIds(ids, {
            spartaUserId: needsSpartaUserId ? ssoUser.spartaUserId : null,
            employeeId: needsEmployeeId ? ssoUser.employeeId : null,
            branchCode: needsBranchCode ? ssoUser.branchCode : null,
            emailSat: emailToSync
        });

        return matchedRows.map((row) => ({
            ...row,
            sparta_user_id: needsSpartaUserId ? ssoUser.spartaUserId : (row.sparta_user_id ?? null),
            employee_id: needsEmployeeId ? ssoUser.employeeId : (row.employee_id ?? null),
            branch_code: row.branch_code ?? (needsBranchCode ? ssoUser.branchCode ?? null : null),
            email_sat: emailToSync ?? row.email_sat
        }));
    }

    return matchedRows;
}

export function createSsoService(deps: SsoServiceDependencies) {
    const logger = deps.logger ?? console;

    const buildLoginResponse = async (matchedUser: UserCabangRow) => {
        const alamatCabangRow = await deps.findAlamatCabangByCabang(matchedUser.cabang);
        const alamat_cabang = alamatCabangRow?.alamat ?? null;
        const coverage = await deps.findCoveredBranchesByUserCabangId(matchedUser.id);
        const session = await deps.createAuthSession({
            email_sat: matchedUser.email_sat,
            cabang: matchedUser.cabang,
            nama_lengkap: matchedUser.nama_lengkap,
            jabatan: matchedUser.jabatan,
            roles: [matchedUser.jabatan],
            nama_pt: matchedUser.nama_pt
        });
        await deps.userRepo.updateLastLoginById(matchedUser.id);

        return { ...matchedUser, coverage, alamat_cabang, ...session };
    };

    const findUsersByClaims = async (claims: SsoJwtClaims): Promise<UserCabangRow[]> => {
        const spartaUserId = normalizeOptionalString(claims.spartaUserId);
        const employeeId = normalizeOptionalString(claims.employeeId);
        const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";

        if (spartaUserId) {
            const byId = await deps.userRepo.findAllBySpartaUserId(spartaUserId);
            if (byId.length > 0) return byId;
        }

        if (employeeId) {
            const byEmployeeId = await deps.userRepo.findAllByEmployeeId(employeeId);
            if (byEmployeeId.length > 0) return byEmployeeId;
        }

        if (email) {
            return deps.userRepo.findAllByEmailSat(email);
        }

        return [];
    };

    return {
        async handleCallbackToken(token: string): Promise<SsoCallbackResult> {
            const trimmedToken = token.trim();
            if (!trimmedToken) {
                return { ok: false, errorCode: "invalid_sso_token" };
            }

            try {
                const exchangeRes = await deps.fetchFn(deps.ssoExchangeUrl, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ moduleId: "building", launchToken: trimmedToken })
                });

                if (!exchangeRes.ok) {
                    logger.error("SSO Exchange failed:", await exchangeRes.text());
                    return { ok: false, errorCode: "sso_exchange_failed" };
                }

                const exchangeData = await exchangeRes.json();
                const parsed = parseSsoExchangePayload(exchangeData);
                if (!parsed.ok) {
                    return { ok: false, errorCode: parsed.errorCode };
                }

                const matchedUsers = await matchAndLinkBuildingUsers(parsed.user, {
                    userRepo: deps.userRepo,
                    logger
                });

                if (matchedUsers.length === 0) {
                    return { ok: false, errorCode: "user_not_found" };
                }

                const activeUsers = matchedUsers.filter((user) => user.is_active !== false);
                if (activeUsers.length === 0) {
                    return { ok: false, errorCode: "user_inactive" };
                }

                const jwtClaims: SsoJwtClaims = {
                    spartaUserId: parsed.user.spartaUserId ?? activeUsers[0].sparta_user_id ?? null,
                    employeeId: parsed.user.employeeId ?? activeUsers[0].employee_id ?? null,
                    email: activeUsers[0].email_sat
                };
                const ssoPayloadJwt = jwt.sign(jwtClaims, deps.jwtSecret, { expiresIn: "5m" });

                return { ok: true, ssoPayloadJwt };
            } catch (error) {
                logger.error("SSO Callback Error:", error);
                return { ok: false, errorCode: "sso_server_error" };
            }
        },

        async resolveSsoPayload(input: {
            payload?: string;
            cabang?: string;
            user_cabang_id?: number | string;
        }) {
            if (!input.payload) {
                throw new AppError("Payload missing", 400);
            }

            let decoded: string | object;
            try {
                decoded = jwt.verify(input.payload, deps.jwtSecret);
            } catch {
                throw new AppError("Token tidak valid atau kedaluwarsa", 401);
            }

            if (typeof decoded !== "object" || decoded === null) {
                throw new AppError("Payload SSO tidak valid", 401);
            }

            const claims = decoded as SsoJwtClaims;
            const hasSpartaUserId = typeof claims.spartaUserId === "string" && claims.spartaUserId.trim().length > 0;
            const hasEmail = typeof claims.email === "string" && claims.email.trim().length > 0;
            if (!hasSpartaUserId && !hasEmail) {
                throw new AppError("Payload SSO tidak valid", 401);
            }

            const allFoundUsers = await findUsersByClaims(claims);
            if (allFoundUsers.length === 0) {
                throw new AppError("email belum terdaftar", 404);
            }

            const activeUsers = allFoundUsers.filter((user) => user.is_active !== false);
            if (activeUsers.length === 0) {
                throw new AppError("Akun Anda sedang dinonaktifkan.", 403);
            }

            let registeredUsers = deps.cleanUpBranchGroups(activeUsers);

            if (!input.cabang) {
                if (registeredUsers.length === 1) {
                    return buildLoginResponse(registeredUsers[0]);
                }

                return {
                    requires_account_selection: true,
                    available_roles: registeredUsers
                };
            }

            const targetCabang = input.cabang.toLowerCase();
            const branchCandidates = registeredUsers.filter(
                (user) => user.cabang.toLowerCase() === targetCabang
            );

            if (branchCandidates.length === 0) {
                throw new AppError("cabang tidak valid", 400);
            }

            let matchedUser = branchCandidates[0];
            if (branchCandidates.length > 1) {
                if (!input.user_cabang_id) {
                    return {
                        requires_account_selection: true,
                        available_roles: branchCandidates
                    };
                }
                const specific = branchCandidates.find((user) => user.id === Number(input.user_cabang_id));
                if (!specific) {
                    throw new AppError("role tidak valid", 400);
                }
                matchedUser = specific;
            }

            return buildLoginResponse(matchedUser);
        },

        async handleEmailWebhook(input: {
            internalKey: string | string[] | undefined;
            spartaUserId?: string | null;
            oldEmail?: string | null;
            newEmail?: string | null;
        }) {
            if (!deps.expectedInternalApiKey || input.internalKey !== deps.expectedInternalApiKey) {
                throw new AppError("Akses ditolak", 401);
            }

            const newEmail = typeof input.newEmail === "string" ? input.newEmail.trim().toLowerCase() : "";
            const spartaUserId = normalizeOptionalString(input.spartaUserId);
            const oldEmail = typeof input.oldEmail === "string" ? input.oldEmail.trim().toLowerCase() : null;

            if (!newEmail || (!spartaUserId && !oldEmail)) {
                throw new AppError("Missing oldEmail or newEmail", 400);
            }

            const updatedCount = await deps.userRepo.updateEmailByIdentity({
                spartaUserId,
                oldEmail,
                newEmail
            });

            return { ok: true, updatedCount };
        }
    };
}

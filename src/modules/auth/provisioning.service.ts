import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { AppError } from "../../common/app-error";
import type { UserCabangRow } from "../user-cabang/user-cabang.schema";

export const PROVISIONING_EVENT_TYPES = [
    "access.granted",
    "access.revoked",
    "user.updated",
    "user.deactivated"
] as const;

const provisioningPayloadSchema = z.object({
    eventId: z.string().trim().min(1),
    type: z.enum(PROVISIONING_EVENT_TYPES),
    occurredAt: z.string().trim().refine((val) => !Number.isNaN(Date.parse(val)), {
        message: "occurredAt harus berupa tanggal ISO yang valid"
    }),
    moduleId: z.string().trim().min(1),
    user: z.object({
        spartaUserId: z.string().trim().min(1),
        employeeId: z.string().trim().min(1).nullable().optional(),
        email: z.string().trim().email(),
        fullName: z.string().trim().min(1),
        branch: z.string().trim().optional(),
        branchCode: z.string().trim().optional(),
        status: z.string().trim().optional()
    }),
    access: z
        .object({
            isActive: z.boolean().optional(),
            role: z.string().trim().optional()
        })
        .optional()
});

export type ProvisioningEventPayload = z.infer<typeof provisioningPayloadSchema>;

export type ProvisioningUserRepository = {
    findAllBySpartaUserId(spartaUserId: string): Promise<UserCabangRow[]>;
    findAllByEmployeeId(employeeId: string): Promise<UserCabangRow[]>;
    findAllByEmailSat(emailSat: string): Promise<UserCabangRow[]>;
    createProvisionedUser(input: {
        spartaUserId: string;
        employeeId?: string | null;
        emailSat: string;
        namaLengkap: string;
        cabang: string;
        jabatan: string;
        occurredAt: string;
    }): Promise<UserCabangRow>;
    updateProvisionedIdentityByIds(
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
    ): Promise<void>;
    deactivateProvisionedByIds(
        ids: number[],
        input: { spartaUserId?: string | null; occurredAt: string }
    ): Promise<void>;
};

export type ProvisioningServiceDeps = {
    secret?: string;
    userRepo: ProvisioningUserRepository;
    revokeAllForEmails: (emails: string[]) => Promise<number>;
    syncSessionEmail?: (oldEmails: string[], newEmail: string) => Promise<number | void>;
    now?: () => number;
    logger?: Pick<Console, "warn" | "error">;
};

const getHeaderValue = (
    headers: Record<string, string | string[] | undefined>,
    name: string
): string | undefined => {
    const direct = headers[name] ?? headers[name.toLowerCase()];
    if (Array.isArray(direct)) return direct[0];
    return direct;
};

export function verifySpartaProvisioningSignature(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
    secret: string,
    nowMs = Date.now()
): boolean {
    const timestampRaw = getHeaderValue(headers, "x-sparta-timestamp");
    const signatureRaw = getHeaderValue(headers, "x-sparta-signature");
    if (!timestampRaw || !signatureRaw) return false;

    const timestamp = Number(timestampRaw);
    if (!Number.isFinite(timestamp) || Math.abs(nowMs / 1000 - timestamp) > 300) {
        return false;
    }

    const expected = Buffer.from(
        "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")
    );
    const actual = Buffer.from(signatureRaw);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const resolveRoleForBuilding = (role?: string | null): string => {
    const normalized = String(role ?? "").trim().toUpperCase();
    if (!normalized || normalized === "USER") {
        return "BRANCH BUILDING SUPPORT";
    }
    return normalized;
};

const normalizeOptionalString = (value?: string | null): string | null => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
};

export function createProvisioningService(deps: ProvisioningServiceDeps) {
    const now = deps.now ?? (() => Date.now());

    const findMatchingUsers = async (user: ProvisioningEventPayload["user"]): Promise<UserCabangRow[]> => {
        const byId = await deps.userRepo.findAllBySpartaUserId(user.spartaUserId);
        if (byId.length > 0) return byId;

        const employeeId = normalizeOptionalString(user.employeeId);
        if (employeeId) {
            const byEmployeeId = await deps.userRepo.findAllByEmployeeId(employeeId);
            if (byEmployeeId.length > 0) return byEmployeeId;
        }

        return deps.userRepo.findAllByEmailSat(user.email.trim().toLowerCase());
    };

    const assertNoEmailConflict = async (
        email: string,
        spartaUserId: string,
        matchedIds: Set<number>
    ): Promise<void> => {
        const existingEmailRows = await deps.userRepo.findAllByEmailSat(email);
        const hasConflict = existingEmailRows.some(
            (row) =>
                !matchedIds.has(row.id)
                && row.sparta_user_id != null
                && row.sparta_user_id !== spartaUserId
        );
        if (hasConflict) {
            throw new AppError("Email sudah dipakai akun lain.", 409);
        }
    };

    return {
        async processEvent(input: {
            rawBody: string;
            headers: Record<string, string | string[] | undefined>;
            body?: unknown;
        }): Promise<{ statusCode: number; body: Record<string, unknown> }> {
            const secret = deps.secret?.trim();
            if (!secret) {
                throw new AppError("Provisioning belum dikonfigurasi.", 503);
            }

            if (!verifySpartaProvisioningSignature(input.rawBody, input.headers, secret, now())) {
                throw new AppError("Signature provisioning tidak valid.", 401);
            }

            let parsedJson = input.body;
            if (parsedJson === undefined) {
                try {
                    parsedJson = JSON.parse(input.rawBody);
                } catch {
                    throw new AppError("Payload JSON tidak valid.", 400);
                }
            }

            const event = provisioningPayloadSchema.parse(parsedJson);
            if (event.moduleId.trim().toLowerCase() !== "building") {
                throw new AppError("moduleId tidak sesuai modul building.", 400);
            }

            const occurredAtMs = Date.parse(event.occurredAt);
            const normalizedEmail = event.user.email.trim().toLowerCase();
            const normalizedEmployeeId = normalizeOptionalString(event.user.employeeId);
            const matchedRows = await findMatchingUsers(event.user);
            const matchedIds = matchedRows.map((row) => row.id);
            const matchedIdSet = new Set(matchedIds);

            if (matchedRows.length > 0) {
                const maxProvisionedAt = matchedRows.reduce<number>((max, row) => {
                    if (!row.last_provisioned_at) return max;
                    const parsed = Date.parse(row.last_provisioned_at);
                    return Number.isFinite(parsed) && parsed > max ? parsed : max;
                }, 0);

                if (maxProvisionedAt > 0 && occurredAtMs <= maxProvisionedAt) {
                    return {
                        statusCode: 200,
                        body: { status: "success", result: "ignored", reason: "stale_event" }
                    };
                }
            }

            if (event.type === "access.granted") {
                await assertNoEmailConflict(normalizedEmail, event.user.spartaUserId, matchedIdSet);

                if (matchedRows.length === 0) {
                    await deps.userRepo.createProvisionedUser({
                        spartaUserId: event.user.spartaUserId,
                        employeeId: normalizedEmployeeId,
                        emailSat: normalizedEmail,
                        namaLengkap: event.user.fullName,
                        cabang: normalizeOptionalString(event.user.branch) ?? "HEAD OFFICE",
                        jabatan: resolveRoleForBuilding(event.access?.role),
                        occurredAt: event.occurredAt
                    });
                    return {
                        statusCode: 200,
                        body: { status: "success", result: "applied", action: "created" }
                    };
                }

                const incomingRole = normalizeOptionalString(event.access?.role);
                const roleToApply =
                    matchedRows.length === 1 && incomingRole && incomingRole.toUpperCase() !== "USER"
                        ? incomingRole.toUpperCase()
                        : null;

                const changedOldEmails = Array.from(
                    new Set(
                        matchedRows
                            .map((row) => row.email_sat.trim().toLowerCase())
                            .filter((email) => Boolean(email) && email !== normalizedEmail)
                    )
                );

                await deps.userRepo.updateProvisionedIdentityByIds(matchedIds, {
                    spartaUserId: event.user.spartaUserId,
                    employeeId: normalizedEmployeeId,
                    emailSat: normalizedEmail,
                    namaLengkap: event.user.fullName,
                    jabatan: roleToApply,
                    isActive: true,
                    occurredAt: event.occurredAt
                });

                if (changedOldEmails.length > 0) {
                    await deps.syncSessionEmail?.(changedOldEmails, normalizedEmail);
                }

                return {
                    statusCode: 200,
                    body: { status: "success", result: "applied", action: "reactivated" }
                };
            }

            if (event.type === "user.updated") {
                if (matchedRows.length === 0) {
                    return {
                        statusCode: 200,
                        body: { status: "success", result: "ignored", reason: "unknown_user" }
                    };
                }

                await assertNoEmailConflict(normalizedEmail, event.user.spartaUserId, matchedIdSet);

                const changedOldEmails = Array.from(
                    new Set(
                        matchedRows
                            .map((row) => row.email_sat.trim().toLowerCase())
                            .filter((email) => Boolean(email) && email !== normalizedEmail)
                    )
                );

                await deps.userRepo.updateProvisionedIdentityByIds(matchedIds, {
                    spartaUserId: event.user.spartaUserId,
                    employeeId: normalizedEmployeeId,
                    emailSat: normalizedEmail,
                    namaLengkap: event.user.fullName,
                    occurredAt: event.occurredAt
                });

                if (changedOldEmails.length > 0) {
                    await deps.syncSessionEmail?.(changedOldEmails, normalizedEmail);
                }

                return {
                    statusCode: 200,
                    body: { status: "success", result: "applied", action: "updated" }
                };
            }

            // access.revoked / user.deactivated
            if (matchedRows.length === 0) {
                return {
                    statusCode: 200,
                    body: { status: "success", result: "ignored", reason: "unknown_user" }
                };
            }

            await deps.userRepo.deactivateProvisionedByIds(matchedIds, {
                spartaUserId: event.user.spartaUserId,
                occurredAt: event.occurredAt
            });

            const emailsToRevoke = Array.from(
                new Set([
                    ...matchedRows.map((row) => row.email_sat.trim().toLowerCase()),
                    normalizedEmail
                ].filter(Boolean))
            );
            await deps.revokeAllForEmails(emailsToRevoke);

            return {
                statusCode: 200,
                body: { status: "success", result: "applied", action: "deactivated" }
            };
        }
    };
}

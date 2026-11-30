import { AppError } from "../../common/app-error";
import type {
    MasterBranchRepository,
    MasterBranchRow,
    UpsertAreaInput,
    UpsertBranchInput
} from "./master-branch.types";

export const normalizeMasterBranchKey = (value?: string | null): string =>
    String(value ?? "")
        .trim()
        .replace(/_+/g, " ")
        .replace(/\s+/g, " ")
        .toUpperCase();

export type ResolveBranchResult =
    | { matched: true; branch: MasterBranchRow }
    | { matched: false; normalizedInput: string };

export function resolveBranchFromMaster(
    rawInput: string,
    branches: MasterBranchRow[]
): ResolveBranchResult {
    const normalizedInput = normalizeMasterBranchKey(rawInput);
    if (!normalizedInput) {
        return { matched: false, normalizedInput: "" };
    }

    const activeBranches = branches.filter((b) => b.is_active);
    const inactiveBranches = branches.filter((b) => !b.is_active);

    const matchInList = (list: MasterBranchRow[]): MasterBranchRow | undefined => {
        const byCode = list.find((b) => normalizeMasterBranchKey(b.code) === normalizedInput);
        if (byCode) return byCode;

        const byName = list.find((b) => normalizeMasterBranchKey(b.name) === normalizedInput);
        if (byName) return byName;

        return list.find((b) =>
            (b.aliases ?? []).some((alias) => normalizeMasterBranchKey(alias) === normalizedInput)
        );
    };

    const matched = matchInList(activeBranches) ?? matchInList(inactiveBranches);
    if (matched) {
        return { matched: true, branch: matched };
    }

    return { matched: false, normalizedInput };
}

export type MasterBranchServiceDeps = {
    repository: MasterBranchRepository;
    fetchFn?: typeof fetch;
    getPortalConfig: () => Promise<{ ssoApiUrl: string; internalApiKey: string }>;
    logger?: Pick<Console, "warn" | "error" | "log">;
};

type PortalMasterResponse<T> = {
    data?: T[];
    meta?: { syncedAt?: string; count?: number };
};

export function createMasterBranchService(deps: MasterBranchServiceDeps) {
    const repository = deps.repository;
    const fetchFn = deps.fetchFn ?? fetch;
    const logger = deps.logger ?? console;

    const fetchPortalEntity = async <T>(
        entityKey: "areas" | "branches",
        path: string,
        updatedSince?: string | null
    ): Promise<{ rows: T[]; syncedAt: string }> => {
        const { ssoApiUrl, internalApiKey } = await deps.getPortalConfig();
        const baseUrl = ssoApiUrl.replace(/\/$/, "");
        const url = new URL(`${baseUrl}${path}`);
        if (updatedSince) {
            url.searchParams.set("updatedSince", updatedSince);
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
            const failures = await repository.recordSyncFailure(entityKey, message);
            if (failures >= 2) {
                logger.error(
                    `[MASTER SYNC ALERT] Sinkronisasi master gagal ${failures} kali berturut-turut (${entityKey}): ${message}`
                );
            }
            throw new AppError(`Gagal menghubungi Portal SPARTA saat sync ${entityKey}`, 502);
        }

        if (!response.ok) {
            const text = await response.text().catch(() => "");
            const message = `HTTP ${response.status}${text ? `: ${text}` : ""}`;
            const failures = await repository.recordSyncFailure(entityKey, message);
            if (failures >= 2) {
                logger.error(
                    `[MASTER SYNC ALERT] Sinkronisasi master gagal ${failures} kali berturut-turut (${entityKey}): ${message}`
                );
            }
            throw new AppError(`Gagal sinkronisasi master ${entityKey} dari Portal (${response.status})`, 502);
        }

        const payload = (await response.json()) as PortalMasterResponse<T>;
        const rows = Array.isArray(payload.data) ? payload.data : [];
        const syncedAt = payload.meta?.syncedAt ?? new Date().toISOString();
        return { rows, syncedAt };
    };

    const computeBackfillPlan = async () => {
        const [allBranches, rawTexts] = await Promise.all([
            repository.listBranches(),
            repository.listDistinctUnmappedBranchTexts()
        ]);

        const mappings: Array<{ rawText: string; branchCode: string }> = [];
        const unmappedSet = new Set<string>();

        for (const rawText of rawTexts) {
            const resolved = resolveBranchFromMaster(rawText, allBranches);
            if (resolved.matched) {
                mappings.push({ rawText, branchCode: resolved.branch.code });
            } else if (resolved.normalizedInput) {
                unmappedSet.add(resolved.normalizedInput);
            }
        }

        return {
            mappings,
            unmappedBranches: Array.from(unmappedSet).sort()
        };
    };

    return {
        async syncFromPortal(options: { fullSync?: boolean } = {}) {
            const fullSync = Boolean(options.fullSync);
            const [areasState, branchesState] = fullSync
                ? [null, null]
                : await Promise.all([
                      repository.getSyncState("areas"),
                      repository.getSyncState("branches")
                  ]);

            const areaResult = await fetchPortalEntity<UpsertAreaInput>(
                "areas",
                "/v1/master/areas",
                areasState?.last_synced_at
            );
            const areasSynced = await repository.upsertAreas(areaResult.rows);
            await repository.recordSyncSuccess("areas", {
                syncedAt: areaResult.syncedAt,
                count: areasSynced
            });

            const branchResult = await fetchPortalEntity<UpsertBranchInput>(
                "branches",
                "/v1/master/branches",
                branchesState?.last_synced_at
            );
            const branchesSynced = await repository.upsertBranches(branchResult.rows);
            await repository.recordSyncSuccess("branches", {
                syncedAt: branchResult.syncedAt,
                count: branchesSynced
            });

            const plan = await computeBackfillPlan();
            const backfillSummary = await repository.applyBranchCodeBackfill(plan.mappings);

            return {
                areasSynced,
                branchesSynced,
                syncedAt: branchResult.syncedAt,
                backfilledCount: backfillSummary.total,
                backfillSummary,
                unmappedBranches: plan.unmappedBranches
            };
        },

        async listBranches(filter?: { activeOnly?: boolean; search?: string }) {
            return repository.listBranches(filter);
        },

        async listAreas(filter?: { activeOnly?: boolean }) {
            return repository.listAreas(filter);
        },

        async getSyncStatus() {
            const [areas, branches, plan] = await Promise.all([
                repository.getSyncState("areas"),
                repository.getSyncState("branches"),
                computeBackfillPlan()
            ]);

            return {
                areas,
                branches,
                unmappedBranches: plan.unmappedBranches
            };
        },

        async resolveBranchCode(rawInput: string): Promise<string | null> {
            const trimmed = rawInput.trim();
            if (!trimmed) return null;
            const found = await repository.findBranchByCodeOrName(trimmed);
            return found ? found.code : null;
        },

        async resolveAddressForBranch(input: {
            branchCode?: string | null;
            cabang?: string | null;
        }): Promise<{ cabang: string; alamat: string } | null> {
            const candidates = [input.branchCode, input.cabang]
                .map((v) => String(v ?? "").trim())
                .filter(Boolean);

            for (const candidate of candidates) {
                const found = await repository.findBranchByCodeOrName(candidate);
                if (found?.address) {
                    return { cabang: found.name, alamat: found.address };
                }
            }

            return null;
        }
    };
}

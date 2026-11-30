export type MasterAreaRow = {
    code: string;
    name: string;
    is_active: boolean;
    portal_updated_at: string | null;
    synced_at: string;
};

export type MasterBranchRow = {
    code: string;
    name: string;
    address: string | null;
    area_code: string | null;
    is_active: boolean;
    aliases: string[];
    portal_updated_at: string | null;
    synced_at: string;
};

export type MasterSyncStateRow = {
    entity_key: string;
    last_synced_at: string | null;
    last_run_at: string | null;
    last_status: string | null;
    last_count: number;
    consecutive_failures: number;
    last_error: string | null;
};

export type UpsertAreaInput = {
    code: string;
    name: string;
    isActive: boolean;
    updatedAt?: string | null;
};

export type UpsertBranchInput = {
    code: string;
    name: string;
    address?: string | null;
    areaCode?: string | null;
    isActive: boolean;
    aliases?: string[];
    updatedAt?: string | null;
};

export type BranchBackfillSummary = {
    user_cabang: number;
    user_branch_coverage: number;
    toko: number;
    projek_planning: number;
    dc_project: number;
    dc_archive_project: number;
    spk_backdate_branch_policy: number;
    total: number;
};

export type MasterBranchRepository = {
    upsertAreas(areas: UpsertAreaInput[]): Promise<number>;
    listAreas(filter?: { activeOnly?: boolean }): Promise<MasterAreaRow[]>;
    upsertBranches(branches: UpsertBranchInput[]): Promise<number>;
    listBranches(filter?: { activeOnly?: boolean; search?: string }): Promise<MasterBranchRow[]>;
    findBranchByCodeOrName(input: string): Promise<MasterBranchRow | null>;
    getSyncState(entityKey: string): Promise<MasterSyncStateRow | null>;
    recordSyncSuccess(entityKey: string, input: { syncedAt: string; count: number }): Promise<void>;
    recordSyncFailure(entityKey: string, errorMessage: string): Promise<number>;
    listDistinctUnmappedBranchTexts(): Promise<string[]>;
    applyBranchCodeBackfill(mappings: Array<{ rawText: string; branchCode: string }>): Promise<BranchBackfillSummary>;
};

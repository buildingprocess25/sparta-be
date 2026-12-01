export type MasterStoreRow = {
    code: string;
    name: string;
    branch_code: string;
    sub_area: string | null;
    brand: string | null;
    ownership_type: string | null;
    address: string | null;
    latitude: number | null;
    longitude: number | null;
    is_active: boolean;
    portal_updated_at: string | null;
    synced_at: string;
};

export type MasterStoreListItem = MasterStoreRow & {
    branch_name: string | null;
};

export type UpsertStoreInput = {
    code: string;
    name: string;
    branchCode: string;
    subArea?: string | null;
    brand?: string | null;
    ownershipType?: string | null;
    address?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    isActive: boolean;
    updatedAt?: string | null;
};

export type MasterStoreListFilter = {
    branchCode?: string;
    branchName?: string;
    search?: string;
    activeOnly?: boolean;
    excludeLawson?: boolean;
    limit?: number;
};

export type MasterStoreRepository = {
    upsertStores(stores: UpsertStoreInput[]): Promise<number>;
    countStores(): Promise<number>;
    findByCode(code: string): Promise<MasterStoreListItem | null>;
    findByCodes(codes: string[]): Promise<MasterStoreListItem[]>;
    listStores(filter?: MasterStoreListFilter): Promise<MasterStoreListItem[]>;
};

export type StoreCodeValidationResult = {
    valid: boolean;
    existsInMaster: boolean;
    isActive: boolean;
    masterSynced: boolean;
    store: MasterStoreListItem | null;
};

import { env } from "../../config/env";
import { masterBranchRepository } from "./master-branch.repository";
import { createMasterBranchService } from "./master-branch.service";
import { createMasterDataRouter } from "./master-data.controllers";
import { masterStoreRepository } from "./master-store.repository";
import { createMasterStoreService } from "./master-store.service";

export { createMasterDataRouter };

const getPortalConfig = async () => ({
    ssoApiUrl: env.SPARTA_SSO_API_URL.replace(/\/$/, ""),
    internalApiKey: env.SPARTA_INTERNAL_API_KEY
});

export const masterBranchService = createMasterBranchService({
    repository: masterBranchRepository,
    getPortalConfig
});

export const masterStoreService = createMasterStoreService({
    storeRepo: masterStoreRepository,
    syncStateRepo: masterBranchRepository,
    getPortalConfig
});

export const masterDataRouter = createMasterDataRouter(masterBranchService, masterStoreService);

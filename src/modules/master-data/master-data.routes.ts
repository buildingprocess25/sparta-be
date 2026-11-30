import { env } from "../../config/env";
import { masterBranchRepository } from "./master-branch.repository";
import { createMasterBranchService } from "./master-branch.service";
import { createMasterDataRouter } from "./master-data.controllers";

export { createMasterDataRouter };

export const masterBranchService = createMasterBranchService({
    repository: masterBranchRepository,
    getPortalConfig: async () => ({
        ssoApiUrl: env.SPARTA_SSO_API_URL.replace(/\/$/, ""),
        internalApiKey: env.SPARTA_INTERNAL_API_KEY
    })
});

export const masterDataRouter = createMasterDataRouter(masterBranchService);

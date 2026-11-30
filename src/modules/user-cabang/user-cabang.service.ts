import { masterBranchService } from "../master-data/master-data.routes";
import { userCabangRepository } from "./user-cabang.repository";
import { createUserCabangService } from "./user-cabang.service-factory";

export { createUserCabangService };

export const userCabangService = createUserCabangService({
    repository: userCabangRepository,
    resolveBranchCode: (cabang) => masterBranchService.resolveBranchCode(cabang).catch(() => null),
    getSsoConfig: async () => {
        const { env } = await import("../../config/env");
        return {
            ssoApiUrl: env.SPARTA_SSO_API_URL.replace(/\/$/, ""),
            internalApiKey: env.SPARTA_INTERNAL_API_KEY
        };
    }
});

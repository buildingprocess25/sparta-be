import { userCabangRepository } from "./user-cabang.repository";
import { createUserCabangService } from "./user-cabang.service-factory";

export { createUserCabangService };

export const userCabangService = createUserCabangService({
    repository: userCabangRepository,
    getSsoConfig: async () => {
        const { env } = await import("../../config/env");
        return {
            ssoApiUrl: env.SPARTA_SSO_API_URL.replace(/\/$/, ""),
            internalApiKey: env.SPARTA_INTERNAL_API_KEY
        };
    }
});

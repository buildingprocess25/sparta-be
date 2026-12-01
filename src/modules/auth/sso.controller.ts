import { env } from "../../config/env";
import { cleanUpBranchGroups } from "../toko/toko.service";
import { tokoRepository, type UserCabangRow as TokoUserCabangRow } from "../toko/toko.repository";
import { userBranchCoverageRepository } from "../user-branch-coverage/user-branch-coverage.repository";
import { userCabangRepository, type UserCabangRow } from "../user-cabang/user-cabang.repository";
import { masterBranchService } from "../master-data/master-data.routes";
import { authSessionService } from "./auth-session.service";
import { createSsoControllers } from "./sso.controllers";
import { createSsoService } from "./sso.service";

export { createSsoControllers };

const defaultSsoExchangeUrl =
    process.env.SSO_EXCHANGE_URL || `${env.SPARTA_SSO_API_URL.replace(/\/$/, "")}/v1/sso/exchange`;
const defaultFrontendUrl = process.env.FRONTEND_URL || env.FRONTEND_URL || "http://localhost:3001";

const defaultSsoService = createSsoService({
    ssoExchangeUrl: defaultSsoExchangeUrl,
    jwtSecret: env.SSO_JWT_SECRET,
    expectedInternalApiKey: env.SPARTA_INTERNAL_API_KEY,
    fetchFn: fetch,
    userRepo: userCabangRepository,
    findAlamatCabangByCabang: async (cabang) => {
        const fromMaster = await masterBranchService.resolveAddressForBranch({ cabang }).catch(() => null);
        if (fromMaster) return fromMaster;
        return tokoRepository.findAlamatCabangByCabang(cabang);
    },
    findCoveredBranchesByUserCabangId: (userCabangId) =>
        userBranchCoverageRepository.findCoveredBranchesByUserCabangId(userCabangId),
    createAuthSession: (input) => authSessionService.createForUser(input),
    cleanUpBranchGroups: (users: UserCabangRow[]) =>
        cleanUpBranchGroups(users as unknown as TokoUserCabangRow[]) as unknown as UserCabangRow[]
});

export const { ssoCallback, ssoResolve, ssoWebhookEmail } = createSsoControllers(
    defaultSsoService,
    defaultFrontendUrl
);

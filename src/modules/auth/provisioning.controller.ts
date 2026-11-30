import { env } from "../../config/env";
import { userCabangRepository } from "../user-cabang/user-cabang.repository";
import { authSessionService } from "./auth-session.service";
import { createProvisioningController } from "./provisioning.controllers";
import { createProvisioningService } from "./provisioning.service";

export { createProvisioningController };

const defaultProvisioningService = createProvisioningService({
    secret: env.SPARTA_PROVISIONING_SECRET,
    userRepo: userCabangRepository,
    revokeAllForEmails: (emails) => authSessionService.revokeAllForEmails(emails),
    syncSessionEmail: (oldEmails, newEmail) =>
        authSessionService.syncEmailForActiveSessions(oldEmails, newEmail)
});

export const spartaProvisioning = createProvisioningController(defaultProvisioningService);

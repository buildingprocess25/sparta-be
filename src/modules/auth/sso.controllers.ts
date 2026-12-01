import type { Request, Response } from "express";
import { asyncHandler } from "../../common/async-handler";
import type { createSsoService } from "./sso.service";

export function createSsoControllers(
    ssoService: ReturnType<typeof createSsoService>,
    frontendUrl: string
) {
    const cleanFrontendUrl = frontendUrl.replace(/\/$/, "");

    const ssoCallback = asyncHandler(async (req: Request, res: Response) => {
        const token = typeof req.query.token === "string" ? req.query.token : "";
        const result = await ssoService.handleCallbackToken(token);

        if (!result.ok) {
            res.redirect(`${cleanFrontendUrl}/auth?error=${result.errorCode}`);
            return;
        }

        res.redirect(`${cleanFrontendUrl}/auth?sso_payload=${result.ssoPayloadJwt}`);
    });

    const ssoResolve = asyncHandler(async (req: Request, res: Response) => {
        const { payload, cabang, user_cabang_id } = req.body ?? {};
        const data = await ssoService.resolveSsoPayload({
            payload,
            cabang,
            user_cabang_id
        });
        res.json({ status: "success", data });
    });

    const ssoWebhookEmail = asyncHandler(async (req: Request, res: Response) => {
        const internalKey = req.headers["x-sparta-internal-key"];
        const { spartaUserId, oldEmail, newEmail } = req.body ?? {};
        const data = await ssoService.handleEmailWebhook({
            internalKey,
            spartaUserId,
            oldEmail,
            newEmail
        });
        res.json({ status: "success", data });
    });

    return {
        ssoCallback,
        ssoResolve,
        ssoWebhookEmail
    };
}

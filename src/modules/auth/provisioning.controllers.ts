import type { Request, Response } from "express";
import { asyncHandler } from "../../common/async-handler";
import type { createProvisioningService } from "./provisioning.service";

export function createProvisioningController(
    provisioningService: ReturnType<typeof createProvisioningService>
) {
    return asyncHandler(async (req: Request, res: Response) => {
        const rawBody =
            (req as Request & { rawBody?: string }).rawBody
            ?? (typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {}));

        const result = await provisioningService.processEvent({
            rawBody,
            headers: req.headers,
            body: req.body
        });

        res.status(result.statusCode).json(result.body);
    });
}

import { Router, type Request, type Response } from "express";
import { AppError } from "../../common/app-error";
import { asyncHandler } from "../../common/async-handler";
import type { createMasterBranchService } from "./master-branch.service";

const canTriggerMasterSync = (roles: string[] = []): boolean =>
    roles.some((role) => {
        const upper = role.trim().toUpperCase();
        return upper.includes("SUPER HUMAN") || upper.includes("STORE & BRANCH CONTROLLING");
    });

export function createMasterDataRouter(service: ReturnType<typeof createMasterBranchService>) {
    const router = Router();

    router.get(
        "/branches",
        asyncHandler(async (req: Request, res: Response) => {
            const activeOnly = String(req.query.activeOnly ?? "").toLowerCase() === "true";
            const search = typeof req.query.search === "string" ? req.query.search : undefined;
            const data = await service.listBranches({ activeOnly, search });
            res.json({ status: "success", data });
        })
    );

    router.get(
        "/areas",
        asyncHandler(async (req: Request, res: Response) => {
            const activeOnly = String(req.query.activeOnly ?? "").toLowerCase() === "true";
            const data = await service.listAreas({ activeOnly });
            res.json({ status: "success", data });
        })
    );

    router.get(
        "/sync-status",
        asyncHandler(async (_req: Request, res: Response) => {
            const data = await service.getSyncStatus();
            res.json({ status: "success", data });
        })
    );

    router.post(
        "/sync-branches",
        asyncHandler(async (req: Request, res: Response) => {
            if (!canTriggerMasterSync(req.user?.roles)) {
                throw new AppError(
                    "Hanya Super Human atau Store & Branch Controlling yang dapat melakukan sinkronisasi cabang.",
                    403
                );
            }

            const fullSync = Boolean((req.body as Record<string, unknown> | undefined)?.fullSync);
            const data = await service.syncFromPortal({ fullSync });
            res.json({ status: "success", data });
        })
    );

    return router;
}

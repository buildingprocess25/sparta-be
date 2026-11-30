import { Router, type Request, type Response } from "express";
import { AppError } from "../../common/app-error";
import { asyncHandler } from "../../common/async-handler";
import type { createMasterBranchService } from "./master-branch.service";
import type { createMasterStoreService } from "./master-store.service";

const canTriggerMasterSync = (roles: string[] = []): boolean =>
    roles.some((role) => {
        const upper = role.trim().toUpperCase();
        return upper.includes("SUPER HUMAN") || upper.includes("STORE & BRANCH CONTROLLING");
    });

export function createMasterDataRouter(
    service: ReturnType<typeof createMasterBranchService>,
    storeService?: ReturnType<typeof createMasterStoreService>
) {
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
            const branchStatus = await service.getSyncStatus();
            const stores = storeService ? await storeService.getSyncStatus() : null;
            res.json({
                status: "success",
                data: {
                    ...branchStatus,
                    ...(storeService ? { stores } : {})
                }
            });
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

    if (storeService) {
        router.get(
            "/stores",
            asyncHandler(async (req: Request, res: Response) => {
                const branchCode = typeof req.query.branchCode === "string" ? req.query.branchCode : undefined;
                const branchName = typeof req.query.branchName === "string" ? req.query.branchName : undefined;
                const search = typeof req.query.search === "string" ? req.query.search : undefined;
                const activeOnly = String(req.query.activeOnly ?? "").toLowerCase() === "true";
                const rawLimit = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;
                const limit = rawLimit && Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined;

                const data = await storeService.listStores({
                    branchCode,
                    branchName,
                    search,
                    activeOnly,
                    limit
                });
                res.json({ status: "success", data });
            })
        );

        router.get(
            "/stores/:code/validate",
            asyncHandler(async (req: Request, res: Response) => {
                const data = await storeService.validateStoreCode(req.params.code);
                res.json({ status: "success", data });
            })
        );

        router.get(
            "/stores/:code",
            asyncHandler(async (req: Request, res: Response) => {
                const store = await storeService.getStoreByCode(req.params.code);
                if (!store) {
                    throw new AppError("Toko tidak ditemukan di Master Toko SPARTA.", 404);
                }
                res.json({ status: "success", data: store });
            })
        );

        router.post(
            "/sync-stores",
            asyncHandler(async (req: Request, res: Response) => {
                if (!canTriggerMasterSync(req.user?.roles)) {
                    throw new AppError(
                        "Hanya Super Human atau Store & Branch Controlling yang dapat melakukan sinkronisasi toko.",
                        403
                    );
                }

                const fullSync = Boolean((req.body as Record<string, unknown> | undefined)?.fullSync);
                const data = await storeService.syncFromPortal({ fullSync });
                res.json({ status: "success", data });
            })
        );
    }

    return router;
}

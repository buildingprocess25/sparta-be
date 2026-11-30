import { z } from "zod";

export const DC_USER_ROLE_OPTIONS = [
    "KONSULTAN SOIL INVESTIGATION",
    "KONSULTAN PERENCANA",
    "KONSULTAN PENGAWAS DC",
    "KONTRAKTOR DC",
    "DC BUILDING & DEVELOPMENT MANAGER",
    "DC BUILDING & DEVELOPMENT SPECIALIST",
    "DC DOCUMENT ADMIN",
    "BUILDING & DEVELOPMENT GENERAL MANAGER",
    "LOCATION & DEVELOPMENT GENERAL MANAGER",
    "PROPERTY DEVELOPMENT DIRECTOR",
    "BUILDING & MAINTENANCE SUPER HUMAN"
] as const;

export type UserCabangRow = {
    id: number;
    cabang: string;
    nama_lengkap: string | null;
    jabatan: string | null;
    email_sat: string;
    nama_pt: string | null;
    sparta_user_id?: string | null;
    employee_id?: string | null;
    branch_code?: string | null;
    is_active?: boolean;
    last_provisioned_at?: string | null;
    last_login_at?: string | null;
    coverage?: string[];
};

export const createUserCabangSchema = z.object({
    cabang: z.string().trim().min(1),
    email_sat: z.string().trim().email(),
    nama_lengkap: z.string().trim().min(1).optional(),
    jabatan: z.string().trim().min(1).optional(),
    nama_pt: z.string().trim().min(1).optional(),
    employee_id: z.string().trim().min(1).nullable().optional(),
    workspace: z.enum(["store", "dc"]).optional()
});

export const updateUserCabangSchema = z.object({
    cabang: z.string().trim().min(1).optional(),
    email_sat: z.string().trim().email().optional(),
    nama_lengkap: z.string().trim().min(1).nullable().optional(),
    jabatan: z.string().trim().min(1).nullable().optional(),
    nama_pt: z.string().trim().min(1).nullable().optional(),
    employee_id: z.string().trim().min(1).nullable().optional(),
    workspace: z.enum(["store", "dc"]).optional()
}).refine((payload) => Object.keys(payload).length > 0, {
    message: "Minimal satu field harus diisi"
});

export const listUserCabangQuerySchema = z.object({
    search: z.string().trim().min(1).optional(),
    cabang: z.string().trim().min(1).optional(),
    email_sat: z.string().trim().email().optional(),
    jabatan: z.string().trim().min(1).optional(),
    nama_pt: z.string().trim().min(1).optional(),
    include_branch_scope: z.coerce.boolean().optional(),
    workspace: z.enum(["store", "dc"]).optional()
});

export const userCabangIdParamSchema = z.object({
    id: z.coerce.number().int().positive()
});

export type CreateUserCabangInput = z.infer<typeof createUserCabangSchema>;
export type UpdateUserCabangInput = z.infer<typeof updateUserCabangSchema>;
export type ListUserCabangQueryInput = z.infer<typeof listUserCabangQuerySchema>;

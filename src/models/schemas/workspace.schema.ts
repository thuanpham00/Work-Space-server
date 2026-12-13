import { z } from 'zod'

export const inviteUserBodySchema = z.object({
  userId: z.coerce.bigint().positive()
})

export type InviteUserBody = z.infer<typeof inviteUserBodySchema>

export const createInviteLinkSchema = z.object({
  ttlSeconds: z.number().int().positive().nullable().optional()
})

export type CreateInviteLinkBody = z.infer<typeof createInviteLinkSchema>

export const createWorkspaceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Tên workspace không được để trống')
    .max(255, 'Tên workspace không được quá 255 ký tự'),
  description: z.string().trim().max(2000, 'Mô tả không được quá 2000 ký tự').optional().nullable(),
  // URL R2 trả về từ `POST /workspaces/avatar` (upload trước khi tạo workspace)
  avatar: z.string().trim().max(500, 'Avatar không được quá 500 ký tự').optional().nullable(),
  policy: z.enum(['OWNER_ONLY', 'ALL_MEMBERS']).optional(),
  // Tên chủ đề (CategoryChannel) đầu tiên; bỏ trống → server dùng "Chung"
  categoryName: z.string().trim().max(100, 'Tên chủ đề không được quá 100 ký tự').optional().nullable(),
  // Kênh mẫu (tuỳ chọn) tạo trong chủ đề trên; null/undefined → không tạo kênh
  channel: z
    .object({
      name: z
        .string()
        .trim()
        .min(1, 'Tên channel không được để trống')
        .max(100, 'Tên channel không được quá 100 ký tự'),
      description: z.string().trim().max(500, 'Mô tả không được quá 500 ký tự').optional().nullable(),
      type: z.enum(['TEXT', 'VOICE']),
      isPrivate: z.boolean().optional().default(false)
    })
    .optional()
    .nullable()
})

export type CreateWorkspaceBody = z.infer<typeof createWorkspaceSchema>

export const updateWorkspaceSchema = z.object({
  name: z.string().min(1, 'Tên workspace không được để trống').max(255).optional(),
  description: z.string().max(2000, 'Mô tả không được quá 2000 ký tự').optional().nullable(),
  avatar: z.string().max(500, 'Avatar không được quá 500 ký tự').optional().or(z.literal('')).nullable(),
  policy: z.enum(['OWNER_ONLY', 'ALL_MEMBERS']).optional()
})

export type UpdateWorkspaceBody = z.infer<typeof updateWorkspaceSchema>

export const workspaceMembersQuerySchema = z.object({
  search: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20)
})

export type WorkspaceMembersQuery = z.infer<typeof workspaceMembersQuerySchema>

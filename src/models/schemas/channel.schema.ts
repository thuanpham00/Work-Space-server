import { z } from 'zod'

export const createChannelSchema = z.object({
  categoryId: z.string().min(1, 'ID category không được để trống'),
  name: z.string().trim().min(1, 'Tên channel không được để trống').max(100, 'Tên channel không được quá 100 ký tự'),
  type: z.string().min(1, 'Type không được để trống'),
  description: z.string().trim().max(500, 'Mô tả không được quá 500 ký tự').optional().nullable(),
  isPrivate: z.boolean().optional().default(false)
})

export type CreateChannelBody = z.infer<typeof createChannelSchema>

export const updateChannelSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Tên channel không được để trống')
      .max(100, 'Tên channel không được quá 100 ký tự')
      .optional(),
    description: z.string().trim().max(500, 'Mô tả không được quá 500 ký tự').optional().nullable(),
    categoryId: z.string().min(1, 'ID category không được để trống').optional(),
    isPrivate: z.boolean().optional()
  })
  .strict()

export type UpdateChannelBody = z.infer<typeof updateChannelSchema>

export const updateChannelConfigSchema = z.object({
  backgroundUrl: z.string().optional(),
  accent: z.string().optional()
})

export const updateChannelNicknameSchema = z.object({
  nickname: z.object({
    userId: z.string().min(1, 'ID user không được để trống'),
    nickname: z.string().trim().min(1, 'Nickname không được để trống').max(100, 'Nickname không được quá 100 ký tự')
  })
})

export type UpdateChannelConfigBody = z.infer<typeof updateChannelConfigSchema>
export type UpdateChannelNicknameBody = z.infer<typeof updateChannelNicknameSchema>
export type ChannelNicknameBody = z.infer<typeof updateChannelNicknameSchema>['nickname']

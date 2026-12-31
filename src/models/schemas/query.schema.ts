import { z } from 'zod'

export const queryBase = z.object({
  page: z.string().default('1'),
  limit: z.string().default('10')
})

export type QueryBase = z.infer<typeof queryBase>

export const queryAttachment = queryBase.extend({
  type: z.string()
})

export type QueryAttachment = z.infer<typeof queryAttachment>

export const querySearch = queryBase.extend({
  search: z.string().optional()
})

export type QuerySearch = z.infer<typeof querySearch>

/** Tìm tin nhắn trong 1 channel: bắt buộc `search`, trả về toàn bộ kết quả (không phân trang). */
export const searchMessageQuery = z.object({
  search: z.string().trim().min(1, 'Từ khóa tìm kiếm không được để trống').max(100, 'Từ khóa tìm kiếm tối đa 100 ký tự')
})

export type SearchMessageQuery = z.infer<typeof searchMessageQuery>

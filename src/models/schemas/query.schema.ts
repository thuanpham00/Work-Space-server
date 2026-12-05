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

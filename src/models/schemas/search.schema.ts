import { z } from 'zod'

export const searchQuerySchema = z.object({
  search: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  type: z.enum(['all', 'users', 'channels']).optional()
})

export type SearchQuery = z.infer<typeof searchQuerySchema>

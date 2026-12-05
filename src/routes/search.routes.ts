import { Router } from 'express'
import { getSearchController } from '~/controllers/search.controller'
import { accessTokenValidator } from '~/middlewares/auth.middlewares'
import { asyncHandler, validateQuery } from '~/middlewares/errorHandler.middlewares'
import { searchQuerySchema } from '~/models/schemas/search.schema'

const router = Router()

// lấy ds tất cả user dựa trên search
router.get('/', accessTokenValidator, validateQuery(searchQuerySchema), asyncHandler(getSearchController))

export default router

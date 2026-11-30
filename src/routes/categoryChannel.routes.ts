import { Router } from 'express'
import {
  createCategoryChannelController,
  deleteCategoryChannelController,
  getCategoriesByWorkspaceController,
  updateCategoryChannelController
} from '~/controllers/categoryChannel.controller'
import { accessTokenValidator } from '~/middlewares/auth.middlewares'
import { checkActiveMembershipValidator, workspaceOwnerValidator } from '~/middlewares/workspace.middlewares'
import { asyncHandler, validate, validateParams } from '~/middlewares/errorHandler.middlewares'
import {
  createCategoryChannelSchema,
  deleteCategoryChannelSchema,
  categoryChannelIdSchema,
  workspaceIdSchema,
  updateCategoryChannelSchema as updateCategoryChannelSchemaAlias
} from '../models/schemas/categoryChannel.schema'
const router = Router()

// lấy danh sách category của workspace, không gồm channel
router.get(
  '/:workspaceId',
  accessTokenValidator,
  validateParams(workspaceIdSchema),
  checkActiveMembershipValidator,
  asyncHandler(getCategoriesByWorkspaceController)
)

// tạo category mới trong workspace
router.post(
  '/',
  accessTokenValidator,
  validate(createCategoryChannelSchema),
  workspaceOwnerValidator,
  asyncHandler(createCategoryChannelController)
)

// cập nhật category trong workspace
router.put(
  '/:categoryId',
  accessTokenValidator,
  validateParams(categoryChannelIdSchema),
  validate(updateCategoryChannelSchemaAlias),
  workspaceOwnerValidator,
  asyncHandler(updateCategoryChannelController)
)

// xóa category trong workspace
router.delete(
  '/:categoryId',
  accessTokenValidator,
  validateParams(categoryChannelIdSchema),
  validate(deleteCategoryChannelSchema),
  workspaceOwnerValidator,
  asyncHandler(deleteCategoryChannelController)
)

export default router

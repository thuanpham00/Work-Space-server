import { Router } from 'express'
import {
  closeWorkspaceController,
  createWorkspaceController,
  getWorkspaceDetailController,
  getWorkspaceMembersTreeController,
  getWorkspaceUserController,
  updateWorkspaceController,
  uploadWorkspaceAvatarController,
  uploadWorkspaceAvatarDraftController
} from '~/controllers/workspace.controller'
import { accessTokenValidator } from '~/middlewares/auth.middlewares'
import { asyncHandler, validate, validateParams } from '~/middlewares/errorHandler.middlewares'
import { checkActiveMembershipValidator, workspaceOwnerValidator } from '~/middlewares/workspace.middlewares'
import { uploadMiddleware } from '~/middlewares/upload.middlewares'
import { createWorkspaceSchema, updateWorkspaceSchema } from '~/models/schemas/workspace.schema'
import { workspaceIdParamSchema } from '~/models/schemas/user.schemas'
import categoryChannelRoutes from '~/routes/categoryChannel.routes'

const router = Router()

// lấy thông tin workspace của user hiện tại (workspace của user và workspace mà user là thành viên)
router.get('/', accessTokenValidator, asyncHandler(getWorkspaceUserController))

// tạo workspace mới (kèm chủ đề + kênh mẫu tuỳ chọn) — owner là user đang đăng nhập
router.post('/', accessTokenValidator, validate(createWorkspaceSchema), asyncHandler(createWorkspaceController))

// upload ảnh đại diện TRƯỚC khi tạo workspace (chưa có workspaceId)
router.post('/avatar', accessTokenValidator, uploadMiddleware(), asyncHandler(uploadWorkspaceAvatarDraftController))

// lấy thông tin workspace của user hiện tại gồm ds channel của workspace (yêu cầu user là ACTIVE member)
router.get(
  '/:workspaceId',
  accessTokenValidator,
  validateParams(workspaceIdParamSchema),
  checkActiveMembershipValidator,
  asyncHandler(getWorkspaceDetailController)
)

// lấy cây thành viên theo kênh của workspace (categories → channels → members)
// CHỈ owner workspace được xem (toàn bộ channel, kể cả private)
router.get(
  '/:workspaceId/members-tree',
  accessTokenValidator,
  validateParams(workspaceIdParamSchema),
  workspaceOwnerValidator,
  asyncHandler(getWorkspaceMembersTreeController)
)

// owner workspace cập nhật thông tin workspace (tên, mô tả, avatar, chính sách tạo kênh)
router.patch(
  '/:workspaceId',
  accessTokenValidator,
  validateParams(workspaceIdParamSchema),
  workspaceOwnerValidator,
  validate(updateWorkspaceSchema),
  asyncHandler(updateWorkspaceController)
)

// upload ảnh đại diện workspace
router.post(
  '/:workspaceId/upload',
  accessTokenValidator,
  validateParams(workspaceIdParamSchema),
  workspaceOwnerValidator,
  uploadMiddleware(),
  asyncHandler(uploadWorkspaceAvatarController)
)

// Đóng workspace (soft delete) - chỉ OWNER workspace.
router.delete(
  '/:workspaceId',
  accessTokenValidator,
  validateParams(workspaceIdParamSchema),
  workspaceOwnerValidator,
  asyncHandler(closeWorkspaceController)
)

// CRUD category của workspace
router.use('/categories', categoryChannelRoutes)

export default router

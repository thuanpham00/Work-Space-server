import { Router } from 'express'
import {
  getWorkspaceDetailController,
  getWorkspaceUserController,
  updateChannelCreationPolicyController
} from '~/controllers/workspace.controller'
import { accessTokenValidator } from '~/middlewares/auth.middlewares'
import { asyncHandler, validate } from '~/middlewares/errorHandler.middlewares'
import { checkActiveMembershipValidator, workspaceOwnerValidator } from '~/middlewares/workspace.middlewares'
import { updateChannelCreationPolicySchema } from '~/models/schemas/workspace.schema'
import categoryChannelRoutes from '~/routes/categoryChannel.routes'

const router = Router()

// lấy thông tin workspace của user hiện tại (workspace của user và workspace mà user là thành viên)
router.get('/', accessTokenValidator, asyncHandler(getWorkspaceUserController))

// lấy thông tin workspace của user hiện tại gồm ds channel của workspace (yêu cầu user là ACTIVE member)
router.get(
  '/:workspaceId',
  accessTokenValidator,
  checkActiveMembershipValidator,
  asyncHandler(getWorkspaceDetailController)
)

// owner workspace đổi chính sách tạo channel
router.patch(
  '/:workspaceId/channel-creation-policy',
  accessTokenValidator,
  workspaceOwnerValidator,
  validate(updateChannelCreationPolicySchema),
  asyncHandler(updateChannelCreationPolicyController)
)

// CRUD category của workspace
router.use('/categories', categoryChannelRoutes)

export default router

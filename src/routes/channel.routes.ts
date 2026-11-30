import { Router } from 'express'
import {
  acceptInviteController,
  approveJoinRequestController,
  cancelJoinRequestController,
  createChannelController,
  createInviteLinkController,
  getActiveInviteLinkController,
  getChannelAttachmentsController,
  getChannelDetailController,
  getChannelMessagesController,
  getChannelRequestsController,
  getChannelStatusController,
  getFriendsToInviteController,
  getUnreadChannelController,
  inviteUserToChannelController,
  rejectInviteController,
  rejectJoinRequestController,
  requestJoinChannelController,
  revokeInviteController,
  revokeInviteLinkController,
  updateChannelController,
  updateChannelMemberRoleController,
  updateChannelNicknameController,
  updateChannelSettingsController,
  uploadFileMessageController
} from '~/controllers/channel.controller'
import { accessTokenValidator } from '~/middlewares/auth.middlewares'
import { asyncHandler, validate, validateParams, validateQuery } from '~/middlewares/errorHandler.middlewares'
import { queryBase } from '~/models/schemas/query.schema'
import {
  channelIdAndUserIdParamSchema,
  channelIdSchema,
  inviteUserBodySchema,
  updateChannelMemberRoleSchema
} from '~/models/schemas/user.schemas'
import {
  createChannelSchema,
  updateChannelConfigSchema,
  updateChannelNicknameSchema,
  updateChannelSchema
} from '../models/schemas/channel.schema'
import { createInviteLinkSchema } from '~/models/schemas/workspace.schema'
import { uploadMessageMiddleware } from '~/middlewares/upload.middlewares'
import {
  canApproveRequestsValidator,
  canCreateChannelValidator,
  canManageMembersValidator,
  channelMemberValidator,
  channelOwnerValidator,
  checkChannelExistAndUserIsMember,
  checkChannelExistOnly
} from '~/middlewares/channel.middlewares'
const router = Router()

// lấy trạng thái unread của bạn bè đối với userId
router.get('/unread', accessTokenValidator, asyncHandler(getUnreadChannelController))

// lấy chi tiết channel dựa trên channelId
router.get(
  '/:channelId',
  accessTokenValidator,
  validateParams(channelIdSchema),
  checkChannelExistAndUserIsMember,
  asyncHandler(getChannelDetailController)
)

// lấy tin nhắn của phòng chat dựa trên channelId
router.get(
  '/:channelId/messages',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validateQuery(queryBase),
  checkChannelExistAndUserIsMember,
  asyncHandler(getChannelMessagesController)
)

// lấy thông tin channel + trạng thái ChannelMember của user hiện tại (chỉ yêu cầu đăng nhập)
router.get(
  '/:channelId/status',
  accessTokenValidator,
  validateParams(channelIdSchema),
  checkChannelExistOnly,
  asyncHandler(getChannelStatusController)
)

// lấy tin nhắn của phòng chat dựa trên channelId
router.get(
  '/:channelId/attachments',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validateQuery(queryBase),
  checkChannelExistAndUserIsMember,
  asyncHandler(getChannelAttachmentsController)
)

// Lấy danh sách lời mời + yêu cầu tham gia channel (chỉ OWNER/ADMIN của channel)
router.get(
  '/:channelId/requests',
  accessTokenValidator,
  validateParams(channelIdSchema),
  channelMemberValidator,
  canApproveRequestsValidator,
  asyncHandler(getChannelRequestsController)
)

// lấy danh sách bạn bè để mời vào channel (đã loại trừ member hiện tại)
// MEMBER được phép trên kênh public, OWNER/ADMIN được phép trên mọi kênh
router.get(
  '/:channelId/invite-friends',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validateQuery(queryBase),
  channelMemberValidator,
  canManageMembersValidator,
  asyncHandler(getFriendsToInviteController)
)

// GET link ACTIVE hiện tại
// MEMBER được phép trên kênh public, OWNER/ADMIN được phép trên mọi kênh
router.get(
  '/:channelId/link',
  accessTokenValidator,
  validateParams(channelIdSchema),
  channelMemberValidator,
  canManageMembersValidator,
  asyncHandler(getActiveInviteLinkController)
)

// tạo channel (quyền theo ChannelCreationPolicy của workspace)
router.post(
  '/',
  accessTokenValidator,
  validate(createChannelSchema),
  canCreateChannelValidator,
  asyncHandler(createChannelController)
)

// cập nhật channel (không cho update type)
router.patch(
  '/:channelId',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validate(updateChannelSchema),
  asyncHandler(updateChannelController)
)

// upload ảnh
router.post('/:id/upload', accessTokenValidator, uploadMessageMiddleware(), asyncHandler(uploadFileMessageController))

router.patch(
  '/:channelId/settings',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validate(updateChannelConfigSchema),
  asyncHandler(updateChannelSettingsController)
)

router.patch(
  '/:channelId/nicknames',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validate(updateChannelNicknameSchema),
  asyncHandler(updateChannelNicknameController)
)

// Tạo link mới
// MEMBER được phép trên kênh public, OWNER/ADMIN được phép trên mọi kênh
router.post(
  '/:channelId/link',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validate(createInviteLinkSchema),
  channelMemberValidator,
  canManageMembersValidator,
  asyncHandler(createInviteLinkController)
)

// Thu hồi link
// MEMBER được phép trên kênh public, OWNER/ADMIN được phép trên mọi kênh
router.patch(
  '/:channelId/link/:code/revoke',
  accessTokenValidator,
  validateParams(channelIdSchema),
  channelMemberValidator,
  canManageMembersValidator,
  asyncHandler(revokeInviteLinkController)
)

// User tự gửi yêu cầu xin vào channel (channel public, không yêu cầu member)
router.post(
  '/:channelId/request-join',
  accessTokenValidator,
  validateParams(channelIdSchema),
  checkChannelExistOnly,
  asyncHandler(requestJoinChannelController)
)

// User hủy yêu cầu xin vào channel đã gửi trước đó
router.delete(
  '/:channelId/request-join',
  accessTokenValidator,
  validateParams(channelIdSchema),
  checkChannelExistOnly,
  asyncHandler(cancelJoinRequestController)
)

// Gửi lời mời vào channel
// MEMBER được phép trên kênh public, OWNER/ADMIN được phép trên mọi kênh
router.post(
  '/:channelId/invite',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validate(inviteUserBodySchema),
  channelMemberValidator,
  canManageMembersValidator,
  asyncHandler(inviteUserToChannelController)
)

// Thu hồi lời mời đã gửi
// MEMBER được phép trên kênh public, OWNER/ADMIN được phép trên mọi kênh
router.delete(
  '/:channelId/invites/:userId',
  accessTokenValidator,
  validateParams(channelIdAndUserIdParamSchema),
  channelMemberValidator,
  canManageMembersValidator,
  asyncHandler(revokeInviteController)
)

// User chấp nhận lời mời vào channel (PENDING_INVITE -> ACTIVE)
router.post(
  '/:channelId/accept-invite',
  accessTokenValidator,
  validateParams(channelIdSchema),
  checkChannelExistOnly,
  asyncHandler(acceptInviteController)
)

// User từ chối lời mời vào channel (PENDING_INVITE -> LEFT)
router.post(
  '/:channelId/reject-invite',
  accessTokenValidator,
  validateParams(channelIdSchema),
  checkChannelExistOnly,
  asyncHandler(rejectInviteController)
)

// Admin duyệt yêu cầu join (PENDING_REQUEST -> ACTIVE)
router.post(
  '/:channelId/requests/:userId/approve',
  accessTokenValidator,
  validateParams(channelIdAndUserIdParamSchema),
  channelMemberValidator,
  canApproveRequestsValidator,
  asyncHandler(approveJoinRequestController)
)

// Admin từ chối yêu cầu join (PENDING_REQUEST -> LEFT)
router.post(
  '/:channelId/requests/:userId/reject',
  accessTokenValidator,
  validateParams(channelIdAndUserIdParamSchema),
  channelMemberValidator,
  canApproveRequestsValidator,
  asyncHandler(rejectJoinRequestController)
)

// Channel OWNER cấp/hạ quyền ADMIN cho member
router.patch(
  '/:channelId/members/:userId/role',
  accessTokenValidator,
  validateParams(channelIdAndUserIdParamSchema),
  channelMemberValidator,
  channelOwnerValidator,
  validate(updateChannelMemberRoleSchema),
  asyncHandler(updateChannelMemberRoleController)
)

export default router

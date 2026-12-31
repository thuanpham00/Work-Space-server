import { Router } from 'express'
import {
  acceptInviteController,
  acceptDMRequestController,
  addReactionController,
  declineDMRequestController,
  getDMRequestCountController,
  getDMRequestDetailController,
  getDMRequestsController,
  approveJoinRequestController,
  cancelJoinRequestController,
  clearConversationController,
  closeChannelController,
  createChannelController,
  createInviteLinkController,
  editMessageController,
  getActiveInviteLinkController,
  getChannelAttachmentsController,
  getChannelDetailController,
  getChannelMessagesController,
  getChannelRequestsController,
  getChannelStatusController,
  getFriendsToInviteController,
  getForwardTargetsController,
  getOrCreateDMController,
  getPinnedMessagesController,
  getUnreadChannelController,
  inviteUserToChannelController,
  kickChannelMemberController,
  leaveChannelController,
  pinMessageController,
  rejectInviteController,
  recallMessageController,
  removeReactionController,
  rejectJoinRequestController,
  requestJoinChannelController,
  revokeInviteController,
  revokeInviteLinkController,
  searchChannelMessagesController,
  unpinMessageController,
  updateChannelController,
  updateChannelMemberRoleController,
  updateChannelNicknameController,
  updateChannelSettingsController,
  uploadFileMessageController
} from '~/controllers/channel.controller'
import { accessTokenValidator } from '~/middlewares/auth.middlewares'
import { asyncHandler, validate, validateParams, validateQuery } from '~/middlewares/errorHandler.middlewares'
import { queryAttachment, queryBase, querySearch, searchMessageQuery } from '~/models/schemas/query.schema'
import {
  channelIdAndCodeParamSchema,
  channelIdAndMessageIdParamSchema,
  channelIdAndUserIdParamSchema,
  channelIdSchema,
  channelUploadIdSchema,
  editMessageSchema,
  inviteUserBodySchema,
  pinMessageSchema,
  reactionBodySchema,
  reactionQuerySchema,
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
  canCreateChannelValidator,
  canManageMembersValidator,
  channelMemberValidator,
  channelOwnerValidator,
  checkChannelExistAndUserIsMember,
  checkChannelExistOnly,
  checkChannelUploadAccess,
  publicChannelOnlyValidator,
  requireChannelAdmin
} from '~/middlewares/channel.middlewares'
const router = Router()

// lấy trạng thái unread của bạn bè đối với userId
router.get('/unread', accessTokenValidator, asyncHandler(getUnreadChannelController))

// danh sách đích chuyển tiếp tin nhắn (bạn bè + channel đã join) - đặt trước /:channelId
router.get('/forward-targets', accessTokenValidator, asyncHandler(getForwardTargetsController))

// lấy / tạo DM channel với 1 người dùng (idempotent, dùng cho chuyển tiếp)
router.post('/dm', accessTokenValidator, asyncHandler(getOrCreateDMController))

// lấy số tin nhắn chờ (đặt trước /:channelId)
router.get('/requests/count', accessTokenValidator, asyncHandler(getDMRequestCountController))

// lấy danh sách tin nhắn chờ (đặt trước /:channelId)
router.get('/requests', accessTokenValidator, asyncHandler(getDMRequestsController))

// chi tiết 1 tin nhắn chờ
router.get(
  '/:channelId/request',
  accessTokenValidator,
  validateParams(channelIdSchema),
  asyncHandler(getDMRequestDetailController)
)

// chấp nhận tin nhắn chờ (PENDING -> ACCEPTED), không tự kết bạn
router.post(
  '/:channelId/request/accept',
  accessTokenValidator,
  validateParams(channelIdSchema),
  asyncHandler(acceptDMRequestController)
)

// từ chối tin nhắn chờ (PENDING -> DECLINED)
router.post(
  '/:channelId/request/decline',
  accessTokenValidator,
  validateParams(channelIdSchema),
  asyncHandler(declineDMRequestController)
)

// lấy chi tiết channel dựa trên channelId
router.get(
  '/:channelId',
  accessTokenValidator,
  validateParams(channelIdSchema),
  checkChannelExistAndUserIsMember,
  asyncHandler(getChannelDetailController)
)

// tìm tin nhắn trong channel theo nội dung (phải đặt trước /:channelId/messages để không bị nuốt path)
router.get(
  '/:channelId/messages/search',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validateQuery(searchMessageQuery),
  checkChannelExistAndUserIsMember,
  asyncHandler(searchChannelMessagesController)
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

// xóa cuộc trò chuyện phía mình (kiểu WhatsApp): chỉ ẩn với user gọi API, DM channel
router.delete(
  '/:channelId/messages',
  accessTokenValidator,
  validateParams(channelIdSchema),
  checkChannelExistAndUserIsMember,
  asyncHandler(clearConversationController)
)

// lấy thông tin channel + trạng thái ChannelMember của user hiện tại (chỉ yêu cầu đăng nhập)
router.get(
  '/:channelId/status',
  accessTokenValidator,
  validateParams(channelIdSchema),
  checkChannelExistOnly,
  asyncHandler(getChannelStatusController)
)

// lấy danh sách tin nhắn đã ghim của channel (thứ tự: pinnedAt DESC)
router.get(
  '/:channelId/pins',
  accessTokenValidator,
  validateParams(channelIdSchema),
  channelMemberValidator,
  asyncHandler(getPinnedMessagesController)
)

// ghim tin nhắn vào channel (mọi MEMBER đều ghim được, kể cả channel DM)
router.post(
  '/:channelId/pins',
  accessTokenValidator,
  validateParams(channelIdSchema),
  channelMemberValidator,
  validate(pinMessageSchema),
  asyncHandler(pinMessageController)
)

// bỏ ghim tin nhắn khỏi channel (ai cũng bỏ ghim được)
router.delete(
  '/:channelId/pins/:messageId',
  accessTokenValidator,
  validateParams(channelIdAndMessageIdParamSchema),
  channelMemberValidator,
  asyncHandler(unpinMessageController)
)

// thu hồi tin nhắn của chính mình (soft delete, chỉ sender được thu hồi)
router.delete(
  '/:channelId/messages/:messageId',
  accessTokenValidator,
  validateParams(channelIdAndMessageIdParamSchema),
  channelMemberValidator,
  asyncHandler(recallMessageController)
)

// chỉnh sửa tin nhắn của chính mình (chỉ sender được sửa)
router.patch(
  '/:channelId/messages/:messageId',
  accessTokenValidator,
  validateParams(channelIdAndMessageIdParamSchema),
  channelMemberValidator,
  validate(editMessageSchema),
  asyncHandler(editMessageController)
)

// thả cảm xúc lên 1 tin nhắn (mọi MEMBER đều thả được, kể cả channel DM)
router.post(
  '/:channelId/messages/:messageId/reactions',
  accessTokenValidator,
  validateParams(channelIdAndMessageIdParamSchema),
  channelMemberValidator,
  validate(reactionBodySchema),
  asyncHandler(addReactionController)
)

// gỡ cảm xúc khỏi 1 tin nhắn (chỉ gỡ được cảm xúc của chính mình)
// emoji truyền qua query `?unified=...` vì DELETE body không được mọi proxy giữ lại
router.delete(
  '/:channelId/messages/:messageId/reactions',
  accessTokenValidator,
  validateParams(channelIdAndMessageIdParamSchema),
  validateQuery(reactionQuerySchema),
  channelMemberValidator,
  asyncHandler(removeReactionController)
)

// lấy danh sách attachments của channel
router.get(
  '/:channelId/attachments',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validateQuery(queryAttachment),
  checkChannelExistAndUserIsMember,
  asyncHandler(getChannelAttachmentsController)
)

// lấy danh sách lời mời + yêu cầu tham gia channel (chỉ OWNER/ADMIN)
router.get(
  '/:channelId/requests',
  accessTokenValidator,
  validateParams(channelIdSchema),
  channelMemberValidator,
  requireChannelAdmin,
  asyncHandler(getChannelRequestsController)
)

// lấy danh sách bạn bè để mời vào channel (đã loại trừ member hiện tại)
// MEMBER được phép trên kênh public, OWNER/ADMIN được phép trên mọi kênh
router.get(
  '/:channelId/invite-friends',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validateQuery(querySearch),
  channelMemberValidator,
  canManageMembersValidator,
  asyncHandler(getFriendsToInviteController)
)

// lấy link mời ACTIVE hiện tại (chỉ kênh public; MEMBER xem được, OWNER/ADMIN xem trên mọi kênh)
router.get(
  '/:channelId/link',
  accessTokenValidator,
  validateParams(channelIdSchema),
  channelMemberValidator,
  canManageMembersValidator,
  publicChannelOnlyValidator,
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

// cập nhật thông tin channel (không cho update type, chỉ OWNER/ADMIN)
router.patch(
  '/:channelId',
  accessTokenValidator,
  validateParams(channelIdSchema),
  channelMemberValidator,
  requireChannelAdmin,
  validate(updateChannelSchema),
  asyncHandler(updateChannelController)
)

// upload file tin nhắn
router.post(
  '/:id/upload',
  accessTokenValidator,
  validateParams(channelUploadIdSchema),
  checkChannelUploadAccess,
  uploadMessageMiddleware(),
  asyncHandler(uploadFileMessageController)
)

// cập nhật theme/nền của channel (tuỳ chỉnh cá nhân, mọi thành viên đều set được)
router.patch(
  '/:channelId/settings',
  accessTokenValidator,
  validateParams(channelIdSchema),
  channelMemberValidator,
  validate(updateChannelConfigSchema),
  asyncHandler(updateChannelSettingsController)
)

// cập nhật biệt danh thành viên (tuỳ chỉnh cá nhân, mọi thành viên đều đặt được)
router.patch(
  '/:channelId/nicknames',
  accessTokenValidator,
  validateParams(channelIdSchema),
  channelMemberValidator,
  validate(updateChannelNicknameSchema),
  asyncHandler(updateChannelNicknameController)
)

// tạo link mời mới (chỉ OWNER/ADMIN, chỉ kênh public)
router.post(
  '/:channelId/link',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validate(createInviteLinkSchema),
  channelMemberValidator,
  requireChannelAdmin,
  publicChannelOnlyValidator,
  asyncHandler(createInviteLinkController)
)

// thu hồi link mời (chỉ OWNER/ADMIN, chỉ kênh public)
router.patch(
  '/:channelId/link/:code/revoke',
  accessTokenValidator,
  validateParams(channelIdAndCodeParamSchema),
  channelMemberValidator,
  requireChannelAdmin,
  publicChannelOnlyValidator,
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

// gửi lời mời vào channel (MEMBER trên kênh public, OWNER/ADMIN trên mọi kênh)
router.post(
  '/:channelId/invite',
  accessTokenValidator,
  validateParams(channelIdSchema),
  validate(inviteUserBodySchema),
  channelMemberValidator,
  canManageMembersValidator,
  asyncHandler(inviteUserToChannelController)
)

// thu hồi lời mời đã gửi (MEMBER trên kênh public, OWNER/ADMIN trên mọi kênh)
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
  requireChannelAdmin,
  asyncHandler(approveJoinRequestController)
)

// Admin từ chối yêu cầu join (PENDING_REQUEST -> LEFT)
router.post(
  '/:channelId/requests/:userId/reject',
  accessTokenValidator,
  validateParams(channelIdAndUserIdParamSchema),
  channelMemberValidator,
  requireChannelAdmin,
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

// Tự rời khỏi channel (ADMIN/MEMBER; OWNER phải xóa kênh)
// Phải khai báo TRƯỚC '/:channelId/members/:userId' để 'me' không bị parse thành userId.
router.delete(
  '/:channelId/members/me',
  accessTokenValidator,
  validateParams(channelIdSchema),
  channelMemberValidator,
  asyncHandler(leaveChannelController)
)

// Đóng kênh (soft delete) - chỉ channel OWNER, kiểm tra role trong service.
router.delete(
  '/:channelId',
  accessTokenValidator,
  validateParams(channelIdSchema),
  channelMemberValidator,
  asyncHandler(closeChannelController)
)

// Channel OWNER/ADMIN kick thành viên (OWNER: ADMIN/MEMBER, ADMIN: MEMBER)
router.delete(
  '/:channelId/members/:userId',
  accessTokenValidator,
  validateParams(channelIdAndUserIdParamSchema),
  channelMemberValidator,
  requireChannelAdmin,
  asyncHandler(kickChannelMemberController)
)

export default router

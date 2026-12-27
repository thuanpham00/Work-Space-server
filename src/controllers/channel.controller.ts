/* eslint-disable @typescript-eslint/no-explicit-any */
import { Response } from 'express'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import { ChannelMemberRole } from '~/constants/enum'
import { getUploadedFile } from '~/middlewares/upload.middlewares'
import { AuthenticatedRequest } from '~/models/requests/user.requests'
import {
  Channel,
  ChannelConfig,
  ChannelMemberNickname,
  ChannelRequestItem,
  ChannelStatus,
  UnreadChannelItem
} from '~/models/responses/channel.response'
import { Message, ReactionGroup } from '~/models/responses/message.response'
import { ApiResponse, TokenPayload } from '~/models/responses/user.responses'
import { CreateChannelBody, UpdateChannelBody } from '~/models/schemas/channel.schema'
import { QueryAttachment, QueryBase, QuerySearch } from '~/models/schemas/query.schema'
import channelServices, { findExistingDMWithMessage, getForwardTargets } from '~/services/channel.services'
import { dmRequestService } from '~/services/dmRequest.services'
import fs from 'fs'
import r2Services from '~/services/r2.services'
import { Socket_Room } from '~/socket/utils'
import { io } from '~/socket/socket'
import { emitToUser } from '~/socket/events/utils.events'
import { Attachment } from '~/models/responses/attachment.response'
import { InviteLinkData } from '~/models/responses/workspace.response'
import { FriendToInviteChannel } from '~/models/responses/friend.responses'
import {
  ChannelIdAndCodeParams,
  ChannelIdAndMessageIdParams,
  ChannelIdAndUserIdParams,
  ChannelIdParams,
  ChannelUploadIdParams,
  InviteUserBody,
  PinMessageBody,
  ReactionBody,
  ReactionQuery,
  EditMessageBody,
  UpdateChannelMemberRoleBody
} from '~/models/schemas/user.schemas'
import { UpdateChannelConfigBody, UpdateChannelNicknameBody } from '~/models/schemas/channel.schema'
import { CreateInviteLinkBody } from '~/models/schemas/workspace.schema'
import {
  emitChannelCleared,
  emitChannelCreated,
  emitChannelDeleted,
  emitChannelLinkUpdated,
  emitChannelMembersUpdated,
  emitChannelPinUpdated,
  emitMessageEdited,
  emitMessageRecalled,
  emitMessageReactionUpdated,
  notifyChannelInviteAccepted,
  notifyChannelInviteRejected,
  notifyChannelInviteRevoked,
  notifyChannelInvited,
  notifyChannelJoinApproved,
  notifyChannelJoinRejected,
  notifyChannelMemberKicked,
  notifyChannelMemberRoleUpdated,
  notifyChannelRequestCancelled,
  notifyChannelRequestSent,
  notifyChannelUpdated
} from '~/socket/events/channel.events'

export const uploadFileMessageController = async (req: AuthenticatedRequest, res: Response) => {
  const uploadedFile = getUploadedFile(req, 'file')
  const buffer = fs.readFileSync(uploadedFile.filepath)
  const { id: channelId } = req.params as ChannelUploadIdParams
  const link = `channel/${channelId}`

  const result = await r2Services.uploadFileMessage(buffer, link, {
    originalFilename: uploadedFile.originalFilename,
    mimetype: uploadedFile.mimetype
  })

  const response: ApiResponse<typeof result> = {
    message: 'Upload file thành công',
    data: result
  }

  res.status(httpStatus.CREATED).json(response)
}

export const updateChannelSettingsController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload
  const { backgroundUrl, accent } = req.body as UpdateChannelConfigBody

  const { channelConfig, configMessage } = await channelServices.updateChannelConfig(
    BigInt(channelId),
    { backgroundUrl, accent },
    BigInt(userId)
  )

  io?.to(Socket_Room.channel(channelId.toString())).emit('channel_settings_updated', {
    channelId
  }) // cập nhật cấu hình channel
  io?.to(Socket_Room.channel(channelId.toString())).emit('receive_message', configMessage) // cập nhật tin nhắn

  const response: ApiResponse<{ channelConfig: ChannelConfig }> = {
    message: 'Cập nhật cấu hình channel thành công',
    data: {
      channelConfig: channelConfig as unknown as ChannelConfig
    }
  }

  res.json(response)
}

export const updateChannelNicknameController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload
  const { nickname } = req.body as UpdateChannelNicknameBody

  const { channelNickname, configMessage } = await channelServices.updateChannelNickname(
    BigInt(channelId),
    nickname,
    BigInt(userId)
  )

  io?.to(Socket_Room.channel(channelId.toString())).emit('channel_nicknames_updated', {
    channelId
  }) // cập nhật nickname channel
  io?.to(Socket_Room.channel(channelId.toString())).emit('receive_message', configMessage) // cập nhật tin nhắn

  const response: ApiResponse<{ channelNickname: ChannelMemberNickname }> = {
    message: 'Cập nhật nickname channel thành công',
    data: {
      channelNickname: channelNickname as unknown as ChannelMemberNickname
    }
  }

  res.json(response)
}

export const createChannelController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const channel = await channelServices.createChannel(req.body as CreateChannelBody, BigInt(user_id))

  await emitChannelCreated({
    channelId: BigInt(channel.id),
    workspaceId: BigInt(channel.workspaceId as string),
    creatorId: BigInt(user_id)
  })

  const response: ApiResponse<{ channel: Channel }> = {
    message: 'Tạo channel thành công',
    data: {
      channel
    }
  }

  res.status(201).json(response)
}

export const updateChannelController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id: actorId } = req.decode_authorization as TokenPayload
  const { revokedInviteCodes, createdInviteCode, ...channel } = await channelServices.updateChannel(
    BigInt(channelId),
    req.body as UpdateChannelBody,
    BigInt(actorId)
  )

  // So sánh giá trị CŨ vs MỚI để biết chính xác field nào thực sự đổi
  // → chỉ tạo notification khi có thay đổi thật (tránh spam chuông).
  const previous = channel.previous
  const privacyChanged = previous.isPrivate !== channel.isPrivate

  const changedFields: string[] = []
  if (previous.name !== channel.name) changedFields.push('name')
  if (previous.description !== channel.description) changedFields.push('description')
  if (previous.categoryId !== channel.categoryId) changedFields.push('categoryId')

  // Ưu tiên nhánh đổi RIÊNG TƯ (đổi quyền → thông tin quan trọng hơn).
  const action: 'privacy_updated' | 'info_updated' | null = privacyChanged
    ? 'privacy_updated'
    : changedFields.length > 0
      ? 'info_updated'
      : null

  if (action) {
    await notifyChannelUpdated({
      channelId: BigInt(channelId),
      actorId: BigInt(actorId),
      action,
      isPrivate: channel.isPrivate,
      changedFields: privacyChanged ? [] : changedFields
    })
  } else {
    // Không có field nào đổi (bấm "Lưu" mà không sửa gì) → chỉ sync UI, không tạo noti.
    await emitChannelMembersUpdated({
      channelId: BigInt(channelId),
      eventName: 'channel_updated'
    })
  }

  // Đổi privacy có thể đổi link mời:
  // - Public → private: link ACTIVE bị thu hồi.
  // - Private → public: tạo link mới (không hết hạn) nếu chưa có.
  // Emit để client invalidate cache `linkInviteChannel` (input link ở MemberModal/Settings).
  for (const code of revokedInviteCodes) {
    await emitChannelLinkUpdated({
      channelId: BigInt(channelId),
      actorId: BigInt(actorId),
      code,
      expiresAt: null,
      action: 'revoked'
    })
  }

  if (createdInviteCode) {
    await emitChannelLinkUpdated({
      channelId: BigInt(channelId),
      actorId: BigInt(actorId),
      code: createdInviteCode,
      expiresAt: null,
      action: 'created'
    })
  }

  const response: ApiResponse<{ channel: Channel }> = {
    message: 'Cập nhật channel thành công',
    data: {
      channel
    }
  }

  res.json(response)
}

export const createInviteLinkController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id } = req.decode_authorization as TokenPayload
  const { ttlSeconds } = req.body as CreateInviteLinkBody

  if (!channelId || !user_id) {
    throw new ErrorWithStatus({
      message: 'Thiếu thông tin channelId hoặc userId',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const invite = await channelServices.createInviteLink(BigInt(channelId), BigInt(user_id), ttlSeconds)

  // Mọi member (có quyền mời) đang mở modal ở tab/thiết bị khác → đồng bộ link mới.
  await emitChannelLinkUpdated({
    channelId: BigInt(channelId),
    actorId: BigInt(user_id),
    code: invite.code,
    expiresAt: invite.expiresAt,
    action: 'created'
  })

  const response: ApiResponse<{
    code: string
    url: string
    expiresAt: string | null
    createdAt: string
  }> = {
    message: 'Tạo link mời thành công',
    data: {
      code: invite.code,
      url: `${process.env.FRONTEND_URL ?? 'http://localhost:5173'}/invite/${invite.code}`,
      expiresAt: invite.expiresAt ? invite.expiresAt.toISOString() : null,
      createdAt: invite.createdAt.toISOString()
    }
  }

  res.json(response)
}

export const revokeInviteLinkController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId, code } = req.params as ChannelIdAndCodeParams
  const { user_id } = req.decode_authorization as TokenPayload

  if (!channelId || !code || !user_id) {
    throw new ErrorWithStatus({
      message: 'Thiếu thông tin channelId, code hoặc userId',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const invite = await channelServices.revokeInviteLink(BigInt(channelId), code, BigInt(user_id))

  await emitChannelLinkUpdated({
    channelId: BigInt(channelId),
    actorId: BigInt(user_id),
    code: invite.code,
    expiresAt: invite.expiresAt,
    action: 'revoked'
  })

  const response: ApiResponse<{ code: string; status: string; revokedAt: string | null }> = {
    message: 'Thu hồi link thành công',
    data: {
      code: invite.code,
      status: invite.status,
      revokedAt: invite.revokedAt ? invite.revokedAt.toISOString() : null
    }
  }

  res.json(response)
}

export const getChannelMessagesController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { page, limit } = req.query as QueryBase
  const { user_id: userId } = req.decode_authorization as TokenPayload

  const { messages, total } = await channelServices.getMessagesForDM(
    BigInt(channelId),
    Number(limit),
    Number(page),
    BigInt(userId)
  )

  const response: ApiResponse<{ messages: Message[]; total_page: number; limit: number; page: number }> = {
    message: 'Lấy danh sách tin nhắn thành công',
    data: {
      messages: messages as any,
      total_page: Math.ceil(total / Number(limit)),
      limit: Number(limit),
      page: Number(page)
    }
  }

  res.json(response)
}

export const clearConversationController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload

  const data = await channelServices.clearConversation(BigInt(channelId), BigInt(userId))

  const clearedUpToMessageId = data.clearedUpToMessageId?.toString() ?? null

  // Đồng bộ các tab / thiết bị khác của CHÍNH người xóa. Người kia không nhận.
  emitChannelCleared(BigInt(userId), {
    channelId: channelId.toString(),
    clearedUpToMessageId
  })

  const response: ApiResponse<{ clearedUpToMessageId: string | null; clearedAt: string | null }> = {
    message: 'Đã xóa cuộc trò chuyện',
    data: {
      clearedUpToMessageId,
      clearedAt: data.clearedAt?.toISOString() ?? null
    }
  }

  res.json(response)
}

export const getPinnedMessagesController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload

  const messages = await channelServices.getPinnedMessages(BigInt(channelId), BigInt(userId))

  const response: ApiResponse<{ messages: Message[] }> = {
    message: 'Lấy danh sách tin nhắn đã ghim thành công',
    data: {
      messages: messages as unknown as Message[]
    }
  }

  res.json(response)
}

export const pinMessageController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload
  const { messageId } = req.body as PinMessageBody

  const { configMessage, ...pinnedMessage } = await channelServices.pinMessage(
    BigInt(channelId),
    BigInt(messageId),
    BigInt(userId)
  )

  // Đồng bộ cho những user đang mở channel này (thanh pin + icon 📌 trên tin nhắn).
  emitChannelPinUpdated(BigInt(channelId), {
    channelId: channelId.toString(),
    action: 'pinned',
    messageId: pinnedMessage.id,
    pinnedBy: pinnedMessage.pinnedBy,
    pinnedByName: pinnedMessage.pinnedByUser.fullName ?? pinnedMessage.pinnedByUser.username,
    pinnedAt: pinnedMessage.pinnedAt
  })

  // Message hệ thống ghi log thao tác ghim.
  io?.to(Socket_Room.channel(channelId.toString())).emit('receive_message', configMessage)

  const response: ApiResponse<{ message: Message }> = {
    message: 'Ghim tin nhắn thành công',
    data: {
      message: pinnedMessage as unknown as Message
    }
  }

  res.status(httpStatus.CREATED).json(response)
}

export const unpinMessageController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId, messageId } = req.params as ChannelIdAndMessageIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload

  const { count: deletedCount, configMessage } = await channelServices.unpinMessage(
    BigInt(channelId),
    BigInt(messageId),
    BigInt(userId)
  )

  if (deletedCount === 0) {
    throw new ErrorWithStatus({
      message: 'Tin nhắn không được ghim trong channel này',
      status: httpStatus.NOTFOUND
    })
  }

  // Đồng bộ cho những user đang mở channel này.
  emitChannelPinUpdated(BigInt(channelId), {
    channelId: channelId.toString(),
    action: 'unpinned',
    messageId: messageId.toString(),
    pinnedBy: userId.toString(),
    pinnedByName: null,
    pinnedAt: new Date().toISOString()
  })

  // Message hệ thống ghi log thao tác bỏ ghim.
  if (configMessage) {
    io?.to(Socket_Room.channel(channelId.toString())).emit('receive_message', configMessage)
  }

  const response: ApiResponse<{ messageId: string }> = {
    message: 'Bỏ ghim tin nhắn thành công',
    data: {
      messageId: messageId.toString()
    }
  }

  res.json(response)
}

export const recallMessageController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId, messageId } = req.params as ChannelIdAndMessageIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload

  const result = await channelServices.recallMessage(BigInt(channelId), BigInt(messageId), BigInt(userId))

  // Đồng bộ cho những user đang mở channel này.
  emitMessageRecalled(BigInt(channelId), {
    channelId: result.channelId,
    messageId: result.messageId,
    senderId: userId
  })

  const response: ApiResponse<{ messageId: string }> = {
    message: 'Thu hồi tin nhắn thành công',
    data: {
      messageId: result.messageId
    }
  }

  res.json(response)
}

export const editMessageController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId, messageId } = req.params as ChannelIdAndMessageIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload
  const { content } = req.body as EditMessageBody

  const result = await channelServices.editMessage(BigInt(channelId), BigInt(messageId), BigInt(userId), content)

  // Đồng bộ cho những user đang mở channel này.
  emitMessageEdited(BigInt(channelId), {
    channelId: result.channelId,
    messageId: result.messageId,
    content: result.content,
    updatedAt: result.updatedAt,
    senderId: userId
  })

  const response: ApiResponse<{ messageId: string; content: string; updatedAt: string }> = {
    message: 'Chỉnh sửa tin nhắn thành công',
    data: {
      messageId: result.messageId,
      content: result.content,
      updatedAt: result.updatedAt
    }
  }

  res.json(response)
}

export const addReactionController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId, messageId } = req.params as ChannelIdAndMessageIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload
  const { unified, shortcode } = req.body as ReactionBody

  const reactions = await channelServices.addReaction(BigInt(channelId), BigInt(messageId), BigInt(userId), {
    unified,
    shortcode
  })

  // Đồng bộ cho những user đang mở channel này (chip cảm xúc dưới tin nhắn).
  emitMessageReactionUpdated(BigInt(channelId), {
    channelId,
    messageId,
    actorId: userId,
    reactions
  })

  const response: ApiResponse<{ messageId: string; reactions: ReactionGroup[] }> = {
    message: 'Thả cảm xúc thành công',
    data: {
      messageId,
      reactions
    }
  }

  res.status(httpStatus.CREATED).json(response)
}

export const removeReactionController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId, messageId } = req.params as ChannelIdAndMessageIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload
  const { unified } = req.query as ReactionQuery

  const reactions = await channelServices.removeReaction(BigInt(channelId), BigInt(messageId), BigInt(userId), unified)

  // Đồng bộ cho những user đang mở channel này.
  emitMessageReactionUpdated(BigInt(channelId), {
    channelId,
    messageId,
    actorId: userId,
    reactions
  })

  const response: ApiResponse<{ messageId: string; reactions: ReactionGroup[] }> = {
    message: 'Gỡ cảm xúc thành công',
    data: {
      messageId,
      reactions
    }
  }

  res.json(response)
}

export const getChannelAttachmentsController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload
  const { page, limit, type } = req.query as QueryAttachment

  const { resAttachments, total } = await channelServices.getAttachmentsForChannel(
    BigInt(channelId),
    BigInt(userId),
    Number(limit),
    Number(page),
    type
  )

  const response: ApiResponse<{ attachments: Attachment[]; total_page: number; limit: number; page: number }> = {
    message: 'Lấy danh sách attachments thành công',
    data: {
      attachments: resAttachments as any,
      total_page: Math.ceil(total / Number(limit)),
      limit: Number(limit),
      page: Number(page)
    }
  }

  res.json(response)
}

export const getChannelStatusController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload

  const { channel } = await channelServices.getChannelStatus(BigInt(channelId), BigInt(userId), {
    allowPrivate: true
  })

  const response: ApiResponse<{ channel: ChannelStatus }> = {
    message: 'Lấy trạng thái channel thành công',
    data: {
      channel: channel as ChannelStatus
    }
  }

  res.json(response)
}

export const getChannelDetailController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams

  const channel = await channelServices.getChannelDetail(BigInt(channelId))

  const response: ApiResponse<{ channel: Channel }> = {
    message: 'Lấy chi tiết channel thành công',
    data: {
      channel: channel as unknown as Channel
    }
  }

  res.json(response)
}

export const getUnreadChannelController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const unreadFriends = await channelServices.getUnreadChannel(BigInt(user_id))

  const response: ApiResponse<{ unreadFriends: UnreadChannelItem[] }> = {
    message: 'Lấy trạng thái unread của channel thành công',
    data: {
      unreadFriends: unreadFriends as UnreadChannelItem[]
    }
  }

  res.json(response)
}

export const getActiveInviteLinkController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams

  const data = await channelServices.getActiveInviteLink(BigInt(channelId))

  const response: ApiResponse<InviteLinkData> = {
    message: data ? 'OK' : 'Channel chưa có link mời đang hoạt động',
    data: data
  }

  res.json(response)
}

export const getChannelRequestsController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams

  const requests = await channelServices.getChannelRequests(BigInt(channelId))

  const inviteCount = requests.filter((r) => r.type === 'invite').length
  const joinCount = requests.filter((r) => r.type === 'join').length

  const response: ApiResponse<{ requests: ChannelRequestItem[]; inviteCount: number; joinCount: number }> = {
    message: 'Lấy danh sách lời mời và yêu cầu tham gia channel thành công',
    data: { requests: requests as unknown as ChannelRequestItem[], inviteCount, joinCount }
  }

  res.json(response)
}

export const getFriendsToInviteController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id } = req.decode_authorization as TokenPayload
  const { page, limit, search } = req.query as QuerySearch

  const data = await channelServices.getFriendsToInviteChannel(
    BigInt(user_id),
    BigInt(channelId),
    search ?? '',
    Number(page),
    Number(limit)
  )

  const response: ApiResponse<{
    friends: FriendToInviteChannel[]
    total: number
    page: number
    limit: number
    totalPages: number
  }> = {
    message: 'Lấy danh sách bạn bè để mời thành công',
    data: data as unknown as {
      friends: FriendToInviteChannel[]
      total: number
      page: number
      limit: number
      totalPages: number
    }
  }

  res.json(response)
}

export const requestJoinChannelController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id } = req.decode_authorization as TokenPayload

  const result = await channelServices.requestJoinChannel(BigInt(channelId), BigInt(user_id))

  // Báo chính user đó (đồng bộ các tab/thiết bị khác) + tạo notification "đã gửi yêu cầu".
  await notifyChannelRequestSent({
    channelId: BigInt(channelId),
    userId: BigInt(user_id)
  })

  const response: ApiResponse<{
    channelId: string
    userId: string
    status: string
  }> = {
    message: 'Gửi yêu cầu tham gia channel thành công',
    data: result
  }

  res.status(httpStatus.CREATED).json(response)
}

export const cancelJoinRequestController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id } = req.decode_authorization as TokenPayload

  const result = await channelServices.cancelJoinRequest(BigInt(channelId), BigInt(user_id))

  // Báo chính user đó (đồng bộ các tab/thiết bị khác) + xoá notification "đã gửi yêu cầu".
  await notifyChannelRequestCancelled({
    channelId: BigInt(channelId),
    userId: BigInt(user_id)
  })

  const response: ApiResponse<{
    channelId: string
    userId: string
    status: string
  }> = {
    message: 'Hủy yêu cầu tham gia channel thành công',
    data: result
  }

  res.json(response)
}

export const inviteUserToChannelController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id } = req.decode_authorization as TokenPayload // người mời
  const { userId } = req.body as InviteUserBody // người được mời

  const result = await channelServices.inviteUserToChannel(BigInt(channelId), BigInt(userId), BigInt(user_id))

  // Báo user được mời (nhóm 1) → toast + gỡ trạng thái "chờ" ở client.
  await notifyChannelInvited({
    channelId: BigInt(channelId),
    userId: BigInt(userId),
    invitedById: BigInt(user_id)
  })

  const response: ApiResponse<{
    channelId: string
    userId: string
    status: string
    invitedById: string
    createdAt: string
  }> = {
    message: 'Mời user vào channel thành công',
    data: result
  }

  res.status(httpStatus.CREATED).json(response)
}

export const revokeInviteController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId, userId } = req.params as ChannelIdAndUserIdParams
  const { user_id } = req.decode_authorization as TokenPayload

  const result = await channelServices.revokeInvite(BigInt(channelId), BigInt(userId), BigInt(user_id))

  // Báo user bị thu hồi lời mời (nhóm 1).
  await notifyChannelInviteRevoked({
    channelId: BigInt(channelId),
    userId: BigInt(userId),
    revokedById: BigInt(user_id)
  })

  const response: ApiResponse<{
    channelId: string
    userId: string
    status: string
    revokedById: string
  }> = {
    message: 'Thu hồi lời mời thành công',
    data: result
  }

  res.json(response)
}

export const acceptInviteController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id } = req.decode_authorization as TokenPayload

  const result = await channelServices.acceptInvite(BigInt(channelId), BigInt(user_id))

  // Báo các tab/thiết bị khác của user + refresh sidebar (workspaceMember đổi).
  await notifyChannelInviteAccepted({
    channelId: BigInt(channelId),
    userId: BigInt(user_id)
  })

  const response: ApiResponse<{
    channelId: string
    userId: string
    status: string
  }> = {
    message: 'Chấp nhận lời mời thành công',
    data: result
  }

  res.json(response)
}

export const rejectInviteController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id } = req.decode_authorization as TokenPayload

  const result = await channelServices.rejectInvite(BigInt(channelId), BigInt(user_id))

  // Báo các tab/thiết bị khác của user + refresh sidebar.
  await notifyChannelInviteRejected({
    channelId: BigInt(channelId),
    userId: BigInt(user_id)
  })

  const response: ApiResponse<{
    channelId: string
    userId: string
    status: string
  }> = {
    message: 'Từ chối lời mời thành công',
    data: result
  }

  res.json(response)
}

export const approveJoinRequestController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId, userId } = req.params as ChannelIdAndUserIdParams
  const { user_id: adminId } = req.decode_authorization as TokenPayload

  const result = await channelServices.approveJoinRequest(BigInt(channelId), BigInt(userId), BigInt(adminId))

  // Báo user được duyệt (nhóm 1) + sidebar refresh.
  await notifyChannelJoinApproved({
    channelId: BigInt(channelId),
    userId: BigInt(userId),
    approvedById: BigInt(adminId)
  })

  const response: ApiResponse<{
    channelId: string
    userId: string
    status: string
  }> = {
    message: 'Duyệt yêu cầu tham gia channel thành công',
    data: result
  }

  res.json(response)
}

export const rejectJoinRequestController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId, userId } = req.params as ChannelIdAndUserIdParams
  const { user_id: adminId } = req.decode_authorization as TokenPayload

  const result = await channelServices.rejectJoinRequest(BigInt(channelId), BigInt(userId), BigInt(adminId))

  // Báo user bị từ chối (nhóm 1) + sidebar refresh.
  await notifyChannelJoinRejected({
    channelId: BigInt(channelId),
    userId: BigInt(userId),
    rejectedById: BigInt(adminId)
  })

  const response: ApiResponse<{
    channelId: string
    userId: string
    status: string
  }> = {
    message: 'Từ chối yêu cầu tham gia channel thành công',
    data: result
  }

  res.json(response)
}

export const updateChannelMemberRoleController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId, userId } = req.params as ChannelIdAndUserIdParams
  const { role } = req.body as UpdateChannelMemberRoleBody
  const { user_id: actorId } = req.decode_authorization as TokenPayload

  const result = await channelServices.updateChannelMemberRole(
    BigInt(channelId),
    BigInt(userId),
    role as ChannelMemberRole,
    BigInt(actorId)
  )

  emitChannelMembersUpdated({
    channelId: BigInt(channelId),
    eventName: 'channel_member_role_updated'
  })

  if (result.changed) {
    await notifyChannelMemberRoleUpdated({
      channelId: BigInt(channelId),
      targetUserId: BigInt(userId),
      actorId: BigInt(actorId),
      newRole: role as ChannelMemberRole
    })
  }

  const response: ApiResponse<typeof result> = {
    message: 'Cập nhật vai trò thành viên channel thành công',
    data: result
  }

  res.json(response)
}

export const kickChannelMemberController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId, userId } = req.params as ChannelIdAndUserIdParams
  const { user_id: actorId } = req.decode_authorization as TokenPayload

  const result = await channelServices.kickChannelMember(BigInt(channelId), BigInt(userId), BigInt(actorId))

  emitChannelMembersUpdated({
    channelId: BigInt(channelId),
    eventName: 'channel_member_removed'
  })

  await notifyChannelMemberKicked({
    channelId: BigInt(channelId),
    targetUserId: BigInt(userId),
    actorId: BigInt(actorId)
  })

  const response: ApiResponse<typeof result> = {
    message: 'Kick thành viên khỏi channel thành công',
    data: result
  }

  res.json(response)
}

export const leaveChannelController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id: userId } = req.decode_authorization as TokenPayload

  const result = await channelServices.leaveChannel(BigInt(channelId), BigInt(userId))

  // Các member còn lại refresh danh sách thành viên.
  emitChannelMembersUpdated({
    channelId: BigInt(channelId),
    eventName: 'channel_member_removed'
  })

  // Đồng bộ các tab / thiết bị khác của chính người rời kênh.
  emitToUser(BigInt(userId), 'channel_member_left', {
    channelId: result.channelId,
    channelName: result.channelName,
    workspaceId: result.workspaceId,
    inviteToken: null
  })

  const response: ApiResponse<typeof result> = {
    message: 'Rời khỏi channel thành công',
    data: result
  }

  res.json(response)
}

export const closeChannelController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as ChannelIdParams
  const { user_id: actorId } = req.decode_authorization as TokenPayload

  const result = await channelServices.closeChannel(BigInt(channelId), BigInt(actorId))

  await emitChannelDeleted({
    channelId: BigInt(channelId),
    channelName: result.channelName,
    workspaceId: result.workspaceId,
    actorId: BigInt(actorId)
  })

  const response: ApiResponse<typeof result> = {
    message: 'Đóng channel thành công',
    data: result
  }

  res.json(response)
}

/** GET /channels/forward-targets */
export const getForwardTargetsController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const data = await getForwardTargets(BigInt(user_id))

  const response: ApiResponse<typeof data> = {
    message: 'Lấy danh sách đích chuyển tiếp thành công',
    data
  }

  res.json(response)
}

/** POST /channels/dm body { userId } */
export const getOrCreateDMController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { userId } = req.body as { userId?: string }

  if (!userId) {
    throw new ErrorWithStatus({
      message: 'Thiếu thông tin userId',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const channelId = await findExistingDMWithMessage(BigInt(user_id), BigInt(userId))

  const response: ApiResponse<{ channelId: string | null }> = {
    message: 'Lấy kênh trò chuyện thành công',
    data: { channelId: channelId ? channelId.toString() : null }
  }

  res.json(response)
}

/** GET /channels/requests — danh sách tin nhắn chờ của mình */
export const getDMRequestsController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { page, limit, search } = req.query as { page?: string; limit?: string; search?: string }
  const data = await dmRequestService.getDMRequests(BigInt(user_id), {
    page: page ? Number(page) : undefined,
    limit: limit ? Number(limit) : undefined,
    search
  })

  const response: ApiResponse<typeof data> = {
    message: 'Lấy danh sách tin nhắn chờ thành công',
    data
  }
  res.json(response)
}

/** GET /channels/requests/count — badge số tin nhắn chờ */
export const getDMRequestCountController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const data = await dmRequestService.getDMRequestCount(BigInt(user_id))

  const response: ApiResponse<typeof data> = {
    message: 'Lấy số tin nhắn chờ thành công',
    data
  }
  res.json(response)
}

/** GET /channels/:channelId/request — chi tiết 1 request */
export const getDMRequestDetailController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { channelId } = req.params as { channelId: string }
  const data = await dmRequestService.getDMRequestDetail(BigInt(user_id), BigInt(channelId))

  const response: ApiResponse<typeof data> = {
    message: 'Lấy chi tiết tin nhắn chờ thành công',
    data
  }
  res.json(response)
}

/** POST /channels/:channelId/request/accept — chấp nhận (PENDING -> ACCEPTED), KHÔNG tự kết bạn */
export const acceptDMRequestController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { channelId } = req.params as { channelId: string }
  const actorId = BigInt(user_id)
  const data = await dmRequestService.acceptDMRequest(actorId, BigInt(channelId))
  const senderId = await dmRequestService.getDMRequestSenderId(actorId, BigInt(channelId))
  const count = (await dmRequestService.getDMRequestCount(actorId)).count
  const payload = { ...data, count }

  // Đồng bộ mọi tab của người xử lý + báo phía người gửi
  emitToUser(actorId, 'dm_request_resolved', payload)
  if (senderId) emitToUser(senderId, 'dm_request_resolved', payload)

  const response: ApiResponse<typeof data> = {
    message: 'Chấp nhận tin nhắn chờ thành công',
    data
  }
  res.json(response)
}

/** POST /channels/:channelId/request/decline — từ chối (PENDING -> DECLINED) */
export const declineDMRequestController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { channelId } = req.params as { channelId: string }
  const actorId = BigInt(user_id)
  const data = await dmRequestService.declineDMRequest(actorId, BigInt(channelId))
  const senderId = await dmRequestService.getDMRequestSenderId(actorId, BigInt(channelId))
  const count = (await dmRequestService.getDMRequestCount(actorId)).count
  const payload = { ...data, count }

  emitToUser(actorId, 'dm_request_resolved', payload)
  if (senderId) emitToUser(senderId, 'dm_request_resolved', payload)

  const response: ApiResponse<typeof data> = {
    message: 'Từ chối tin nhắn chờ thành công',
    data
  }
  res.json(response)
}

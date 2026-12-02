/* eslint-disable @typescript-eslint/no-explicit-any */
import { Response } from 'express'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import { ChannelMemberRole } from '~/constants/enum'
import { getUploadedFile } from '~/middlewares/upload.middlewares'
import { AuthenticatedRequest } from '~/models/requests/user.requests'
import { Channel, ChannelRequestItem } from '~/models/responses/channel.response'
import { Message } from '~/models/responses/message.response'
import { ApiResponse, TokenPayload } from '~/models/responses/user.responses'
import { CreateChannelBody, UpdateChannelBody } from '~/models/schemas/channel.schema'
import { QueryAttachment, QueryBase } from '~/models/schemas/query.schema'
import channelServices from '~/services/channel.services'
import fs from 'fs'
import r2Services from '~/services/r2.services'
import { UpdateChannelConfigBody, UpdateChannelNicknameBody } from '~/models/requests/channel.request'
import { Socket_Room } from '~/socket/utils'
import { io } from '~/socket/socket'
import { Attachment } from '~/models/responses/attachment.response'
import { InviteLinkData } from '~/models/responses/workspace.response'
import { FriendToInviteChannel } from '~/models/responses/friend.responses'
import { InviteUserBody, UpdateChannelMemberRoleBody } from '~/models/schemas/user.schemas'
import {
  emitChannelMembersUpdated,
  notifyChannelInviteAccepted,
  notifyChannelInviteRejected,
  notifyChannelInviteRevoked,
  notifyChannelInvited,
  notifyChannelJoinApproved,
  notifyChannelJoinRejected,
  notifyChannelRequestCancelled,
  notifyChannelRequestSent
} from '~/socket/events/channel.events'

export const uploadFileMessageController = async (req: AuthenticatedRequest, res: Response) => {
  const uploadedFile = getUploadedFile(req, 'file')
  const buffer = fs.readFileSync(uploadedFile.filepath)
  const channelId = req.params.id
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
  const { channelId } = req.params as { channelId: string }
  const { user_id: userId } = req.decode_authorization as TokenPayload
  const { backgroundColor, backgroundUrl, accent } = req.body as UpdateChannelConfigBody

  const payload = {
    backgroundColor: backgroundColor,
    backgroundUrl: backgroundUrl,
    accent: accent
  }

  const { channelConfig, configMessage } = await channelServices.updateChannelConfig(
    BigInt(channelId),
    payload,
    BigInt(userId)
  )

  io?.to(Socket_Room.channel(channelId.toString())).emit('channel_settings_updated', {
    channelId
  }) // cập nhật cấu hình channel
  io?.to(Socket_Room.channel(channelId.toString())).emit('receive_message', configMessage) // cập nhật tin nhắn

  res.json({
    message: 'Cập nhật cấu hình channel thành công',
    data: {
      channelConfig
    }
  })
}

export const updateChannelNicknameController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as { channelId: string }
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

  res.json({
    message: 'Cập nhật nickname channel thành công',
    data: {
      channelNickname
    }
  })
}

export const createChannelController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const channel = await channelServices.createChannel(req.body as CreateChannelBody, BigInt(user_id))

  const response: ApiResponse<{ channel: Channel }> = {
    message: 'Tạo channel thành công',
    data: {
      channel
    }
  }

  res.status(201).json(response)
}

export const updateChannelController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as { channelId: string }
  const channel = await channelServices.updateChannel(BigInt(channelId), req.body as UpdateChannelBody)

  emitChannelMembersUpdated({
    channelId: BigInt(channelId),
    eventName: 'channel_updated'
  })

  const response: ApiResponse<{ channel: Channel }> = {
    message: 'Cập nhật channel thành công',
    data: {
      channel
    }
  }

  res.json(response)
}

export const createInviteLinkController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params
  const { user_id } = req.decode_authorization as TokenPayload
  const { ttlSeconds } = req.body as { ttlSeconds?: number | null }

  if (!channelId || !user_id) {
    throw new ErrorWithStatus({
      message: 'Thiếu thông tin channelId hoặc userId',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const invite = await channelServices.createInviteLink(BigInt(channelId as string), BigInt(user_id), ttlSeconds)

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
  const { channelId, code } = req.params
  const { user_id } = req.decode_authorization as TokenPayload

  if (!channelId || !code || !user_id) {
    throw new ErrorWithStatus({
      message: 'Thiếu thông tin channelId, code hoặc userId',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const codeRaw = Array.isArray(code) ? code[0] : code
  if (!codeRaw) {
    throw new ErrorWithStatus({
      message: 'Thiếu code',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const invite = await channelServices.revokeInviteLink(BigInt(channelId as string), codeRaw, BigInt(user_id))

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
  const { channelId } = req.params as { channelId: string }
  const { page, limit } = req.query as QueryBase

  const { messages, total } = await channelServices.getMessagesForDM(BigInt(channelId), Number(limit), Number(page))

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

export const getChannelAttachmentsController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as { channelId: string }
  const { page, limit, type } = req.query as QueryAttachment

  const { resAttachments, total } = await channelServices.getAttachmentsForChannel(
    BigInt(channelId),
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
  const { channelId } = req.params as { channelId: string }
  const { user_id: userId } = req.decode_authorization as TokenPayload

  const { channel } = await channelServices.getChannelStatus(BigInt(channelId), BigInt(userId))

  res.json({
    message: 'Lấy trạng thái channel thành công',
    data: {
      channel
    }
  })
}

export const getChannelDetailController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as { channelId: string }

  const channel = await channelServices.getChannelDetail(BigInt(channelId))

  res.json({
    message: 'Lấy chi tiết channel thành công',
    data: {
      channel
    }
  })
}

export const getUnreadChannelController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const unreadFriends = await channelServices.getUnreadChannel(BigInt(user_id))

  res.json({
    message: 'Lấy trạng thái unread của channel thành công',
    data: {
      unreadFriends
    }
  })
}

export const getActiveInviteLinkController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params

  const data = await channelServices.getActiveInviteLink(BigInt(channelId as string))

  const response: ApiResponse<InviteLinkData> = {
    message: data ? 'OK' : 'Channel chưa có link mời đang hoạt động',
    data: data
  }

  res.json(response)
}

export const getChannelRequestsController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params

  const requests = await channelServices.getChannelRequests(BigInt(channelId as string))

  const inviteCount = requests.filter((r) => r.type === 'invite').length
  const joinCount = requests.filter((r) => r.type === 'join').length

  const response: ApiResponse<{ requests: ChannelRequestItem[]; inviteCount: number; joinCount: number }> = {
    message: 'Lấy danh sách lời mời và yêu cầu tham gia channel thành công',
    data: { requests: requests as unknown as ChannelRequestItem[], inviteCount, joinCount }
  }

  res.json(response)
}

export const getFriendsToInviteController = async (req: AuthenticatedRequest, res: Response) => {
  const { channelId } = req.params as { channelId: string }
  const { user_id } = req.decode_authorization as TokenPayload
  const { page, limit, search } = req.query as QueryBase & { search?: string }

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
  const { channelId } = req.params as { channelId: string }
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
  const { channelId } = req.params as { channelId: string }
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
  const { channelId } = req.params as { channelId: string }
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
  const { channelId, userId } = req.params as { channelId: string; userId: string }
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
  const { channelId } = req.params as { channelId: string }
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
  const { channelId } = req.params as { channelId: string }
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
  const { channelId, userId } = req.params as { channelId: string; userId: string }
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
  const { channelId, userId } = req.params as { channelId: string; userId: string }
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
  const { channelId, userId } = req.params as { channelId: string; userId: string }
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

  const response: ApiResponse<typeof result> = {
    message: 'Cập nhật vai trò thành viên channel thành công',
    data: result
  }

  res.json(response)
}

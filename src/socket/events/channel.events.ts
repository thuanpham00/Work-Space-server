import databaseServices from '~/services/database.services'
import { ChannelMemberRole, MemberStatus, NotificationType, WorkspaceMemberRole } from '~/constants/enum'
import notificationServices from '~/services/notification.services'
import { ChannelInviteStatus } from '~/models/responses/channel.response'
import { emitToUser, pushNotification } from '~/socket/events/utils.events'
import { getChannelPermissionContext, getUserBrief } from '~/services/redis.services'
import { getIO } from '~/socket/socket-instance'
import { Socket_Room } from '~/socket/utils'
import { envConfig } from '~/utils/config'

export interface ChannelEventBase {
  channelId: string
  channelName: string | null
  workspaceId: string | null
  inviteToken: string | null
}

export interface ChannelInvitedPayload extends ChannelEventBase {
  type: 'invite'
  invitedById: string
  invitedByName: string
}

/** Lời mời bị admin thu hồi */
export interface ChannelInviteRevokedPayload extends ChannelEventBase {
  type: 'invite'
  revokedById: string
  revokedByName: string
}

/** Yêu cầu tham gia được duyệt / từ chối */
export interface ChannelRequestResolvedPayload extends ChannelEventBase {
  type: 'join'
  status: 'ACTIVE' | 'LEFT'
  action: 'approved' | 'rejected'
  resolvedById: string
  resolvedByName: string
}

/** User bị kick khỏi channel (gửi riêng người bị kick qua room `user:{id}`) */
export interface ChannelMemberKickedPayload extends ChannelEventBase {
  type: 'member'
  userId: string
  kickedById: string
  kickedByName: string
}

/** Kênh bị đóng (soft delete) - gửi tới từng member ACTIVE qua room `user:{id}`. */
export interface ChannelDeletedPayload extends ChannelEventBase {
  type: 'deleted'
  deletedById: string
  deletedByName: string
}

/** Lời mời được chính user đó accept / reject (đồng bộ tab khác của B) */
export interface ChannelInviteResolvedPayload extends ChannelEventBase {
  type: 'invite'
  status: 'ACTIVE' | 'LEFT'
  action: 'accepted' | 'rejected'
  actorId: string
  actorName: string | null
}

/** Socket chung báo cho ADMIN khi B accept / reject lời mời (tương tự channel_request_withdrawn) */
export interface ChannelInviteWithdrawnPayload extends ChannelEventBase {
  type: 'invite'
  status: 'ACTIVE' | 'LEFT'
  action: 'accepted' | 'rejected'
  /** B — người accept / reject */
  actorId: string
  actorName: string | null
}

/** User vừa gửi yêu cầu tham gia channel (đồng bộ các tab/thiết bị khác) */
export interface ChannelRequestSentPayload extends ChannelEventBase {
  type: 'join'
  status: 'PENDING_REQUEST'
  action: 'requested'
  actorId: string
}

/** Socket chung báo cho ADMIN về mọi biến động join-request của B (gộp received cũ vào đây) */
export interface ChannelRequestWithdrawnPayload extends ChannelEventBase {
  type: 'join'
  status: 'PENDING_REQUEST' | 'CANCELED' | 'ACTIVE' | 'LEFT'
  action: 'requested' | 'cancelled' | 'approved' | 'rejected'
  /** B — người gửi / hủy / được duyệt / bị từ chối */
  actorId: string
  requesterId: string
  requesterName: string | null
  requesterAvatar?: string | null
}

/** User vừa hủy yêu cầu tham gia channel (đồng bộ các tab/thiết bị khác) */
export interface ChannelRequestCancelledPayload extends ChannelEventBase {
  type: 'join'
  status: 'CANCELED'
  action: 'cancelled'
  actorId: string
}

/**
 * Payload của `channel_pin_updated`.
 *
 * Server emit khi có tin nhắn được ghim / bỏ ghim trong 1 channel.
 */
export interface ChannelPinUpdatedPayload {
  channelId: string
  action: 'pinned' | 'unpinned'
  messageId: string
  pinnedBy: string
  pinnedByName: string | null
  pinnedAt: string
}

/**
 * Payload của `channel_cleared`.
 *
 * Server emit cho CHÍNH user vừa xóa cuộc trò chuyện (mọi tab / thiết bị của họ),
 * KHÔNG emit cho người kia - lịch sử của người kia không đổi.
 */
export interface ChannelClearedPayload {
  channelId: string
  clearedUpToMessageId: string | null
}

/**
 * Payload của `message_reaction_updated`.
 *
 * `reactions` là trạng thái ĐẦY ĐỦ của tin nhắn sau khi đổi (không phải delta)
 * → client chỉ cần thay thế, không cộng dồn → event tới muộn/trùng vẫn hội tụ đúng.
 */
export interface MessageReactionUpdatedPayload {
  channelId: string
  messageId: string
  actorId: string
  reactions: {
    emoji: string
    unified: string
    shortcode: string
    count: number
    userIds: string[]
    users: {
      id: string
      fullName: string | null
      username: string | null
      avatar: string | null
    }[]
    reactedByMe: boolean
  }[]
}

/**
 * Payload của `message_recalled`.
 *
 * Không gửi nội dung (đã bị xoá) → client chỉ cần id để thay tin nhắn
 * thành placeholder "Tin nhắn đã được thu hồi".
 */
export interface MessageRecalledPayload {
  channelId: string
  messageId: string
  /** Người thu hồi (luôn là sender của tin nhắn). */
  senderId: string
}

/**
 * Payload của `message_edited`.
 *
 * Gửi kèm content mới để client cập nhật thẳng vào list,
 * không cần refetch lại cả trang tin nhắn.
 */
export interface MessageEditedPayload {
  channelId: string
  messageId: string
  content: string
  /** ISO string của Message.updatedAt sau khi update. */
  updatedAt: string
  /** Người sửa (luôn là sender của tin nhắn). */
  senderId: string
}

/**
 * Lấy toàn bộ OWNER/ADMIN ACTIVE của channel (trừ `excludeUserId` nếu có).
 *
 * Dùng chung cho mọi flow join-request cần báo cho người quản lý channel:
 * sent / cancelled / approved / rejected.
 */
export const getChannelAdminIds = async (channelId: bigint, excludeUserId?: bigint | null): Promise<bigint[]> => {
  const admins = await databaseServices.prisma.channelMember.findMany({
    where: {
      channelId,
      role: { in: [ChannelMemberRole.OWNER, ChannelMemberRole.ADMIN] },
      status: MemberStatus.ACTIVE
    },
    select: { userId: true }
  })

  return admins.map((a) => a.userId).filter((id) => (excludeUserId != null ? id !== excludeUserId : true))
}

/**
 * Bắn socket `channel_request_withdrawn` tới toàn bộ admin trong `adminIds`.
 *
 * Event chung duy nhất cho mọi biến động join-request của B phía A:
 * - requested  → B mới xin vào (A toast + refresh list duyệt)
 * - cancelled / approved / rejected → gỡ B khỏi `ChannelRequestList`
 *   + refresh `notificationList`.
 * Nhận `payload` làm tham số, event cố định để khỏi phân tán handler client.
 */
export const emitToChannelAdmins = (adminIds: bigint[], payload: unknown): void => {
  for (const adminId of adminIds) {
    emitToUser(adminId, 'channel_request_withdrawn', payload)
  }
}

/**
 * Bắn socket `channel_invite_withdrawn` tới toàn bộ admin trong `adminIds`.
 *
 * Event riêng cho phía A khi B accept / reject lời mời (tương tự
 * `channel_request_withdrawn` của flow join-request):
 * - accepted → A toast "B đã tham gia" + refresh `ChannelRequestList` /
 *   `channelDetail` + `notificationList`.
 * - rejected → A toast "B đã từ chối" + refresh `ChannelRequestList` /
 *   `notificationList`.
 * Tách khỏi `channel_invite_resolved` (chỉ đồng bộ tab khác của chính B)
 * để client không phải check actorId mỗi lần nhận.
 */
export const emitToInviteAdmins = (adminIds: bigint[], payload: unknown): void => {
  for (const adminId of adminIds) {
    emitToUser(adminId, 'channel_invite_withdrawn', payload)
  }
}

/**
 * Bắn socket tới toàn bộ member ACTIVE của channel khi thông tin channel / role đổi.
 *
 * Vì sao KHÔNG dùng `Socket_Room.channel(channelId)`:
 * - Room channel chỉ chứa socket của user **đang mở** channel đó
 *   (`join_channel` → join, `leave_channel` → leave).
 * - User đang ở sidebar / workspace khác / chưa mở channel → không nhận được.
 * - Đổi tên / đổi role ảnh hưởng tới sidebar + settings modal của mọi member →
 *   mọi member ACTIVE đều cần invalidate → emit từng user qua room `user:{id}`.
 *
 * Payload gửi tới mỗi user gồm: `channelId`, `name`, `isPrivate` và `role` CỦA CHÍNH user đó
 * → mỗi người nhận 1 payload riêng (role khác nhau).
 *
 * Member list lấy từ cache Redis (`channel:{id}:members`) → 0 query DB nếu cache hit.
 */
export const emitChannelMembersUpdated = async (params: { channelId: bigint; eventName: string }): Promise<number> => {
  // 1. Lấy channel + role của TỪNG member ACTIVE (1 query duy nhất)
  const channel = await databaseServices.prisma.channel.findFirst({
    where: { id: params.channelId, deletedAt: null },
    select: {
      id: true,
      name: true,
      isPrivate: true,
      workspaceId: true,
      members: {
        where: { status: MemberStatus.ACTIVE },
        select: { userId: true, role: true }
      }
    }
  })

  if (!channel) return 0

  // 2. Emit riêng cho từng user, kèm role của chính user đó
  let count = 0
  for (const member of channel.members) {
    emitToUser(member.userId, params.eventName, {
      id: channel.id.toString(),
      name: channel.name,
      isPrivate: channel.isPrivate,
      role: member.role,
      workspaceId: channel.workspaceId ? channel.workspaceId.toString() : null
    })
    count++
  }

  return count
}

/**
 * Bắn socket `channel_link_updated` khi link mời của channel bị thay đổi
 * (tạo link mới → link cũ bị thu hồi, hoặc thu hồi thủ công).
 *
 * Vì sao KHÔNG dùng `Socket_Room.channel(channelId)`:
 * - Link mời hiện ở `ChannelSettingsModal` và `ChannelMemberModal`, user có thể
 *   đang mở modal mà không "mở" channel → room channel không chứa họ.
 * - Ai từng copy link cũ (mọi member có quyền mời) đều cần biết link đã đổi
 *   → emit từng user qua room `user:{id}` giống `emitChannelMembersUpdated`.
 *
 * Payload: `{ channelId, channelName, workspaceId, action, code, url, expiresAt, actorId }`.
 * Client chỉ cần `channelId` để invalidate `["linkInviteChannel", channelId]`.
 */
export const emitChannelLinkUpdated = async (params: {
  channelId: bigint
  actorId: bigint
  code: string
  expiresAt: Date | null
  action: 'created' | 'revoked'
}): Promise<void> => {
  try {
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: params.channelId, deletedAt: null },
      select: {
        id: true,
        name: true,
        workspaceId: true,
        members: { where: { status: MemberStatus.ACTIVE }, select: { userId: true } }
      }
    })

    if (!channel) return

    const payload = {
      channelId: channel.id.toString(),
      channelName: channel.name,
      workspaceId: channel.workspaceId ? channel.workspaceId.toString() : null,
      action: params.action,
      code: params.code,
      // Tạo mới → có link để copy; thu hồi → không còn link.
      url: params.action === 'created' ? `${envConfig.frontend_url}/invite/${params.code}` : null,
      expiresAt: params.expiresAt ? params.expiresAt.toISOString() : null,
      actorId: params.actorId.toString()
    }

    for (const member of channel.members) {
      emitToUser(member.userId, 'channel_link_updated', payload)
    }
  } catch (err) {
    console.error('[channel.events] emitChannelLinkUpdated thất bại:', err)
  }
}

/**
 * Bắn socket `channel_pin_updated` tới room `channel:{channelId}`.
 *
 * Vì sao DÙNG `Socket_Room.channel(channelId)` (khác với `emitChannelMembersUpdated`):
 * - Thay đổi ghim chỉ ảnh hưởng tới phần hiển thị ngay trong channel đang xem
 *   (thanh pin + icon 📌 trên tin nhắn) → chỉ user ĐANG MỞ channel mới cần biết.
 * - User chưa mở channel sẽ tự gọi `GET /channels/:id/pins` khi vào channel
 *   → không cần nhận event, tránh emit tới toàn bộ member.
 *
 * Room channel chỉ có socket của user đang mở channel đó
 * (`join_channel` → join, `leave_channel` → leave).
 */
export const emitChannelPinUpdated = (channelId: bigint, payload: ChannelPinUpdatedPayload): void => {
  const io = getIO()
  if (!io) return

  io.to(Socket_Room.channel(channelId.toString())).emit('channel_pin_updated', payload)
}

/**
 * Bắn socket `message_recalled` tới room `channel:{channelId}`.
 *
 * Cùng lý do với pin/reaction: chỉ user đang mở channel cần thấy tin biến mất ngay.
 * KHÔNG đi qua `receive_message` → không tăng unread, không tạo preview.
 */
export const emitMessageRecalled = (channelId: bigint, payload: MessageRecalledPayload): void => {
  const io = getIO()
  if (!io) return

  io.to(Socket_Room.channel(channelId.toString())).emit('message_recalled', payload)
}

/**
 * Bắn socket `message_edited` tới room `channel:{channelId}`.
 *
 * Cùng lý do với recall/reaction: chỉ user đang mở channel cần thấy tin đổi ngay.
 * KHÔNG đi qua `receive_message` → không tăng unread, không tạo preview.
 */
export const emitMessageEdited = (channelId: bigint, payload: MessageEditedPayload): void => {
  const io = getIO()
  if (!io) return

  io.to(Socket_Room.channel(channelId.toString())).emit('message_edited', payload)
}

/**
 * Bắn socket `message_reaction_updated` tới room `channel:{channelId}`.
 *
 * Vì sao dùng room channel (giống `emitChannelPinUpdated`):
 * - Chỉ user ĐANG MỞ channel mới cần thấy chip cảm xúc đổi ngay.
 * - Không đi qua `receive_message` → không tăng unread, không tạo preview/notification.
 */
export const emitMessageReactionUpdated = (channelId: bigint, payload: MessageReactionUpdatedPayload): void => {
  const io = getIO()
  if (!io) return

  io.to(Socket_Room.channel(channelId.toString())).emit('message_reaction_updated', payload)
}

/**
 * Flow: Người dùng tạo kênh mới trong workspace.
 *
 * → Emit `channel_created` cho:
 *   1. Người tạo (`creatorId`): sidebar của họ phải hiện kênh mới ngay
 *      (`GET /workspaces/:id` chỉ trả channel mà user là member ACTIVE).
 *   2. OWNER(s) workspace: cây "Tổng thành viên" hiển thị **toàn bộ** channel
 *      của workspace (kể cả kênh họ chưa join) → cũng phải refresh.
 *
 * Vì sao KHÔNG emit cho member thường:
 * - `GET /workspaces/:id` lọc channel theo `members.length > 0` với member = chính user
 *   → member thường vẫn KHÔNG thấy kênh mới cho tới khi join → invalidate vô ích.
 *
 * Không tạo notification: kênh mới không ảnh hưởng quyền của ai đang có.
 */
export const emitChannelCreated = async (params: {
  channelId: bigint
  workspaceId: bigint
  creatorId: bigint
}): Promise<void> => {
  try {
    const [workspace, ownerMembers] = await Promise.all([
      databaseServices.prisma.workspace.findUnique({
        where: { id: params.workspaceId, deletedAt: null },
        select: { ownerId: true }
      }),
      databaseServices.prisma.workspaceMember.findMany({
        where: {
          workspaceId: params.workspaceId,
          role: WorkspaceMemberRole.OWNER,
          status: MemberStatus.ACTIVE
        },
        select: { userId: true }
      })
    ])

    // Người tạo + owner(s) workspace.
    const targets = new Set<bigint>(ownerMembers.map((m) => m.userId))
    if (workspace?.ownerId) targets.add(workspace.ownerId)
    targets.add(params.creatorId)

    for (const userId of targets) {
      emitToUser(userId, 'channel_created', {
        channelId: params.channelId.toString(),
        workspaceId: params.workspaceId.toString()
      })
    }
  } catch (err) {
    console.error('[channel.events] emitChannelCreated thất bại:', err)
  }
}

const getChannelRole = async (
  channelId: string | number | bigint | null,
  userId: bigint | string | number
): Promise<ChannelMemberRole | null> => {
  if (channelId === null || channelId === undefined) return null

  const context = await getChannelPermissionContext(channelId, userId)
  return context?.member?.role ?? null
}

const getWorkspaceRole = async (
  workspaceId: string | number | bigint | null,
  userId: bigint | string | number
): Promise<WorkspaceMemberRole | null> => {
  if (workspaceId === null || workspaceId === undefined) return null

  const member = await databaseServices.prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: {
        workspaceId: BigInt(workspaceId),
        userId: BigInt(userId)
      }
    },
    select: { role: true, status: true }
  })

  if (!member || member.status !== MemberStatus.ACTIVE) return null

  return member.role as WorkspaceMemberRole
}

const getChannelContext = async (channelId: bigint): Promise<ChannelEventBase> => {
  const [channel, activeInvite] = await Promise.all([
    databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
      select: { id: true, name: true, workspaceId: true }
    }),
    databaseServices.prisma.channelInvite.findFirst({
      where: { channelId, status: ChannelInviteStatus.ACTIVE },
      select: { code: true }
    })
  ])

  return {
    channelId: channel?.id.toString() ?? channelId.toString(),
    channelName: channel?.name ?? null,
    workspaceId: channel?.workspaceId ? channel.workspaceId.toString() : null,
    inviteToken: activeInvite?.code ?? null
  }
}

/**
 * Flow: Admin gửi lời mời vào channel.
 *
 * → User được mời nhận toast "Bạn được mời vào kênh X" + sidebar refresh.
 */
export const notifyChannelInvited = async (params: {
  channelId: bigint
  userId: bigint
  invitedById: bigint
}): Promise<void> => {
  try {
    const [ctx, inviter] = await Promise.all([getChannelContext(params.channelId), getUserBrief(params.invitedById)])

    // 1. Tạo notification trong DB + emit socket
    await pushNotification({
      userId: params.userId,
      type: NotificationType.CHANNEL_INVITED,
      title: `Bạn được mời vào kênh ${ctx.channelName ?? 'kênh chat'}`,
      body: `${inviter.name} đã mời bạn vào ${ctx.channelName ?? 'kênh chat'}`,
      actorId: params.invitedById,
      channelId: params.channelId,
      workspaceId: ctx.workspaceId ? BigInt(ctx.workspaceId) : null,
      metadata: { invitedById: params.invitedById.toString(), inviteToken: ctx.inviteToken }
    })

    // 2. Event realtime cũ (giữ lại để client invalidate cache)
    emitToUser(params.userId, 'channel_invited', {
      ...ctx,
      type: 'invite',
      invitedById: inviter.id,
      invitedByName: inviter.name,
      invitedByAvatar: inviter.avatar
    })
  } catch (err) {
    console.error('[channel.events] notifyChannelInvited thất bại:', err)
  }
}

/**
 * Flow: Admin thu hồi lời mời.
 *
 * → User bị thu hồi gỡ được trạng thái "đang được mời".
 */
export const notifyChannelInviteRevoked = async (params: {
  channelId: bigint
  userId: bigint
  revokedById: bigint
}): Promise<void> => {
  try {
    const [ctx, revoker] = await Promise.all([getChannelContext(params.channelId), getUserBrief(params.revokedById)])

    await notificationServices.deleteChannelInviteNotifications(params.userId, params.channelId)

    emitToUser(params.userId, 'channel_invite_revoked', {
      ...ctx,
      type: 'invite',
      revokedById: revoker.id,
      revokedByName: revoker.name
    })
  } catch (err) {
    console.error('[channel.events] notifyChannelInviteRevoked thất bại:', err)
  }
}

/**
 * Flow: User accept lời mời (PENDING_INVITE → ACTIVE).
 *
 * → B (người accept): xoá notification CHANNEL_INVITED cũ (tránh kẹt 2 dòng
 *   INVITED + ACCEPTED) + nhận notification ACCEPTED + socket
 *   `channel_invite_resolved` để đồng bộ các TAB/THIẾT BỊ KHÁC của chính B
 *   (tab khác đang hiển thị trạng thái "đang được mời" cũ).
 * → A (toàn bộ ADMIN ACTIVE, trừ B): nhận notification "B đã tham gia kênh X"
 *   (type CHANNEL_INVITE_ACCEPTED, actorId = B) + socket riêng
 *   `channel_invite_withdrawn` (action = 'accepted') để refresh
 *   `ChannelRequestList` + `channelDetail` + toast. Tách khỏi
 *   `channel_invite_resolved` của B để client không phải check actorId.
 */
export const notifyChannelInviteAccepted = async (params: { channelId: bigint; userId: bigint }): Promise<void> => {
  try {
    const [ctx, acceptor] = await Promise.all([getChannelContext(params.channelId), getUserBrief(params.userId)])

    // Xoá "Bạn được mời vào kênh..." của B — invite đã xong, giữ lại sẽ kẹt
    // 2 dòng INVITED + ACCEPTED (rác + sai trạng thái "đang được mời").
    await notificationServices.deleteChannelInviteNotifications(params.userId, params.channelId)

    await pushNotification({
      userId: params.userId,
      type: NotificationType.CHANNEL_INVITE_ACCEPTED,
      title: `Bạn đã được thêm vào kênh ${ctx.channelName ?? 'kênh chat'}`,
      body: `Bạn đã được thêm vào kênh ${ctx.channelName ?? 'kênh chat'}`,
      actorId: params.userId,
      channelId: params.channelId,
      workspaceId: ctx.workspaceId ? BigInt(ctx.workspaceId) : null,
      metadata: { inviteToken: ctx.inviteToken }
    })

    const resolvedPayload = {
      ...ctx,
      type: 'invite',
      status: 'ACTIVE',
      action: 'accepted',
      actorId: params.userId.toString(),
      actorName: acceptor.name
    }

    emitToUser(params.userId, 'channel_invite_resolved', resolvedPayload)

    // ---- Báo cho A (toàn bộ ADMIN ACTIVE của channel, trừ chính B) ----
    const adminIds = await getChannelAdminIds(params.channelId, params.userId)
    if (adminIds.length === 0) return

    await Promise.all(
      adminIds.map((adminId) =>
        pushNotification({
          userId: adminId,
          type: NotificationType.CHANNEL_INVITE_ACCEPTED,
          title: `${acceptor.name} đã tham gia ${ctx.channelName ?? 'kênh chat'}`,
          body: `${acceptor.name} đã chấp nhận lời mời vào ${ctx.channelName ?? 'kênh chat'}`,
          actorId: params.userId,
          channelId: params.channelId,
          workspaceId: ctx.workspaceId ? BigInt(ctx.workspaceId) : null,
          metadata: { inviteToken: ctx.inviteToken }
        })
      )
    )

    emitToInviteAdmins(adminIds, resolvedPayload)
  } catch (err) {
    console.error('[channel.events] notifyChannelInviteAccepted thất bại:', err)
  }
}

/**
 * Flow: User từ chối lời mời (PENDING_INVITE → LEFT).
 *
 * → B (người từ chối): xoá notification CHANNEL_INVITED cũ + socket
 *   `channel_invite_resolved` để đồng bộ các tab/thiết bị khác của chính B.
 * → A (toàn bộ ADMIN ACTIVE, trừ B): nhận notification "B đã từ chối lời mời
 *   vào kênh X" (tái dùng type CHANNEL_INVITE_REVOKED để khỏi thêm
 *   enum/migration — ngữ nghĩa chung là "invite không còn hiệu lực",
 *   actorId = B) + socket riêng `channel_invite_withdrawn` (action = 'rejected')
 *   để refresh `ChannelRequestList` + toast. Tách khỏi
 *   `channel_invite_resolved` của B để client không phải check actorId.
 */
export const notifyChannelInviteRejected = async (params: { channelId: bigint; userId: bigint }): Promise<void> => {
  try {
    const [ctx, rejector] = await Promise.all([getChannelContext(params.channelId), getUserBrief(params.userId)])

    // Xoá "Bạn được mời vào kênh..." của B — invite đã đóng (LEFT).
    await notificationServices.deleteChannelInviteNotifications(params.userId, params.channelId)

    const resolvedPayload = {
      ...ctx,
      type: 'invite',
      status: 'LEFT',
      action: 'rejected',
      actorId: params.userId.toString(),
      actorName: rejector.name
    }

    emitToUser(params.userId, 'channel_invite_resolved', resolvedPayload)

    // ---- Báo cho A (toàn bộ ADMIN ACTIVE của channel, trừ chính B) ----
    const adminIds = await getChannelAdminIds(params.channelId, params.userId)
    if (adminIds.length === 0) return

    await Promise.all(
      adminIds.map((adminId) =>
        pushNotification({
          userId: adminId,
          type: NotificationType.CHANNEL_INVITE_REVOKED,
          title: `${rejector.name} đã từ chối lời mời vào ${ctx.channelName ?? 'kênh chat'}`,
          body: `${rejector.name} đã từ chối lời mời vào ${ctx.channelName ?? 'kênh chat'}`,
          actorId: params.userId,
          channelId: params.channelId,
          workspaceId: ctx.workspaceId ? BigInt(ctx.workspaceId) : null,
          metadata: { inviteToken: ctx.inviteToken }
        })
      )
    )

    emitToInviteAdmins(adminIds, resolvedPayload)
  } catch (err) {
    console.error('[channel.events] notifyChannelInviteRejected thất bại:', err)
  }
}

/**
 * Flow: User gửi yêu cầu tham gia channel (PENDING_REQUEST).
 *
 * → B (người gửi): nhận notification "Bạn đã gửi yêu cầu..." + socket
 *   `channel_request_sent` để đồng bộ các TAB/THIẾT BỊ KHÁC của chính B
 *   (tab khác đang hiển thị nút "Tham gia" cũ → bấm lại sẽ lỗi
 *   "Bạn đã gửi yêu cầu tham gia channel này trước đó").
 * → A (ADMIN của channel): nhận notification "B xin vào kênh X" + socket
 *   `channel_request_withdrawn` (action = 'requested') để refresh
 *   `ChannelRequestList` + toast.
 */
export const notifyChannelRequestSent = async (params: { channelId: bigint; userId: bigint }): Promise<void> => {
  try {
    const [ctx, requester] = await Promise.all([getChannelContext(params.channelId), getUserBrief(params.userId)])

    await pushNotification({
      userId: params.userId,
      type: NotificationType.CHANNEL_REQUEST_SENT,
      title: `Bạn đã gửi yêu cầu tham gia ${ctx.channelName ?? 'kênh chat'}`,
      body: `Yêu cầu tham gia ${ctx.channelName ?? 'kênh chat'} của bạn đã được gửi đi`,
      actorId: params.userId,
      channelId: params.channelId,
      workspaceId: ctx.workspaceId ? BigInt(ctx.workspaceId) : null,
      metadata: { requestedById: params.userId.toString(), inviteToken: ctx.inviteToken }
    })

    emitToUser(params.userId, 'channel_request_sent', {
      ...ctx,
      type: 'join',
      status: 'PENDING_REQUEST',
      action: 'requested',
      actorId: params.userId.toString()
    })

    // ---- Báo cho A (toàn bộ ADMIN ACTIVE của channel, trừ chính B) ----
    const adminIds = await getChannelAdminIds(params.channelId, params.userId)
    if (adminIds.length === 0) return

    await Promise.all(
      adminIds.map((adminId) =>
        pushNotification({
          userId: adminId,
          type: NotificationType.CHANNEL_REQUEST_SENT,
          title: `${requester.name} xin tham gia ${ctx.channelName ?? 'kênh chat'}`,
          body: `${requester.name} vừa gửi yêu cầu tham gia ${ctx.channelName ?? 'kênh chat'}`,
          actorId: params.userId,
          channelId: params.channelId,
          workspaceId: ctx.workspaceId ? BigInt(ctx.workspaceId) : null,
          metadata: { requestedById: params.userId.toString(), inviteToken: ctx.inviteToken }
        })
      )
    )

    emitToChannelAdmins(adminIds, {
      ...ctx,
      type: 'join',
      status: 'PENDING_REQUEST',
      action: 'requested',
      actorId: params.userId.toString(),
      requesterId: requester.id,
      requesterName: requester.name,
      requesterAvatar: requester.avatar
    })
  } catch (err) {
    console.error('[channel.events] notifyChannelRequestSent thất bại:', err)
  }
}

/**
 * Flow: User hủy yêu cầu tham gia channel (PENDING_REQUEST → CANCELED).
 *
 * → B (người hủy): xoá notification "đã gửi yêu cầu" của chính B + socket
 *   `channel_request_cancelled` để đồng bộ các tab/thiết bị khác của B
 *   (nút "Hủy yêu cầu" → "Tham gia"). Giữ lại sẽ khiến B thấy
 *   "đang chờ được duyệt" trong khi đã hủy → sai trạng thái.
 *   (Tương tự notifyChannelInviteRevoked → xoá notification CHANNEL_INVITED.)
 * → A (ADMIN của channel): xoá notification "B xin vào kênh X" + socket
 *   `channel_request_withdrawn` để refresh `ChannelRequestList` (gỡ B khỏi
 *   list duyệt). Nếu không xoá, A vẫn thấy "B xin tham gia" trong khi B đã
 *   rút → bấm Duyệt sẽ lỗi "không có yêu cầu tham gia".
 */
export const notifyChannelRequestCancelled = async (params: { channelId: bigint; userId: bigint }): Promise<void> => {
  try {
    const [ctx, requester] = await Promise.all([getChannelContext(params.channelId), getUserBrief(params.userId)])

    await notificationServices.deleteChannelRequestSentNotifications(params.userId, params.channelId)

    emitToUser(params.userId, 'channel_request_cancelled', {
      ...ctx,
      type: 'join',
      status: 'CANCELED',
      action: 'cancelled',
      actorId: params.userId.toString()
    })

    // ---- Gỡ ở phía A (toàn bộ ADMIN ACTIVE của channel, trừ chính B) ----
    const adminIds = await getChannelAdminIds(params.channelId, params.userId)
    if (adminIds.length === 0) return

    await notificationServices.deleteChannelRequestReceivedNotifications(adminIds, params.channelId, params.userId)

    emitToChannelAdmins(adminIds, {
      ...ctx,
      type: 'join',
      status: 'CANCELED',
      action: 'cancelled',
      actorId: params.userId.toString(),
      requesterId: requester.id,
      requesterName: requester.name
    })
  } catch (err) {
    console.error('[channel.events] notifyChannelRequestCancelled thất bại:', err)
  }
}

/**
 * Flow: Admin duyệt yêu cầu tham gia (PENDING_REQUEST → ACTIVE).
 *
 * → B (người xin): nhận notification + socket `channel_request_resolved`
 *   (toast "đã được duyệt" + refresh sidebar).
 * → A (toàn bộ ADMIN, gồm cả tab khác của chính người duyệt): xoá
 *   notification "B xin vào" + socket `channel_request_withdrawn` để gỡ B
 *   khỏi `ChannelRequestList`. Tái dùng event withdrawn sẵn có nên client A
 *   không cần thêm handler mới.
 */
export const notifyChannelJoinApproved = async (params: {
  channelId: bigint
  userId: bigint
  approvedById: bigint
}): Promise<void> => {
  try {
    const [ctx, approver, requester] = await Promise.all([
      getChannelContext(params.channelId),
      getUserBrief(params.approvedById),
      getUserBrief(params.userId)
    ])

    // Xoá "Bạn đã gửi yêu cầu..." của B — request đã xong, giữ lại sẽ khiến
    // chuông B tồn 2 dòng SENT + APPROVED cho cùng 1 channel (rác + sai trạng
    // thái "đang chờ" trong khi đã ACTIVE). Chỉ giữ lại dòng kết quả bên dưới.
    await notificationServices.deleteChannelRequestSentNotifications(params.userId, params.channelId)

    await pushNotification({
      userId: params.userId,
      type: NotificationType.CHANNEL_REQUEST_APPROVED,
      title: `Yêu cầu tham gia ${ctx.channelName ?? 'kênh chat'} đã được duyệt`,
      body: `${approver.name} đã duyệt yêu cầu tham gia của bạn`,
      actorId: params.approvedById,
      channelId: params.channelId,
      workspaceId: ctx.workspaceId ? BigInt(ctx.workspaceId) : null,
      metadata: { inviteToken: ctx.inviteToken }
    })

    emitToUser(params.userId, 'channel_request_resolved', {
      ...ctx,
      type: 'join',
      status: 'ACTIVE',
      action: 'approved',
      resolvedById: approver.id,
      resolvedByName: approver.name
    })

    // ---- Đồng bộ phía A: request đã xong → gỡ khỏi list duyệt của mọi admin ----
    const adminIds = await getChannelAdminIds(params.channelId)
    if (adminIds.length === 0) return

    await notificationServices.deleteChannelRequestReceivedNotifications(adminIds, params.channelId, params.userId)

    emitToChannelAdmins(adminIds, {
      ...ctx,
      type: 'join',
      status: 'ACTIVE',
      action: 'approved',
      actorId: params.userId.toString(),
      requesterId: requester.id,
      requesterName: requester.name
    })
  } catch (err) {
    console.error('[channel.events] notifyChannelJoinApproved thất bại:', err)
  }
}

/**
 * Flow: Admin từ chối yêu cầu tham gia (PENDING_REQUEST → LEFT).
 *
 * → B (người xin): nhận notification + socket `channel_request_resolved`
 *   (toast "bị từ chối").
 * → A (toàn bộ ADMIN): xoá notification "B xin vào" + socket
 *   `channel_request_withdrawn` để gỡ B khỏi `ChannelRequestList`.
 */
export const notifyChannelJoinRejected = async (params: {
  channelId: bigint
  userId: bigint
  rejectedById: bigint
}): Promise<void> => {
  try {
    const [ctx, rejecter, requester] = await Promise.all([
      getChannelContext(params.channelId),
      getUserBrief(params.rejectedById),
      getUserBrief(params.userId)
    ])

    // Xoá "Bạn đã gửi yêu cầu..." của B — request đã xong (bị từ chối), giữ
    // lại sẽ khiến chuông B tồn 2 dòng SENT + REJECTED (rác + sai trạng thái).
    await notificationServices.deleteChannelRequestSentNotifications(params.userId, params.channelId)

    await pushNotification({
      userId: params.userId,
      type: NotificationType.CHANNEL_REQUEST_REJECTED,
      title: `Yêu cầu tham gia ${ctx.channelName ?? 'kênh chat'} bị từ chối`,
      body: `${rejecter.name} đã từ chối yêu cầu tham gia của bạn`,
      actorId: params.rejectedById,
      channelId: params.channelId,
      workspaceId: ctx.workspaceId ? BigInt(ctx.workspaceId) : null,
      metadata: { inviteToken: ctx.inviteToken }
    })

    emitToUser(params.userId, 'channel_request_resolved', {
      ...ctx,
      type: 'join',
      status: 'LEFT',
      action: 'rejected',
      resolvedById: rejecter.id,
      resolvedByName: rejecter.name
    })

    // ---- Đồng bộ phía A: request đã xong → gỡ khỏi list duyệt của mọi admin ----
    const adminIds = await getChannelAdminIds(params.channelId)
    if (adminIds.length === 0) return

    await notificationServices.deleteChannelRequestReceivedNotifications(adminIds, params.channelId, params.userId)

    emitToChannelAdmins(adminIds, {
      ...ctx,
      type: 'join',
      status: 'LEFT',
      action: 'rejected',
      actorId: params.userId.toString(),
      requesterId: requester.id,
      requesterName: requester.name
    })
  } catch (err) {
    console.error('[channel.events] notifyChannelJoinRejected thất bại:', err)
  }
}

/**
 * Lấy toàn bộ member ACTIVE trong channel (kèm role của chính user đó).
 *
 * Dùng cho notification gửi tới TẤT CẢ member (đổi thông tin / đổi riêng tư kênh).
 */
const getChannelActiveMembers = async (channelId: bigint): Promise<{ userId: bigint; role: ChannelMemberRole }[]> => {
  const members = await databaseServices.prisma.channelMember.findMany({
    where: {
      channelId,
      status: MemberStatus.ACTIVE
    },
    select: { userId: true, role: true }
  })

  return members.map((m) => ({ userId: m.userId, role: m.role as ChannelMemberRole }))
}

/**
 * Flow: Admin cập nhật thông tin kênh (tên / mô tả / category) hoặc đổi riêng tư (public ↔ private).
 *
 * → Tất cả member ACTIVE của channel nhận 1 dòng notification trong chuông
 *   + socket `channel_updated` (mở rộng payload với `action` để client biết
 *   đây là đổi quyền hay đổi thông tin → toast tương ứng).
 *
 * Vì sao dùng `Promise.all` + `pushNotification` từng user
 * - `metadata` cần `workspaceRole` / `channelRole` RIÊNG của từng người (khác nhau theo user)
 *   → dùng để `NotificationBell` nhảy vào đúng kênh với đúng quyền (như flow A1/A2).
 * - Số lượng query phụ vẫn O(1): lấy `workspaceRole` của toàn bộ member bằng 1 query.
 *
 * Vì sao loại trừ chính actor khỏi notification:
 * - Người vừa bấm "Lưu" đã tự thấy thay đổi ngay trên UI → báo lại chỉ gây nhiễu.
 *   (Socket vẫn emit cho actor để UI của chính họ cập nhật.)
 */
export const notifyChannelUpdated = async (params: {
  channelId: bigint
  actorId: bigint
  /** `privacy_updated` = đổi public ↔ private · `info_updated` = đổi tên / mô tả / category */
  action: 'privacy_updated' | 'info_updated'
  /** Trạng thái riêng tư MỚI của channel (dùng cho cả 2 nhánh) */
  isPrivate: boolean
  /** Danh sách field đã đổi (chỉ dùng khi `action = 'info_updated'`) */
  changedFields?: string[]
}): Promise<void> => {
  try {
    const [ctx, actor, members] = await Promise.all([
      getChannelContext(params.channelId),
      getUserBrief(params.actorId),
      getChannelActiveMembers(params.channelId)
    ])

    if (members.length === 0) return

    const isPrivacy = params.action === 'privacy_updated'
    const channelLabel = ctx.channelName ?? 'kênh chat'

    const title = isPrivacy
      ? params.isPrivate
        ? `${channelLabel} đã chuyển sang riêng tư`
        : `${channelLabel} đã chuyển sang công khai`
      : `${channelLabel} đã được cập nhật`

    const body = isPrivacy
      ? `${actor.name} đã ${params.isPrivate ? 'chuyển kênh sang riêng tư' : 'mở kênh công khai cho mọi người'}`
      : `${actor.name} đã cập nhật thông tin của ${channelLabel}`

    // Workspace role của TỪNG member — 1 query duy nhất cho toàn bộ kênh.
    const memberIds = members.map((m) => m.userId)
    const workspaceMembers = ctx.workspaceId
      ? await databaseServices.prisma.workspaceMember.findMany({
          where: {
            workspaceId: BigInt(ctx.workspaceId),
            userId: { in: memberIds },
            status: MemberStatus.ACTIVE
          },
          select: { userId: true, role: true }
        })
      : []

    const workspaceRoleMap = new Map<string, WorkspaceMemberRole>(
      workspaceMembers.map((wm) => [wm.userId.toString(), wm.role as WorkspaceMemberRole])
    )

    // 1. Notification cho TẤT CẢ member TRỪ actor
    const notifiedIds = memberIds.filter((id) => id !== params.actorId)

    await Promise.all(
      notifiedIds.map(async (userId) => {
        const member = members.find((m) => m.userId === userId)
        const workspaceRole = workspaceRoleMap.get(userId.toString()) ?? WorkspaceMemberRole.MEMBER

        await pushNotification({
          userId,
          type: isPrivacy ? NotificationType.CHANNEL_PRIVACY_UPDATED : NotificationType.CHANNEL_INFO_UPDATED,
          title,
          body,
          actorId: params.actorId,
          channelId: params.channelId,
          workspaceId: ctx.workspaceId ? BigInt(ctx.workspaceId) : null,
          metadata: {
            channelName: ctx.channelName,
            workspaceRole,
            channelRole: member?.role ?? ChannelMemberRole.MEMBER,
            isPrivate: params.isPrivate,
            action: params.action,
            changedFields: params.changedFields ?? [],
            actorId: params.actorId.toString(),
            actorName: actor.name
          }
        })
      })
    )

    // 2. Socket `channel_updated` cho TẤT CẢ member (kể cả actor) → UI tự cập nhật
    //    + client bắn toast khi `action` có mặt.
    for (const member of members) {
      emitToUser(member.userId, 'channel_updated', {
        id: ctx.channelId,
        name: ctx.channelName ?? '',
        isPrivate: params.isPrivate,
        role: member.role,
        workspaceId: ctx.workspaceId,
        action: params.action,
        changedFields: params.changedFields ?? [],
        actorId: actor.id,
        actorName: actor.name
      })
    }
  } catch (err) {
    console.error('[channel.events] notifyChannelUpdated thất bại:', err)
  }
}

/**
 * Flow: Owner channel cấp / gỡ quyền ADMIN cho thành viên.
 *
 * → Người bị đổi quyền nhận notification (type CHANNEL_ROLE_GRANTED /
 *   CHANNEL_ROLE_REVOKED, actorId = người thực hiện) + socket
 *   `channel_role_updated` để toast realtime + refresh chuông.
 *
 * Không báo cho các admin khác: họ tự thấy role mới trong danh sách member
 * (đã refresh qua `channel_member_role_updated`).
 */
export const notifyChannelMemberRoleUpdated = async (params: {
  channelId: bigint
  targetUserId: bigint
  actorId: bigint
  newRole: ChannelMemberRole
}): Promise<void> => {
  try {
    const ctx = await getChannelContext(params.channelId)

    const [actor, workspaceRole, channelRole] = await Promise.all([
      getUserBrief(params.actorId),
      getWorkspaceRole(ctx.workspaceId, params.targetUserId),
      getChannelRole(ctx.channelId, params.targetUserId)
    ])

    const isGranted = params.newRole === ChannelMemberRole.ADMIN

    await pushNotification({
      userId: params.targetUserId,
      type: isGranted ? NotificationType.CHANNEL_ROLE_GRANTED : NotificationType.CHANNEL_ROLE_REVOKED,
      title: isGranted
        ? `Bạn được cấp quyền quản trị ${ctx.channelName ?? 'kênh chat'}`
        : `Bạn bị gỡ quyền quản trị ${ctx.channelName ?? 'kênh chat'}`,
      body: isGranted
        ? `${actor.name} đã cấp cho bạn quyền quản trị ${ctx.channelName ?? 'kênh chat'}`
        : `${actor.name} đã gỡ quyền quản trị của bạn ở ${ctx.channelName ?? 'kênh chat'}`,
      actorId: params.actorId,
      channelId: params.channelId,
      workspaceId: ctx.workspaceId ? BigInt(ctx.workspaceId) : null,
      metadata: {
        channelName: ctx.channelName,
        workspaceRole,
        channelRole,
        role: params.newRole,
        action: isGranted ? 'granted' : 'revoked'
      }
    })

    emitToUser(params.targetUserId, 'channel_role_updated', {
      ...ctx,
      role: params.newRole,
      action: isGranted ? 'granted' : 'revoked',
      actorId: actor.id,
      actorName: actor.name
    })
  } catch (err) {
    console.error('[channel.events] notifyChannelMemberRoleUpdated thất bại:', err)
  }
}

/**
 * Kick thành viên khỏi channel (Phase 2).
 *
 * - Tạo notification `CHANNEL_MEMBER_KICKED` cho người bị kick.
 * - Emit `channel_member_kicked` riêng cho người bị kick.
 * - Emit `channel_member_removed` cho các member còn lại (tái dùng
 *   `emitChannelMembersUpdated` ở controller).
 */
/**
 * Bắn socket `channel_cleared` tới CHÍNH user vừa "xóa cuộc trò chuyện" (room `user:{id}`).
 *
 * Chỉ đồng bộ các tab / thiết bị khác của người xóa:
 * - Người kia (B) không nhận event vì lịch sử của B không đổi.
 * - Dùng room `user:{id}` thay vì room channel vì tab khác của A có thể đang
 *   ở sidebar, không mở channel.
 *
 * Payload: `{ channelId, clearedUpToMessageId }` → client invalidate list tin
 * nhắn + sidebar, và chặn handler khác làm hiện lại tin đã ẩn.
 */
export const emitChannelCleared = (userId: bigint, payload: ChannelClearedPayload): void => {
  emitToUser(userId, 'channel_cleared', payload)
}

export const notifyChannelMemberKicked = async (params: {
  channelId: bigint
  targetUserId: bigint
  actorId: bigint
}): Promise<void> => {
  try {
    const ctx = await getChannelContext(params.channelId)
    const actor = await getUserBrief(params.actorId)

    await pushNotification({
      userId: params.targetUserId,
      type: NotificationType.CHANNEL_MEMBER_KICKED,
      title: `Bạn đã bị xóa khỏi kênh ${ctx.channelName ?? 'kênh chat'}`,
      body: `${actor.name} đã xóa bạn khỏi ${ctx.channelName ?? 'kênh chat'}`,
      actorId: params.actorId,
      channelId: params.channelId,
      workspaceId: ctx.workspaceId ? BigInt(ctx.workspaceId) : null,
      metadata: {
        channelName: ctx.channelName,
        action: 'kicked'
      }
    })

    emitToUser(params.targetUserId, 'channel_member_kicked', {
      ...ctx,
      type: 'member',
      userId: params.targetUserId.toString(),
      kickedById: actor.id,
      kickedByName: actor.name
    })
  } catch (err) {
    console.error('[channel.events] notifyChannelMemberKicked thất bại:', err)
  }
}

/**
 * Bắn socket `channel_deleted` tới toàn bộ member ACTIVE của kênh vừa đóng.
 *
 * Không dùng `Socket_Room.channel` vì user đang ở sidebar / tab khác cũng phải
 * biết kênh đã biến mất. Kênh đã bị đánh cờ `deletedAt` nên context truyền vào
 * từ kết quả `closeChannel` thay vì query lại channel.
 */
export const emitChannelDeleted = async (params: {
  channelId: bigint
  channelName: string | null
  workspaceId: string | null
  actorId: bigint
}): Promise<void> => {
  try {
    const [actor, members] = await Promise.all([
      getUserBrief(params.actorId),
      databaseServices.prisma.channelMember.findMany({
        where: { channelId: params.channelId, status: MemberStatus.ACTIVE },
        select: { userId: true }
      })
    ])

    const payload: ChannelDeletedPayload = {
      type: 'deleted',
      channelId: params.channelId.toString(),
      channelName: params.channelName,
      workspaceId: params.workspaceId,
      inviteToken: null,
      deletedById: actor.id,
      deletedByName: actor.name
    }

    for (const member of members) {
      emitToUser(member.userId, 'channel_deleted', payload)
    }
  } catch (err) {
    console.error('[channel.events] emitChannelDeleted thất bại:', err)
  }
}

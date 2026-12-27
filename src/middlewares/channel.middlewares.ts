import { NextFunction, Response } from 'express'
import {
  ChannelCreationPolicy,
  ChannelMemberRole,
  ChannelType,
  MemberStatus,
  WorkspaceMemberRole
} from '~/constants/enum'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import { AuthenticatedRequest } from '~/models/requests/user.requests'
import databaseServices from '~/services/database.services'
import { getChannelPermissionContext } from '~/services/redis.services'
import { isBlockedBetween } from '~/services/relation.services'

/**
 * Tầng 1: Resolve context phân quyền của user trong channel.
 *
 * - Channel không tồn tại → 404
 * - User không phải member ACTIVE → 403 "Bạn không phải thành viên của channel này"
 *
 * Gán vào req:
 * - `req.channelMember` = { role, status }
 * - `req.channel`       = { id, workspaceId, isPrivate }
 */
export const channelMemberValidator = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const channelIdRaw = req.params.channelId as string
  const { user_id } = req.decode_authorization

  if (!channelIdRaw || !user_id) {
    throw new ErrorWithStatus({
      message: 'Không tìm thấy channelId hoặc user_id',
      status: httpStatus.NOTFOUND
    })
  }

  const context = await getChannelPermissionContext(channelIdRaw, user_id)

  if (!context) {
    throw new ErrorWithStatus({
      message: 'Không tìm thấy channel',
      status: httpStatus.NOTFOUND
    })
  }

  // Chưa là member (hoặc member nhưng status ≠ ACTIVE) → không có quyền trên channel này
  if (!context.member) {
    throw new ErrorWithStatus({
      message: 'Bạn không phải thành viên của channel này',
      status: httpStatus.FORBIDDEN
    })
  }

  req.channelMember = {
    role: context.member.role,
    status: context.member.status
  }
  req.channel = context.channel

  next()
}

/**
 * Tầng 2: Quyền "quản lý thành viên" (mời bạn bè, gửi lời mời, tạo/thu hồi link).
 *
 * - OWNER/ADMIN → OK (mọi kênh)
 * - MEMBER → OK nếu kênh public, 403 nếu kênh private
 *
 * Yêu cầu `channelMemberValidator` chạy trước.
 */
export const canManageMembersValidator = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const { role } = req.channelMember ?? {}
  const { isPrivate } = req.channel ?? {}

  // Chưa resolve context → middleware sai thứ tự
  if (!role || isPrivate === undefined) {
    throw new ErrorWithStatus({
      message: 'Bạn không phải thành viên của channel này',
      status: httpStatus.FORBIDDEN
    })
  }

  // OWNER/ADMIN → mọi quyền, mọi kênh
  if (role === ChannelMemberRole.OWNER || role === ChannelMemberRole.ADMIN) {
    return next()
  }

  // MEMBER → chỉ được trên kênh public
  if (!isPrivate) {
    return next()
  }

  throw new ErrorWithStatus({
    message: 'Bạn không đủ quyền cho thao tác này trên channel',
    status: httpStatus.FORBIDDEN
  })
}

/**
 * Tầng 2b: chỉ kênh công khai mới dùng được link mời.
 *
 * Link mời chỉ có ý nghĩa với kênh public: người nhận link sẽ gửi yêu cầu tham
 * gia (`request-join`), mà route đó chặn kênh riêng tư (chỉ mời trực tiếp được).
 * Kênh riêng tư → 403 để không tạo ra link không dùng được.
 *
 * Yêu cầu `channelMemberValidator` chạy trước (đã set `req.channel.isPrivate`).
 */
export const publicChannelOnlyValidator = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const { isPrivate } = req.channel ?? {}

  if (isPrivate === undefined) {
    throw new ErrorWithStatus({
      message: 'Bạn không phải thành viên của channel này',
      status: httpStatus.FORBIDDEN
    })
  }

  if (isPrivate) {
    throw new ErrorWithStatus({
      message: 'Kênh riêng tư không hỗ trợ link mời',
      status: httpStatus.FORBIDDEN
    })
  }

  next()
}

/**
 * Tầng 3: Quyền "quản trị" channel — chỉ OWNER/ADMIN.
 *
 * Dùng chung cho các thao tác:
 * - Xem/duyệt lời mời & yêu cầu tham gia
 * - Sửa thông tin kênh: tên, mô tả, category, isPrivate, theme
 *
 * Quy tắc:
 * - OWNER/ADMIN → OK (mọi kênh, public hay private)
 * - MEMBER → 403 (kể cả kênh public)
 *
 * KHÁC `canManageMembersValidator`: middleware đó cho MEMBER mời bạn bè trên kênh public,
 * còn đây là quyền quản trị → chỉ ADMIN/OWNER.
 *
 * Yêu cầu `channelMemberValidator` chạy trước.
 */
export const requireChannelAdmin = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const { role } = req.channelMember ?? {}

  if (!role) {
    throw new ErrorWithStatus({
      message: 'Bạn không phải thành viên của channel này',
      status: httpStatus.FORBIDDEN
    })
  }

  if (role !== ChannelMemberRole.OWNER && role !== ChannelMemberRole.ADMIN) {
    throw new ErrorWithStatus({
      message: 'Bạn không đủ quyền cho thao tác này trên channel',
      status: httpStatus.FORBIDDEN
    })
  }

  next()
}

/**
 * Kiểm tra actor là OWNER của channel hiện tại.
 * Dùng cho API cấp/hạ ADMIN channel.
 *
 * Yêu cầu `channelMemberValidator` chạy trước.
 */
export const channelOwnerValidator = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const { role } = req.channelMember ?? {}

  if (!role) {
    throw new ErrorWithStatus({
      message: 'Bạn không phải thành viên của channel này',
      status: httpStatus.FORBIDDEN
    })
  }

  if (role !== ChannelMemberRole.OWNER) {
    throw new ErrorWithStatus({
      message: 'Chỉ owner channel được thực hiện thao tác này',
      status: httpStatus.FORBIDDEN
    })
  }

  next()
}

/**
 * Kiểm tra quyền tạo channel theo ChannelCreationPolicy của workspace.
 *
 * - OWNER_ONLY: chỉ workspace OWNER được tạo.
 * - ALL_MEMBERS: mọi workspace MEMBER ACTIVE được tạo.
 *
 * Gán vào req:
 * - `req.workspaceId`
 * - `req.workspaceMember`
 */
export const canCreateChannelValidator = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const { categoryId } = req.body as { categoryId?: string }
  const { user_id } = req.decode_authorization

  if (!categoryId || !user_id) {
    throw new ErrorWithStatus({
      message: 'Thiếu categoryId hoặc user_id',
      status: httpStatus.BAD_REQUESTED
    })
  }

  if (!/^\d+$/.test(categoryId)) {
    throw new ErrorWithStatus({
      message: 'Category không tồn tại',
      status: httpStatus.NOTFOUND
    })
  }

  const userId = BigInt(user_id)

  const category = await databaseServices.prisma.categoryChannel.findUnique({
    where: { id: BigInt(categoryId) },
    select: { workspaceId: true }
  })

  if (!category) {
    throw new ErrorWithStatus({
      message: 'Category không tồn tại',
      status: httpStatus.NOTFOUND
    })
  }

  const workspace = await databaseServices.prisma.workspace.findFirst({
    where: { id: category.workspaceId, deletedAt: null },
    select: {
      id: true,
      ownerId: true,
      channelCreationPolicy: true,
      members: {
        where: { userId, status: MemberStatus.ACTIVE },
        select: { role: true, status: true }
      }
    }
  })

  if (!workspace) {
    throw new ErrorWithStatus({
      message: 'Workspace không tồn tại',
      status: httpStatus.NOTFOUND
    })
  }

  const member = workspace.members[0]

  if (!member) {
    throw new ErrorWithStatus({
      message: 'Bạn không có quyền truy cập workspace này',
      status: httpStatus.FORBIDDEN
    })
  }

  if (workspace.channelCreationPolicy === ChannelCreationPolicy.OWNER_ONLY) {
    const isOwner = workspace.ownerId === userId || member.role === WorkspaceMemberRole.OWNER
    if (!isOwner) {
      throw new ErrorWithStatus({
        message: 'Bạn không đủ quyền tạo channel trong workspace này',
        status: httpStatus.FORBIDDEN
      })
    }
  }

  req.workspaceId = workspace.id.toString()
  req.workspaceMember = {
    role: member.role as WorkspaceMemberRole,
    status: member.status as MemberStatus
  }

  next()
}

/**
 * Kiểm tra channel tồn tại và user là member ACTIVE.
 * Dùng cho các route xem channel/messages/attachments.
 */
export const checkChannelExistAndUserIsMember = async (
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
) => {
  const channelIdRaw = req.params.channelId as string
  const { user_id } = req.decode_authorization

  if (!channelIdRaw || !user_id) {
    throw new ErrorWithStatus({
      message: 'Không tìm thấy channelId hoặc user_id',
      status: httpStatus.NOTFOUND
    })
  }

  const findChannel = await databaseServices.prisma.channel.findFirst({
    where: { id: BigInt(channelIdRaw), deletedAt: null },
    select: { id: true, workspaceId: true }
  })

  if (!findChannel) {
    throw new ErrorWithStatus({
      message: 'Không tìm thấy channel',
      status: httpStatus.NOTFOUND
    })
  }

  const findMemberInChannel = await databaseServices.prisma.channelMember.findUnique({
    where: { channelId_userId: { channelId: findChannel.id, userId: BigInt(user_id) } }
  })

  if (!findMemberInChannel || findMemberInChannel.status !== MemberStatus.ACTIVE) {
    throw new ErrorWithStatus({
      message: 'Bạn không phải thành viên của channel này',
      status: httpStatus.FORBIDDEN
    })
  }

  next()
}

/**
 * Kiểm tra channel tồn tại (không yêu cầu user là member).
 * Dùng cho các endpoint user tự thao tác với lời mời của chính mình.
 */
export const checkChannelExistOnly = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const channelIdRaw = req.params.channelId as string

  if (!channelIdRaw) {
    throw new ErrorWithStatus({
      message: 'Không tìm thấy channelId',
      status: httpStatus.NOTFOUND
    })
  }

  const findChannel = await databaseServices.prisma.channel.findFirst({
    where: { id: BigInt(channelIdRaw), deletedAt: null },
    select: { id: true, workspaceId: true, type: true, isPrivate: true }
  })

  if (!findChannel) {
    throw new ErrorWithStatus({
      message: 'Không tìm thấy channel',
      status: httpStatus.NOTFOUND
    })
  }

  next()
}

/**
 * Cổng cho route upload file vào channel (`POST /channels/:id/upload`, param tên `id`).
 *
 * - Channel tồn tại, chưa xoá.
 * - User là member ACTIVE.
 * - DM: 2 người chặn nhau (chiều nào) → 403 trung tính. Group channel không áp block
 *   (giống guard socket `send_message`).
 *
 * Đặt TRƯỚC middleware upload để không nhận file rồi mới báo lỗi.
 */
export const checkChannelUploadAccess = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const channelIdRaw = req.params.id as string
  const { user_id } = req.decode_authorization

  if (!channelIdRaw || !user_id) {
    throw new ErrorWithStatus({
      message: 'Không tìm thấy channelId hoặc user_id',
      status: httpStatus.NOTFOUND
    })
  }

  const userId = BigInt(user_id)
  const channel = await databaseServices.prisma.channel.findFirst({
    where: { id: BigInt(channelIdRaw), deletedAt: null },
    select: {
      id: true,
      type: true,
      members: {
        where: { userId },
        select: { status: true }
      }
    }
  })

  if (!channel) {
    throw new ErrorWithStatus({
      message: 'Không tìm thấy channel',
      status: httpStatus.NOTFOUND
    })
  }

  if (channel.members[0]?.status !== MemberStatus.ACTIVE) {
    throw new ErrorWithStatus({
      message: 'Bạn không phải thành viên của channel này',
      status: httpStatus.FORBIDDEN
    })
  }

  // Chỉ DM mới áp block: lấy người còn lại trong DM rồi kiểm tra 2 chiều.
  if (channel.type === ChannelType.DM) {
    const otherMember = await databaseServices.prisma.channelMember.findFirst({
      where: { channelId: channel.id, userId: { not: userId } },
      select: { userId: true }
    })

    if (otherMember && (await isBlockedBetween(userId, otherMember.userId))) {
      throw new ErrorWithStatus({
        message: 'Không thể thực hiện thao tác này',
        status: httpStatus.FORBIDDEN
      })
    }
  }

  next()
}

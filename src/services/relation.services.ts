import { FriendStatus } from '~/constants/enum'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import databaseServices from '~/services/database.services'

/**
 * Quan hệ giữa viewer và target, dùng chung cho UI (hiện nút Block/Unblock,
 * Add friend, Message...) và cho các guard phía server.
 *
 * Block là lớp phủ độc lập với Friend: BLOCKED_BY_ME / BLOCKED_ME được ưu tiên
 * trả về trước các trạng thái bạn bè.
 */
export enum UserRelation {
  SELF = 'SELF',
  FRIEND = 'FRIEND',
  BLOCKED_BY_ME = 'BLOCKED_BY_ME',
  BLOCKED_ME = 'BLOCKED_ME',
  REQUEST_PENDING = 'REQUEST_PENDING',
  STRANGER = 'STRANGER'
}

/**
 * Lấy quan hệ giữa 2 user theo góc nhìn của viewer.
 * - BLOCKED_BY_ME: viewer chặn target
 * - BLOCKED_ME: target chặn viewer (viewer không biết lý do, chỉ biết không tương tác được)
 * Nếu cả 2 cùng chặn nhau, ưu tiên BLOCKED_BY_ME vì đó là điều viewer tự kiểm soát được.
 */
export const getUserRelation = async (viewerId: bigint, targetId: bigint): Promise<UserRelation> => {
  if (viewerId === targetId) return UserRelation.SELF

  const [blocks, friendship] = await Promise.all([
    databaseServices.prisma.userBlock.findMany({
      where: {
        OR: [
          { blockerId: viewerId, blockedId: targetId },
          { blockerId: targetId, blockedId: viewerId }
        ]
      }
    }),
    databaseServices.prisma.friend.findFirst({
      where: {
        OR: [
          { requesterId: viewerId, addresseeId: targetId },
          { requesterId: targetId, addresseeId: viewerId }
        ]
      }
    })
  ])

  if (blocks.some((block) => block.blockerId === viewerId)) return UserRelation.BLOCKED_BY_ME
  if (blocks.length > 0) return UserRelation.BLOCKED_ME

  if (friendship?.status === FriendStatus.ACCEPTED) return UserRelation.FRIEND
  if (friendship?.status === FriendStatus.PENDING) return UserRelation.REQUEST_PENDING

  return UserRelation.STRANGER
}

/**
 * Kiểm tra có block theo chiều nào giữa 2 user không. Dùng cho guard
 * (gửi tin, mời kênh, forward, gửi lời mời kết bạn).
 */
export const isBlockedBetween = async (userIdA: bigint, userIdB: bigint): Promise<boolean> => {
  const block = await databaseServices.prisma.userBlock.findFirst({
    where: {
      OR: [
        { blockerId: userIdA, blockedId: userIdB },
        { blockerId: userIdB, blockedId: userIdA }
      ]
    },
    select: { blockerId: true }
  })
  return Boolean(block)
}

/**
 * Guard dùng chung: ném 403 nếu có block giữa 2 user.
 * Message hiển thị trung tính để phía bị chặn không biết ai chặn ai.
 */
export const assertNotBlocked = async (userIdA: bigint, userIdB: bigint): Promise<void> => {
  if (await isBlockedBetween(userIdA, userIdB)) {
    throw new ErrorWithStatus({
      message: 'Không thể thực hiện thao tác này',
      status: httpStatus.FORBIDDEN
    })
  }
}

/** Chặn: idempotent (upsert). Không chặn chính mình. */
export const blockUser = async (blockerId: bigint, blockedId: bigint): Promise<void> => {
  if (blockerId === blockedId) {
    throw new ErrorWithStatus({
      message: 'Bạn không thể chặn chính mình',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const target = await databaseServices.prisma.user.findUnique({
    where: { id: blockedId },
    select: { id: true }
  })
  if (!target) {
    throw new ErrorWithStatus({
      message: 'User không tồn tại',
      status: httpStatus.NOTFOUND
    })
  }

  await databaseServices.prisma.userBlock.upsert({
    where: { blockerId_blockedId: { blockerId, blockedId } },
    create: { blockerId, blockedId },
    update: {}
  })
}

/**
 * Bỏ chặn: chỉ xoá block của chính viewer. Không đụng Friend row
 * → quan hệ bạn bè / request / đoạn chat quay lại đúng trạng thái trước khi chặn.
 */
export const unblockUser = async (blockerId: bigint, blockedId: bigint): Promise<void> => {
  await databaseServices.prisma.userBlock.deleteMany({
    where: { blockerId, blockedId }
  })
}

/** Danh sách đã chặn (phục vụ trang settings). */
export const getBlockedUsers = async (blockerId: bigint, search: string) => {
  const keyword = search.trim()

  return databaseServices.prisma.userBlock.findMany({
    where: {
      blockerId,
      ...(keyword && {
        blocked: {
          OR: [
            { username: { contains: keyword, mode: 'insensitive' as const } },
            { displayName: { contains: keyword, mode: 'insensitive' as const } },
            { fullName: { contains: keyword, mode: 'insensitive' as const } }
          ]
        }
      })
    },
    orderBy: { createdAt: 'desc' },
    include: {
      blocked: {
        select: {
          id: true,
          username: true,
          displayName: true,
          fullName: true,
          avatar: true
        }
      }
    }
  })
}

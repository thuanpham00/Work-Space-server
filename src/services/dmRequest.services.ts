import { ChannelType, DMRequestStatus, MemberStatus } from '~/constants/enum'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import { assertNotBlocked, getUserRelation, UserRelation } from '~/services/relation.services'
import { getOrCreateDM } from './channel.services'
import { emitToUser } from '~/socket/events/utils.events'
import { resetDMRequestUnread } from '~/services/unread.services'
import databaseServices from '~/services/database.services'

export interface DMRequestQuery {
  page?: number
  limit?: number
  search?: string
}

const parsePositiveInt = (value: number | undefined, fallback: number) =>
  value && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback

/**
 * Đảm bảo tồn tại DM giữa 2 user và (nếu receiver chưa là friend) đánh dấu PENDING
 * trên ChannelMember của receiver. Trả về { channelId, isNewRequest }.
 * - Người gửi luôn NONE; receiver PENDING chỉ set khi đang NONE.
 * - DECLINED → bỏ im lặng (không mở lại request).
 */
export const ensureDMRequestOnSend = async (senderId: bigint, receiverId: bigint) => {
  if (senderId === receiverId) return null
  if (await assertBlocked(senderId, receiverId)) return null

  // import vòng tránh: channel.services không import dmRequest.services nên dùng static import ở trên
  const channelId = await getOrCreateDM(senderId, receiverId)

  const relation = await getUserRelation(senderId, receiverId)
  // Đã là bạn hoặc đã có trạng thái xử lý → không tạo request mới
  if (relation === UserRelation.FRIEND) return { channelId, isNewRequest: false }

  const receiverMember = await databaseServices.prisma.channelMember.findUnique({
    where: { channelId_userId: { channelId, userId: receiverId } },
    select: { dmRequestStatus: true }
  })
  if (!receiverMember || receiverMember.dmRequestStatus !== DMRequestStatus.NONE) {
    return { channelId, isNewRequest: false }
  }

  const updated = await databaseServices.prisma.channelMember.updateMany({
    where: {
      channelId,
      userId: receiverId,
      dmRequestStatus: DMRequestStatus.NONE
    },
    data: { dmRequestStatus: DMRequestStatus.PENDING }
  })

  if (updated.count > 0) {
    const [sender, latestMessage] = await Promise.all([
      databaseServices.prisma.user.findUnique({
        where: { id: senderId },
        select: { id: true, username: true, displayName: true, fullName: true, avatar: true }
      }),
      databaseServices.prisma.message.findFirst({
        where: { channelId, deletedAt: null, messageType: { not: 'CONFIG' } },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          content: true,
          createdAt: true,
          messageType: true,
          senderId: true
        }
      })
    ])

    const count = await databaseServices.prisma.channelMember.count({
      where: {
        userId: receiverId,
        status: MemberStatus.ACTIVE,
        dmRequestStatus: DMRequestStatus.PENDING,
        channel: { type: ChannelType.DM, deletedAt: null }
      }
    })

    const payload = {
      channelId: channelId.toString(),
      actorId: senderId.toString(),
      sender: sender ? { ...sender, id: sender.id.toString() } : null,
      lastMessage: latestMessage
        ? {
            ...latestMessage,
            id: latestMessage.id.toString(),
            channelId: channelId.toString(),
            senderId: latestMessage.senderId.toString()
          }
        : null,
      count
    }

    // B (receiver): hiện badge/banner "Tin nhắn chờ" + refresh unread request.
    emitToUser(receiverId, 'dm_request_received', payload)
    // A (sender): đồng bộ sidebar ngay khi gửi tin đầu tạo channel DM mới
    // (không cần F5 / refetch tay); A chỉ invalidate cache, không hiện banner chờ.
    emitToUser(senderId, 'dm_request_received', payload)
  }

  return { channelId, isNewRequest: updated.count > 0 }
}

const assertBlocked = async (a: bigint, b: bigint) => {
  try {
    await assertNotBlocked(a, b)
    return false
  } catch {
    return true
  }
}

class DMRequestService {
  async getDMRequests(userId: bigint, query: DMRequestQuery) {
    const page = parsePositiveInt(query.page, 1)
    const limit = Math.min(parsePositiveInt(query.limit, 20), 50)
    const keyword = (query.search ?? '').trim()

    const where = {
      userId,
      status: MemberStatus.ACTIVE,
      dmRequestStatus: DMRequestStatus.PENDING,
      channel: {
        type: ChannelType.DM,
        deletedAt: null,
        ...(keyword && {
          members: {
            some: {
              userId: { not: userId },
              user: {
                OR: [
                  { username: { contains: keyword, mode: 'insensitive' as const } },
                  { fullName: { contains: keyword, mode: 'insensitive' as const } },
                  { displayName: { contains: keyword, mode: 'insensitive' as const } }
                ]
              }
            }
          }
        })
      }
    }

    const [total, members] = await Promise.all([
      databaseServices.prisma.channelMember.count({ where }),
      databaseServices.prisma.channelMember.findMany({
        where,
        orderBy: { joinedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          channelId: true,
          channel: {
            select: {
              id: true,
              members: {
                where: { userId: { not: userId }, status: MemberStatus.ACTIVE },
                select: {
                  user: {
                    select: { id: true, username: true, displayName: true, fullName: true, avatar: true }
                  }
                }
              },
              messages: {
                where: { deletedAt: null, messageType: { not: 'CONFIG' } },
                orderBy: { createdAt: 'desc' },
                take: 1,
                select: {
                  id: true,
                  content: true,
                  createdAt: true,
                  messageType: true,
                  senderId: true,
                  sender: { select: { id: true, fullName: true, username: true } }
                }
              }
            }
          }
        }
      })
    ])

    const requests = members.map((member) => {
      const sender = member.channel.members[0]?.user ?? null
      const lastMessage = member.channel.messages[0] ?? null
      return {
        channelId: member.channelId.toString(),
        sender: sender ? { ...sender, id: sender.id.toString() } : null,
        lastMessage: lastMessage
          ? {
              ...lastMessage,
              id: lastMessage.id.toString(),
              channelId: member.channelId.toString(),
              senderId: lastMessage.senderId.toString(),
              sender: { ...lastMessage.sender, id: lastMessage.sender.id.toString() }
            }
          : null
      }
    })

    return { requests, total, page, limit }
  }

  async getDMRequestCount(userId: bigint) {
    const total = await databaseServices.prisma.channelMember.count({
      where: {
        userId,
        status: MemberStatus.ACTIVE,
        dmRequestStatus: DMRequestStatus.PENDING,
        channel: { type: ChannelType.DM, deletedAt: null }
      }
    })
    return { count: total }
  }

  async getDMRequestDetail(userId: bigint, channelId: bigint) {
    const member = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } },
      select: {
        dmRequestStatus: true,
        channel: {
          select: {
            type: true,
            deletedAt: true,
            members: {
              where: { userId: { not: userId }, status: MemberStatus.ACTIVE },
              select: {
                user: {
                  select: { id: true, username: true, displayName: true, fullName: true, avatar: true }
                }
              }
            }
          }
        }
      }
    })

    if (
      !member ||
      member.channel.type !== ChannelType.DM ||
      member.channel.deletedAt !== null ||
      member.dmRequestStatus !== DMRequestStatus.PENDING
    ) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy tin nhắn chờ',
        status: httpStatus.NOTFOUND
      })
    }

    return {
      channelId: channelId.toString(),
      sender: member.channel.members[0]?.user
        ? { ...member.channel.members[0].user, id: member.channel.members[0].user.id.toString() }
        : null
    }
  }

  private async assertPendingDM(userId: bigint, channelId: bigint) {
    const member = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } },
      select: { dmRequestStatus: true, channel: { select: { type: true, deletedAt: true } } }
    })
    if (
      !member ||
      member.channel.type !== ChannelType.DM ||
      member.channel.deletedAt !== null ||
      member.dmRequestStatus !== DMRequestStatus.PENDING
    ) {
      throw new ErrorWithStatus({
        message: 'Chỉ có thể xử lý request đang ở trạng thái chờ',
        status: httpStatus.BAD_REQUESTED
      })
    }
  }

  /** Lấy người gửi DM (để emit dm_request_resolved tới phía bên kia). */
  async getDMRequestSenderId(receiverId: bigint, channelId: bigint) {
    const member = await databaseServices.prisma.channelMember.findFirst({
      where: { channelId, userId: { not: receiverId }, status: MemberStatus.ACTIVE },
      select: { userId: true }
    })
    return member?.userId ?? null
  }

  /** Chấp nhận: PENDING -> ACCEPTED cho mình, đồng thời gỡ PENDING của chiều còn lại
   *  (2 bên cùng mở DM, không bên nào kẹt banner chờ). Không tạo row Friend. */
  async acceptDMRequest(userId: bigint, channelId: bigint) {
    await this.assertPendingDM(userId, channelId)
    await databaseServices.prisma.$transaction([
      databaseServices.prisma.channelMember.update({
        where: { channelId_userId: { channelId, userId } },
        data: { dmRequestStatus: DMRequestStatus.ACCEPTED }
      }),
      // Nếu chiều ngược cũng đang PENDING thì mở luôn cho phía kia.
      databaseServices.prisma.channelMember.updateMany({
        where: {
          channelId,
          userId: { not: userId },
          dmRequestStatus: DMRequestStatus.PENDING
        },
        data: { dmRequestStatus: DMRequestStatus.ACCEPTED }
      })
    ])
    await resetDMRequestUnread(userId.toString())
    return { channelId: channelId.toString(), status: DMRequestStatus.ACCEPTED }
  }

  /** Từ chối: PENDING -> DECLINED. Ẩn phía mình, giữ channel cho phía gửi. */
  async declineDMRequest(userId: bigint, channelId: bigint) {
    await this.assertPendingDM(userId, channelId)
    await databaseServices.prisma.channelMember.update({
      where: { channelId_userId: { channelId, userId } },
      data: { dmRequestStatus: DMRequestStatus.DECLINED }
    })
    await resetDMRequestUnread(userId.toString())
    return { channelId: channelId.toString(), status: DMRequestStatus.DECLINED }
  }
}

export const dmRequestService = new DMRequestService()

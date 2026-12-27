/* eslint-disable @typescript-eslint/no-explicit-any */
import { ChannelType, DMRequestStatus, FriendStatus, FriendStatusRequest, MemberStatus } from '~/constants/enum'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import databaseServices from '~/services/database.services'
import { assertNotBlocked } from '~/services/relation.services'

/**
 * Điều kiện Prisma cho row friend: loại các cặp đã chặn (2 chiều).
 *
 * Block là lớp phủ độc lập, không xoá row friend. Request/tình bạn đang chờ vẫn
 * nằm trong DB nhưng phải ẩn khỏi list/count, vì accept/reject khi bị chặn đều
 * trả 403 → kẹt. Bỏ chặn thì tự hiện lại.
 */
export const notBlockedWithUser = (userId: bigint) => ({
  NOT: {
    OR: [
      // đối phương (requester hoặc addressee) chặn mình
      { requester: { blocksSent: { some: { blockedId: userId } } } },
      { addressee: { blocksSent: { some: { blockedId: userId } } } },
      // mình chặn đối phương
      { requester: { blocksReceived: { some: { blockerId: userId } } } },
      { addressee: { blocksReceived: { some: { blockerId: userId } } } }
    ]
  }
})

class FriendService {
  async getFriendsStatus(userId: bigint, status: string, search: string) {
    const keyword = search.trim()

    const userSearch = keyword
      ? {
          OR: [
            {
              username: {
                contains: keyword,
                mode: 'insensitive' as const
              }
            },
            {
              displayName: {
                contains: keyword,
                mode: 'insensitive' as const
              }
            },
            {
              fullName: {
                contains: keyword,
                mode: 'insensitive' as const
              }
            }
          ]
        }
      : undefined

    // Mọi list bạn bè / lời mời đều chỉ lấy các cặp của chính userId, ẩn cặp đã chặn.
    let where: any = {
      ...notBlockedWithUser(userId),
      OR: [{ requesterId: userId }, { addresseeId: userId }]
    }

    switch (status) {
      case FriendStatusRequest.ACCEPTED:
        where = {
          ...where,
          status: FriendStatus.ACCEPTED,
          ...(userSearch && {
            AND: [{ OR: [{ requester: userSearch }, { addressee: userSearch }] }]
          })
        }
        break

      case FriendStatusRequest.REQUEST_SENT:
        where = {
          ...where,
          requesterId: userId,
          status: FriendStatus.PENDING,
          ...(userSearch && {
            addressee: userSearch
          })
        }
        break

      case FriendStatusRequest.REQUEST_RECEIVED:
        where = {
          ...where,
          addresseeId: userId,
          status: FriendStatus.PENDING,
          ...(userSearch && {
            requester: userSearch
          })
        }
        break

      default:
        break
    }

    const friends = await databaseServices.prisma.friend.findMany({
      where,
      orderBy: {
        createdAt: 'desc'
      },
      include: {
        requester: {
          select: {
            id: true,
            username: true,
            displayName: true,
            avatar: true,
            fullName: true,
            createdAt: true
          }
        },
        addressee: {
          select: {
            id: true,
            username: true,
            displayName: true,
            avatar: true,
            fullName: true,
            createdAt: true
          }
        }
      }
    })

    return friends.map((friend) => {
      const user = friend.requesterId === userId ? friend.addressee : friend.requester

      return {
        ...user,
        id: user.id.toString(),
        createdAt: user.createdAt.toISOString()
      }
    })
  }

  async countFriendsStatus(userId: bigint) {
    // Badge phải khớp với list: cặp đã chặn không được đếm.
    const notBlocked = notBlockedWithUser(userId)

    const [sent, received, accepted] = await Promise.all([
      databaseServices.prisma.friend.count({
        where: {
          ...notBlocked,
          requesterId: userId,
          status: FriendStatus.PENDING
        }
      }),
      databaseServices.prisma.friend.count({
        where: {
          ...notBlocked,
          addresseeId: userId,
          status: FriendStatus.PENDING
        }
      }),
      databaseServices.prisma.friend.count({
        where: {
          ...notBlocked,
          status: FriendStatus.ACCEPTED,
          OR: [{ requesterId: userId }, { addresseeId: userId }]
        }
      })
    ])
    return { sent, received, accepted }
  }

  async getAllChannelsFriends(userId: bigint, search: string) {
    const keyword = search.trim()
    const friendSearch = keyword
      ? {
          OR: [
            {
              username: {
                contains: keyword,
                mode: 'insensitive' as const
              }
            },
            {
              displayName: {
                contains: keyword,
                mode: 'insensitive' as const
              }
            },
            {
              fullName: {
                contains: keyword,
                mode: 'insensitive' as const
              }
            }
          ]
        }
      : undefined

    // A (sender, NONE) thấy channelDM ngay khi có tin; B (receiver, PENDING)
    // thấy tin nhắn chờ để Chấp nhận / Từ chối / Chặn; chỉ ẩn DECLINED.
    // Không yêu cầu Friend = ACCEPTED (quan hệ bạn bè do tab "Tất cả" quản lý).
    // Ẩn DM của các cặp đã chặn (2 chiều) trên cả sidebar lẫn preview/unread.
    const channelList = await databaseServices.prisma.channelMember.findMany({
      where: {
        userId: userId,
        dmRequestStatus: { not: DMRequestStatus.DECLINED },
        channel: {
          workspace: null,
          type: ChannelType.DM,
          deletedAt: null,
          // Chỉ trả DM đã có ít nhất 1 tin nhắn thực (không CONFIG, chưa xoá).
          messages: {
            some: {
              deletedAt: null,
              messageType: { not: 'CONFIG' }
            }
          },
          ...(friendSearch && {
            members: {
              some: {
                userId: { not: userId },
                user: friendSearch
              }
            }
          }),
          // Ẩn DM của cặp đã chặn (2 chiều) trên cả sidebar lẫn preview/unread.
          members: {
            some: {
              userId: { not: userId },
              user: {
                NOT: {
                  OR: [
                    { blocksSent: { some: { blockedId: userId } } },
                    { blocksReceived: { some: { blockerId: userId } } }
                  ]
                }
              }
            }
          }
        }
      },
      include: {
        channel: {
          include: {
            members: {
              include: {
                user: {
                  select: {
                    id: true,
                    username: true,
                    displayName: true,
                    avatar: true,
                    fullName: true,
                    createdAt: true
                  }
                }
              }
            }
          }
        }
      }
    })

    const channelIds = channelList.map((m) => m.channelId)
    if (channelIds.length === 0) return []

    const messages = await databaseServices.prisma.message.findMany({
      where: {
        channelId: { in: channelIds },
        messageType: { not: 'CONFIG' },
        // Tin đã thu hồi không hiện làm "tin nhắn gần nhất" ở danh sách bạn bè.
        deletedAt: null
      },
      orderBy: { createdAt: 'desc' },
      include: {
        sender: {
          select: {
            id: true,
            username: true,
            displayName: true,
            avatar: true,
            fullName: true
          }
        }
      }
    })

    const lastMessageMap = new Map<string, (typeof messages)[0]>()
    // "Xóa cuộc trò chuyện" là per-user: preview không được hiện tin đã bị chính user này ẩn.
    const clearedByChannel = new Map<string, bigint>()
    for (const member of channelList) {
      if (member.clearedUpToMessageId !== null) {
        clearedByChannel.set(member.channelId.toString(), member.clearedUpToMessageId)
      }
    }
    for (const message of messages) {
      const key = message.channelId.toString()
      const clearedUpTo = clearedByChannel.get(key)
      if (clearedUpTo !== undefined && message.id <= clearedUpTo) continue
      if (!lastMessageMap.has(key)) {
        lastMessageMap.set(key, message)
      }
    }

    return channelList
      .map((member) => {
        const { channel } = member
        const friendMember = channel.members.find((m) => m.userId !== userId)
        const friend = friendMember?.user ?? null
        const channelKey = channel.id.toString()
        const lastMessage = lastMessageMap.get(channelKey) ?? null

        return {
          id: channelKey,
          channelId: channelKey,
          name: channel.name,
          description: channel.description,
          type: channel.type,
          isPrivate: channel.isPrivate,
          dmRequestStatus: member.dmRequestStatus,
          createdAt: channel.createdAt.toISOString(),
          updatedAt: channel.updatedAt.toISOString(),
          friend: friend
            ? {
                ...friend,
                id: friend.id.toString(),
                createdAt: friend.createdAt.toISOString()
              }
            : null,
          lastMessage: lastMessage
            ? {
                id: lastMessage.id.toString(),
                channelId: lastMessage.channelId.toString(),
                senderId: lastMessage.senderId.toString(),
                content: lastMessage.content,
                messageType: lastMessage.messageType,
                replyToId: lastMessage.replyToId?.toString() ?? null,
                createdAt: lastMessage.createdAt.toISOString(),
                updatedAt: lastMessage.updatedAt.toISOString(),
                deletedAt: lastMessage.deletedAt?.toISOString() ?? null,
                sender: {
                  ...lastMessage.sender,
                  id: lastMessage.sender.id.toString()
                }
              }
            : null
        }
      })
      .sort((a, b) => {
        const aTime = a.lastMessage?.createdAt ?? a.updatedAt
        const bTime = b.lastMessage?.createdAt ?? b.updatedAt
        return new Date(bTime).getTime() - new Date(aTime).getTime()
      })
  }

  async addFriend(userId: bigint, friendId: bigint) {
    // Bị chặn theo chiều nào cũng không gửi được lời mời (thông báo trung tính).
    await assertNotBlocked(userId, friendId)

    const existing = await databaseServices.prisma.friend.findFirst({
      where: {
        requesterId: userId,
        addresseeId: friendId,
        status: FriendStatus.PENDING
      }
    })

    if (existing) {
      // // nếu đã tồn tại người A gửi người B thì lúc này sẽ hủy kết bạn, xóa đi lời mời này - xóa friend
      await databaseServices.prisma.friend.delete({
        where: {
          id: existing.id
        }
      })
      return false
    }
    await databaseServices.prisma.friend.create({
      data: {
        requesterId: userId,
        addresseeId: friendId,
        status: FriendStatus.PENDING
      }
    })

    return true
  }

  async acceptFriend(userId: bigint, friendId: bigint) {
    await assertNotBlocked(userId, friendId)

    const friendRequest = await databaseServices.prisma.friend.findFirst({
      where: {
        requesterId: friendId,
        addresseeId: userId,
        status: FriendStatus.PENDING
      }
    })

    if (!friendRequest) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy yêu cầu kết bạn',
        status: httpStatus.NOTFOUND
      })
    }

    await databaseServices.prisma.friend.update({
      where: {
        id: friendRequest.id
      },
      data: {
        status: FriendStatus.ACCEPTED,
        acceptedAt: new Date()
      }
    })

    // Kết bạn = mở lại DM giữa 2 bên (kể cả khi trước đó một bên từ chối tin nhắn chờ).
    // Giữ nguyên 1 cặp = 1 channelDM + toàn bộ lịch sử tin nhắn; chỉ reset cờ
    // dmRequestStatus của 2 ChannelMember để cả 2 thấy lại đoạn chat.
    const dmChannel = await databaseServices.prisma.channel.findFirst({
      where: {
        type: ChannelType.DM,
        deletedAt: null,
        AND: [
          { members: { some: { userId: userId, status: MemberStatus.ACTIVE } } },
          { members: { some: { userId: friendId, status: MemberStatus.ACTIVE } } }
        ]
      },
      select: { id: true }
    })

    if (dmChannel) {
      await databaseServices.prisma.channelMember.updateMany({
        where: {
          channelId: dmChannel.id,
          userId: { in: [userId, friendId] },
          dmRequestStatus: { not: DMRequestStatus.ACCEPTED }
        },
        data: { dmRequestStatus: DMRequestStatus.ACCEPTED }
      })
    }

    // Kết bạn chỉ tạo/cập nhật Friend, KHÔNG tạo channel DM.
    // Channel DM chỉ được tạo khi A hoặc B gửi tin nhắn đầu tiên (socket send_message).
  }

  async rejectFriend(userId: bigint, friendId: bigint) {
    await assertNotBlocked(userId, friendId)

    const friendRequest = await databaseServices.prisma.friend.findFirst({
      where: {
        requesterId: friendId,
        addresseeId: userId,
        status: FriendStatus.PENDING
      }
    })

    if (!friendRequest) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy yêu cầu kết bạn',
        status: httpStatus.NOTFOUND
      })
    }

    await databaseServices.prisma.friend.delete({
      where: {
        id: friendRequest.id
      }
    })
  }
}

export default new FriendService()

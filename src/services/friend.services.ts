/* eslint-disable @typescript-eslint/no-explicit-any */
import { configChannel } from '~/constants/channel'
import { ChannelType, FriendStatus, FriendStatusRequest } from '~/constants/enum'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import databaseServices from '~/services/database.services'
import { assertNotBlocked } from '~/services/relation.services'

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

    let where: any

    switch (status) {
      case FriendStatusRequest.REQUEST_SENT:
        where = {
          requesterId: userId,
          status: FriendStatus.PENDING,
          ...(userSearch && {
            addressee: userSearch
          })
        }
        break

      case FriendStatusRequest.REQUEST_RECEIVED:
        where = {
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
    const [sent, received, accepted] = await Promise.all([
      databaseServices.prisma.friend.count({
        where: {
          requesterId: userId,
          status: FriendStatus.PENDING
        }
      }),
      databaseServices.prisma.friend.count({
        where: {
          addresseeId: userId,
          status: FriendStatus.PENDING
        }
      }),
      databaseServices.prisma.friend.count({
        where: {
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

    const channelList = await databaseServices.prisma.channelMember.findMany({
      where: {
        userId: userId,
        channel: {
          workspace: null,
          type: ChannelType.DM,
          deletedAt: null,
          ...(friendSearch && {
            members: {
              some: {
                userId: { not: userId },
                user: friendSearch
              }
            }
          })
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

    // tạo channels và channel_members cho phòng chat 2 người
    await databaseServices.prisma.channel.create({
      data: {
        name: 'Direct Messages',
        type: ChannelType.DM,
        description: 'Phòng chat riêng tư',
        isPrivate: true,
        config: {
          create: {
            accent: configChannel.defaultAccent,
            backgroundUrl: ''
          }
        }, // tạo config cho channel
        nicknames: {
          create: [
            {
              userId: userId,
              nickname: ''
            },
            {
              userId: friendId,
              nickname: ''
            }
          ]
        }, // tạo nicknames cho channel
        members: {
          create: [
            {
              userId: userId,
              joinedAt: new Date()
            },
            {
              userId: friendId,
              joinedAt: new Date()
            }
          ]
        } // tạo members cho channel
      }
    })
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

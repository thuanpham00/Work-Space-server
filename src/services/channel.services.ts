/* eslint-disable @typescript-eslint/no-explicit-any */
import { configChannel } from '~/constants/channel'
import {
  ChannelMemberRole,
  ChannelType,
  MessageType,
  WorkspaceMemberRole,
  FriendStatus,
  MemberStatus
} from '~/constants/enum'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import { ChannelNicknameBody, UpdateChannelConfigBody } from '~/models/schemas/channel.schema'
import { CreateChannelBody, UpdateChannelBody } from '~/models/schemas/channel.schema'
import databaseServices from './database.services'
import { AttachmentType } from '~/models/responses/attachment.response'
import { ChannelInviteStatus } from '~/models/responses/channel.response'
import { generateUniqueInviteCode } from '~/utils/utils'
import { envConfig } from '~/utils/config'
import type { Prisma } from '~/generated/prisma/client'
import { invalidateChannelMembers, invalidateChannelPermissionContext } from './redis.services'
import { getUnreadCountForUser } from './unread.services'

class ChannelService {
  async createChannel({ categoryId, name, description, type, isPrivate }: CreateChannelBody, creatorId: bigint) {
    const category = await databaseServices.prisma.categoryChannel.findUnique({
      where: {
        id: BigInt(categoryId)
      },
      include: {
        workspace: {
          select: {
            ownerId: true,
            members: {
              select: {
                userId: true
              }
            }
          }
        }
      }
    })

    if (!category) {
      throw new ErrorWithStatus({
        message: 'Category không tồn tại',
        status: httpStatus.NOTFOUND
      })
    }

    const memberUserIds = new Set<bigint>()
    category.workspace?.members.forEach((member) => memberUserIds.add(member.userId))

    if (category.workspace?.ownerId) {
      memberUserIds.add(category.workspace.ownerId)
    }

    const nicknamesData = Array.from(memberUserIds).map((userId) => ({
      userId,
      nickname: ''
    }))

    const channel = await databaseServices.prisma.channel.create({
      data: {
        workspaceId: category.workspaceId,
        categoryId: category.id,
        name,
        description: description ?? null,
        type: type.toUpperCase() as ChannelType,
        isPrivate: isPrivate ?? false,
        createdById: creatorId,
        config: {
          create: {
            accent: configChannel.defaultAccent,
            backgroundUrl: ''
          }
        },
        ...(nicknamesData.length > 0 && {
          nicknames: {
            create: nicknamesData
          }
        }),
        members: {
          create: {
            userId: creatorId,
            role: ChannelMemberRole.OWNER,
            joinedAt: new Date()
          }
        }
      }
    })

    // (channel mới chưa có cache, DEL key không tồn tại = vô hại)
    await invalidateChannelMembers(channel.id)
    await invalidateChannelPermissionContext(channel.id)

    return {
      id: channel.id.toString(),
      workspaceId: channel.workspaceId ? channel.workspaceId.toString() : null,
      categoryId: channel.categoryId ? channel.categoryId.toString() : null,
      name: channel.name,
      description: channel.description,
      type: channel.type,
      isPrivate: channel.isPrivate,
      createdAt: channel.createdAt.toISOString(),
      updatedAt: channel.updatedAt.toISOString()
    }
  }

  async getMessagesForDM(channelId: bigint, limit: number, page: number) {
    const [messages, total] = await Promise.all([
      databaseServices.prisma.message.findMany({
        where: {
          channelId
        },
        take: limit,
        skip: (page - 1) * limit,
        orderBy: {
          createdAt: 'desc'
        },
        include: {
          sender: {
            select: {
              id: true,
              username: true,
              avatar: true,
              fullName: true,
              channelNicknames: {
                select: {
                  nickname: true
                },
                where: {
                  channelId
                }
              }
            }
          },
          attachments: true,
          // Cờ tin nhắn đang được ghim → client vẽ icon 📌 ngay trên tin nhắn.
          // Quan hệ 1-1 → `pinned` là object (null nếu chưa ghim), không phải mảng.
          pinned: {
            select: { id: true }
          }
        }
      }),
      databaseServices.prisma.message.count({
        where: {
          channelId
        }
      })
    ])

    const messagesWithNicknames = messages.map((message) => {
      const sender = message.sender
      const nickname = sender.channelNicknames[0]?.nickname
      return {
        ...message,
        isPinned: message.pinned !== null,
        // `pinned` là dữ liệu nội bộ → không lộ ra response.
        pinned: undefined,
        sender: {
          ...sender,
          nickname: nickname ?? null,
          channelNicknames: undefined
        }
      }
    })

    return {
      messages: messagesWithNicknames,
      total
    }
  }

  async getAttachmentsForChannel(channelId: bigint, limit: number, page: number, type: string) {
    // lấy danh sách tin nhắn thuộc về channelId từ đó lấy danh sách attachments

    // nếu type === image thì attachment.mimeType.startsWith("image/")
    // nếu type === file thì !attachment.mimeType.startsWith("image/")
    const where = {
      message: {
        channelId
      },
      mimeType:
        type === AttachmentType.IMAGE
          ? {
              startsWith: 'image/'
            }
          : {
              not: {
                startsWith: 'image/'
              }
            }
    }

    const [attachments, total] = await Promise.all([
      databaseServices.prisma.attachment.findMany({
        where,
        take: limit,
        skip: (page - 1) * limit,
        orderBy: {
          createdAt: 'desc'
        }
      }),
      databaseServices.prisma.attachment.count({
        where
      })
    ])

    return {
      resAttachments: attachments,
      total
    }
  }

  async getChannelStatus(channelId: bigint, userId: bigint) {
    const [channelMember, quantityMembers, channel] = await Promise.all([
      databaseServices.prisma.channelMember.findUnique({
        where: {
          channelId_userId: {
            channelId,
            userId
          }
        },
        select: {
          status: true,
          role: true
        }
      }),
      databaseServices.prisma.channelMember.count({
        where: {
          channelId: channelId,
          status: MemberStatus.ACTIVE
        }
      }),
      databaseServices.prisma.channel.findUnique({
        where: {
          id: channelId
        },
        select: {
          id: true,
          workspaceId: true,
          categoryId: true,
          name: true,
          description: true,
          type: true,
          isPrivate: true,
          createdAt: true,
          updatedAt: true,
          workspace: {
            include: {
              owner: {
                select: {
                  id: true,
                  username: true,
                  avatar: true,
                  fullName: true
                }
              }
            }
          }
        }
      })
    ])

    const workspaceMember =
      channel?.workspaceId != null
        ? await databaseServices.prisma.workspaceMember.findUnique({
            where: {
              workspaceId_userId: {
                workspaceId: channel.workspaceId,
                userId
              }
            },
            select: {
              role: true
            }
          })
        : null

    return {
      channel: {
        id: channel?.id.toString(),
        workspaceId: channel?.workspaceId ? channel.workspaceId.toString() : null,
        workspaceName: channel?.workspace?.name,
        categoryId: channel?.categoryId ? channel.categoryId.toString() : null,
        name: channel?.name,
        description: channel?.description,
        type: channel?.type,
        isPrivate: channel?.isPrivate,
        createdAt: channel?.createdAt.toISOString(),
        updatedAt: channel?.updatedAt.toISOString(),
        channelStatus: channelMember ? (channelMember.status as string) : null,
        channelRole: channelMember?.role ?? null,
        workspaceRole: workspaceMember?.role ?? null,
        workspaceOwner: channel?.workspace?.owner
          ? {
              id: channel.workspace.owner.id.toString(),
              username: channel.workspace.owner.username,
              avatar: channel.workspace.owner.avatar,
              fullName: channel.workspace.owner.fullName
            }
          : null,
        quantityMembers: quantityMembers ?? 0
      }
    }
  }

  async getChannelDetail(channelId: bigint) {
    const channel = await databaseServices.prisma.channel.findUnique({
      where: {
        id: channelId
      },
      include: {
        members: {
          where: {
            status: MemberStatus.ACTIVE
          },
          include: {
            user: {
              select: {
                id: true,
                username: true,
                avatar: true,
                fullName: true
              }
            }
          }
        },
        config: true,
        nicknames: {
          include: {
            user: true
          }
        },
        category: true
      }
    })

    if (!channel) return null

    return {
      id: channel.id.toString(),
      workspaceId: channel.workspaceId ? channel.workspaceId.toString() : null,
      categoryId: channel.categoryId ? channel.categoryId.toString() : null,
      name: channel.name,
      description: channel.description,
      type: channel.type,
      isPrivate: channel.isPrivate,
      createdAt: channel.createdAt.toISOString(),
      updatedAt: channel.updatedAt.toISOString(),
      members: channel.members.map((m) => ({
        role: m.role,
        userId: m.userId.toString(),
        username: m.user.username,
        avatar: m.user.avatar,
        fullName: m.user.fullName
      })),
      config: channel.config
        ? {
            ...channel.config,
            id: channel.config.id.toString(),
            channelId: channel.config.channelId.toString()
          }
        : null,
      nicknames: channel.nicknames
        ? channel.nicknames.map((nickname) => {
            return {
              ...nickname,
              id: nickname.user.id.toString()
            }
          })
        : null,
      category: channel.category
        ? {
            ...channel.category,
            id: channel.category.id.toString()
          }
        : null
    }
  }

  async updateChannel(channelId: bigint, body: UpdateChannelBody) {
    // Kiểm tra channel có tồn tại không
    const existingChannel = await databaseServices.prisma.channel.findUnique({
      where: { id: channelId }
    })

    if (!existingChannel) {
      throw new ErrorWithStatus({
        message: 'Channel không tồn tại',
        status: httpStatus.NOTFOUND
      })
    }

    // Nếu update categoryId thì kiểm tra category có tồn tại không
    if (body.categoryId !== undefined) {
      const category = await databaseServices.prisma.categoryChannel.findUnique({
        where: { id: BigInt(body.categoryId) }
      })

      if (!category) {
        throw new ErrorWithStatus({
          message: 'Category không tồn tại',
          status: httpStatus.NOTFOUND
        })
      }
    }

    // Build data update - không cho phép update type
    const updateData: any = {}
    if (body.name !== undefined) updateData.name = body.name
    if (body.description !== undefined) updateData.description = body.description
    if (body.categoryId !== undefined) updateData.categoryId = BigInt(body.categoryId)
    if (body.isPrivate !== undefined) updateData.isPrivate = body.isPrivate

    const updatedChannel = await databaseServices.prisma.channel.update({
      where: { id: channelId },
      data: updateData
    })

    // Đổi `isPrivate` (public ↔ private) là thuộc tính CHUNG của channel → cache phân quyền
    // của MỌI user trong channel cũng phải xoá.
    // Nếu không, họ sẽ thấy `isPrivate` cũ tới hết TTL (60s) → ví dụ kênh đã đóng
    // nhưng member vẫn mời được bạn bè, hoặc kênh đã mở nhưng member vẫn bị chặn.
    // Chỉ `isPrivate` nằm trong perm context; tên/mô tả/category thì không.
    if (body.isPrivate !== undefined) {
      await invalidateChannelPermissionContext(channelId)
    }

    return {
      id: updatedChannel.id.toString(),
      workspaceId: updatedChannel.workspaceId ? updatedChannel.workspaceId.toString() : null,
      categoryId: updatedChannel.categoryId ? updatedChannel.categoryId.toString() : null,
      name: updatedChannel.name,
      description: updatedChannel.description,
      type: updatedChannel.type,
      isPrivate: updatedChannel.isPrivate,
      createdAt: updatedChannel.createdAt.toISOString(),
      updatedAt: updatedChannel.updatedAt.toISOString(),
      // Giá trị CŨ — controller dùng để biết chính xác field nào thực sự đổi
      // → chỉ tạo notification khi có thay đổi thật (tránh spam chuông).
      previous: {
        name: existingChannel.name,
        description: existingChannel.description,
        categoryId: existingChannel.categoryId ? existingChannel.categoryId.toString() : null,
        isPrivate: existingChannel.isPrivate
      }
    }
  }

  async updateChannelConfig(channelId: bigint, config: UpdateChannelConfigBody, userId: bigint) {
    const channelConfig = await databaseServices.prisma.channelConfig.update({
      where: {
        channelId: channelId
      },
      data: {
        backgroundUrl: config.backgroundUrl,
        accent: config.accent
      }
    })

    const configMessage = await databaseServices.prisma.message.create({
      data: {
        channelId,
        senderId: userId,
        messageType: MessageType.CONFIG,
        content: JSON.stringify({
          action: 'channel_settings_updated'
        })
      },
      include: {
        sender: true
      }
    })

    return {
      channelConfig: {
        ...channelConfig,
        id: channelConfig.id.toString(),
        channelId: channelConfig.channelId.toString()
      },
      configMessage: {
        ...configMessage,
        id: configMessage.id.toString(),
        channelId: configMessage.channelId.toString(),
        senderId: configMessage.senderId.toString(),
        sender: {
          ...configMessage.sender,
          id: configMessage.sender.id.toString()
        }
      }
    }
  }

  async updateChannelNickname(channelId: bigint, nickname: ChannelNicknameBody, userId: bigint) {
    const findUserTarget = await databaseServices.prisma.user.findUnique({
      where: {
        id: BigInt(nickname.userId)
      },
      select: {
        fullName: true
      }
    })

    const updatedNickname = await databaseServices.prisma.channelMemberNickname.update({
      where: {
        channelId_userId: {
          channelId,
          userId: BigInt(nickname.userId)
        }
      },
      data: {
        nickname: nickname.nickname,
        updatedAt: new Date()
      }
    })

    const configMessage = await databaseServices.prisma.message.create({
      data: {
        channelId,
        senderId: userId,
        messageType: MessageType.CONFIG,
        content: JSON.stringify({
          action: 'channel_nicknames_updated',
          targetUserName: findUserTarget?.fullName,
          targetUserId: nickname.userId,
          targetNickname: nickname.nickname
        })
      },
      include: {
        sender: true
      }
    })

    return {
      channelNickname: {
        ...updatedNickname,
        id: updatedNickname.id.toString(),
        channelId: updatedNickname.channelId.toString(),
        userId: updatedNickname.userId.toString()
      },
      configMessage: {
        ...configMessage,
        id: configMessage.id.toString(),
        channelId: configMessage.channelId.toString(),
        senderId: configMessage.senderId.toString(),
        sender: {
          ...configMessage.sender,
          id: configMessage.sender.id.toString()
        }
      }
    }
  }

  async getUnreadChannel(userId: bigint) {
    // lấy những channel (ko có workspace - channel DM) mà user tham gia và check unreadState
    const channelList = await databaseServices.prisma.channelMember.findMany({
      where: {
        userId: userId
      },
      select: {
        channelId: true,
        channel: true
      }
    })

    const channelIds = channelList.map((m) => m.channelId)
    if (channelIds.length === 0) return []

    const readChannelStateMap = new Map()
    const lastMessageMap = new Map()

    const readChannelStates = await databaseServices.prisma.channelReadState.findMany({
      where: {
        channelId: { in: channelIds },
        userId: userId
      },
      select: {
        channelId: true,
        lastReadMessageId: true,
        lastReadAt: true
      }
    })

    for (const readChannelState of readChannelStates) {
      const key = readChannelState.channelId.toString()
      if (!readChannelStateMap.has(key)) {
        readChannelStateMap.set(key, readChannelState)
      }
    }
    // Lấy message MỚI NHẤT của mỗi channel.
    // Dùng groupBy thay vì findMany không giới hạn (findMany sẽ tải TOÀN BỘ
    // message của mọi channel vào RAM chỉ để lấy 1 message/channel).
    const lastMessageRows = await databaseServices.prisma.message.groupBy({
      by: ['channelId'],
      where: {
        channelId: { in: channelIds },
        messageType: { not: 'CONFIG' }
      },
      _max: {
        id: true
      }
    })

    for (const row of lastMessageRows) {
      const key = row.channelId.toString()
      if (!lastMessageMap.has(key)) {
        lastMessageMap.set(key, row._max.id)
      }
    }

    return Promise.all(
      channelIds.map(async (channelId) => {
        const key = channelId.toString()
        const readChannelState = readChannelStateMap.get(key)
        const lastMessageState = lastMessageMap.get(key)
        const findChannel = channelList.find((c) => c.channelId === channelId)

        const count = await getUnreadCountForUser(
          Number(channelId),
          Number(userId),
          readChannelState?.lastReadMessageId ?? null
        )

        return {
          workspaceId: findChannel?.channel.workspaceId?.toString() ?? null,
          channelId: channelId.toString(),
          type: findChannel?.channel.type,
          lastMessageId: lastMessageState?.toString() ?? null,
          count: count,
          unread: count > 0
        }
      })
    )
  }

  async getActiveInviteLink(channelId: bigint) {
    const invite = await databaseServices.prisma.channelInvite.findFirst({
      where: {
        channelId,
        status: ChannelInviteStatus.ACTIVE,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
      }
    })

    if (!invite) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy link mời',
        status: httpStatus.NOTFOUND
      })
    }

    return {
      url: `${envConfig.frontend_url}/invite/${invite.code}`,
      expiresAt: invite.expiresAt ? invite.expiresAt.toISOString() : null
    }
  }

  /**
   * Tạo link invite mới cho channel (OWNER/ADMIN).
   * - Revoke link ACTIVE cũ (nếu có) trước khi tạo mới → atomic.
   * - ttlSeconds: number = TTL giây; null = không hết hạn; undefined = mặc định 7 ngày.
   */
  async createInviteLink(channelId: bigint, userId: bigint, ttlSeconds?: number | null) {
    // Tính expiresAt
    let expiresAt: Date | null
    if (ttlSeconds === undefined) {
      // Mặc định 7 ngày
      expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    } else if (ttlSeconds === null) {
      expiresAt = null
    } else {
      expiresAt = new Date(Date.now() + ttlSeconds * 1000)
    }

    return await databaseServices.prisma.$transaction(async (tx) => {
      // 1. Revoke tất cả link ACTIVE của channel
      await tx.channelInvite.updateMany({
        where: {
          channelId,
          status: ChannelInviteStatus.ACTIVE
        },
        data: {
          status: ChannelInviteStatus.REVOKED,
          revokedAt: new Date(),
          revokedById: userId
        }
      })

      // 2. Generate unique code
      const code = await generateUniqueInviteCode(tx as any)

      // 3. Tạo link ACTIVE mới
      return await tx.channelInvite.create({
        data: {
          code,
          channelId,
          status: ChannelInviteStatus.ACTIVE,
          expiresAt,
          createdById: userId
        }
      })
    })
  }

  async revokeInviteLink(channelId: bigint, code: string, userId: bigint) {
    const invite = await databaseServices.prisma.channelInvite.findUnique({
      where: { code }
    })

    if (!invite || invite.channelId !== channelId) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy link mời',
        status: httpStatus.NOTFOUND
      })
    }

    if (invite.status === ChannelInviteStatus.REVOKED) {
      throw new ErrorWithStatus({
        message: 'Link đã được thu hồi trước đó',
        status: httpStatus.BAD_REQUESTED
      })
    }

    return await databaseServices.prisma.channelInvite.update({
      where: { code },
      data: {
        status: ChannelInviteStatus.REVOKED,
        revokedAt: new Date(),
        revokedById: userId
      }
    })
  }

  async getChannelRequests(channelId: bigint) {
    const requests = await databaseServices.prisma.channelMember.findMany({
      where: {
        channelId,
        status: {
          in: [MemberStatus.PENDING_INVITE as any, MemberStatus.PENDING_REQUEST as any]
        }
      },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            displayName: true,
            avatar: true,
            fullName: true
          }
        }
      },
      orderBy: { joinedAt: 'desc' }
    })

    const inviterIds = [...new Set(requests.map((r) => r.invitedById).filter((id): id is bigint => id !== null))]
    const inviters = inviterIds.length
      ? await databaseServices.prisma.user.findMany({
          where: { id: { in: inviterIds } },
          select: { id: true, displayName: true, username: true }
        })
      : []
    const inviterMap = new Map(inviters.map((u) => [u.id.toString(), u]))

    return requests.map((r) => ({
      userId: r.user.id.toString(),
      username: r.user.username,
      avatar: r.user.avatar,
      fullName: r.user.fullName,
      role: r.role,
      type: r.status === (MemberStatus.PENDING_INVITE as any) ? 'invite' : 'join',
      invitedById: r.invitedById?.toString() ?? null,
      invitedByName: r.invitedById ? (inviterMap.get(r.invitedById.toString())?.displayName ?? null) : null,
      requestedById: null,
      invitedAt: r.joinedAt.toISOString(),
      joinedAt: null
    }))
  }

  async getFriendsToInviteChannel(userId: bigint, channelId: bigint, search: string, page: number, limit: number) {
    const existingMembers = await databaseServices.prisma.channelMember.findMany({
      where: {
        channelId,
        status: {
          in: [MemberStatus.ACTIVE, MemberStatus.BANNED]
        }
      },
      select: { userId: true }
    })
    const excludedUserIds = existingMembers.map((m) => m.userId)
    const keyword = search.trim()
    const skip = (page - 1) * limit

    const where: any = {
      AND: [
        {
          // tìm theo username hoặc fullName
          OR: [
            { username: { contains: keyword, mode: 'insensitive' as const } },
            { fullName: { contains: keyword, mode: 'insensitive' as const } }
          ]
        },
        {
          // phải là bạn bè
          OR: [
            {
              sentFriendRequests: {
                some: {
                  addresseeId: userId,
                  status: FriendStatus.ACCEPTED
                }
              }
            },
            {
              receivedFriendRequests: {
                some: {
                  requesterId: userId,
                  status: FriendStatus.ACCEPTED
                }
              }
            }
          ]
        }
      ]
    }

    if (excludedUserIds.length) {
      // không tìm theo user đã tham gia channel
      where.id = { notIn: excludedUserIds }
    }

    const [users, total] = await Promise.all([
      databaseServices.prisma.user.findMany({
        where,
        select: {
          id: true,
          username: true,
          displayName: true,
          avatar: true,
          fullName: true
        },
        orderBy: { username: 'asc' },
        skip,
        take: limit
      }),
      databaseServices.prisma.user.count({ where })
    ])

    const channelMembers = await databaseServices.prisma.channelMember.findMany({
      where: { channelId, userId: { in: users.map((u) => u.id) } },
      select: { userId: true, status: true }
    })

    const items = users.map((u) => {
      const status = channelMembers.find((m) => m.userId === u.id)?.status
      return {
        id: u.id.toString(),
        username: u.username,
        displayName: u.displayName,
        avatar: u.avatar,
        fullName: u.fullName,
        status: status || null
      }
    })

    return {
      friends: items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    }
  }

  async requestJoinChannel(channelId: bigint, userId: bigint) {
    const channel = await databaseServices.prisma.channel.findUnique({
      where: { id: channelId },
      select: { id: true, workspaceId: true, isPrivate: true, type: true }
    })

    if (!channel || !channel.workspaceId) {
      throw new ErrorWithStatus({
        message: 'Channel không thuộc workspace nào',
        status: httpStatus.BAD_REQUESTED
      })
    }

    if (channel.type === ChannelType.DM) {
      throw new ErrorWithStatus({
        message: 'Không thể gửi yêu cầu tham gia DM channel',
        status: httpStatus.BAD_REQUESTED
      })
    }

    if (channel.isPrivate) {
      throw new ErrorWithStatus({
        message: 'Channel private chỉ có thể được mời, không thể tự xin vào',
        status: httpStatus.FORBIDDEN
      })
    }

    // Kiểm tra trạng thái member hiện tại
    const existing = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } }
    })

    if (existing) {
      if (existing.status === MemberStatus.ACTIVE) {
        throw new ErrorWithStatus({
          message: 'Bạn đã là thành viên của channel này',
          status: httpStatus.BAD_REQUESTED
        })
      }
      if (existing.status === MemberStatus.PENDING_REQUEST) {
        throw new ErrorWithStatus({
          message: 'Bạn đã gửi yêu cầu tham gia channel này trước đó',
          status: httpStatus.BAD_REQUESTED
        })
      }
      if (existing.status === MemberStatus.PENDING_INVITE) {
        throw new ErrorWithStatus({
          message: 'Bạn đang có lời mời tham gia channel này, vui lòng phản hồi lời mời trước',
          status: httpStatus.BAD_REQUESTED
        })
      }
    }

    return await databaseServices.prisma.$transaction(async (tx) => {
      // 1. Upsert channelMember với PENDING_REQUEST
      const channelMember = await tx.channelMember.upsert({
        where: { channelId_userId: { channelId, userId } },
        create: {
          channelId,
          userId,
          role: ChannelMemberRole.MEMBER,
          status: MemberStatus.PENDING_REQUEST,
          joinedAt: new Date()
        },
        update: {
          status: MemberStatus.PENDING_REQUEST
        }
      })

      // 2. Đồng bộ workspaceMember dựa trên tập channelMember của user trong workspace
      await syncWorkspaceMember(tx, channel.workspaceId!, userId, channelId)

      return {
        channelId: channelMember.channelId.toString(),
        userId: channelMember.userId.toString(),
        status: MemberStatus.PENDING_REQUEST as string
      }
    })
  }

  async cancelJoinRequest(channelId: bigint, userId: bigint) {
    const channel = await databaseServices.prisma.channel.findUnique({
      where: { id: channelId },
      select: { workspaceId: true }
    })

    if (!channel?.workspaceId) {
      throw new ErrorWithStatus({
        message: 'Channel không tồn tại hoặc không thuộc workspace nào',
        status: httpStatus.NOTFOUND
      })
    }

    const existing = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } }
    })

    if (!existing) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy yêu cầu tham gia channel của bạn',
        status: httpStatus.NOTFOUND
      })
    }

    if (existing.status !== MemberStatus.PENDING_REQUEST) {
      throw new ErrorWithStatus({
        message: 'Chỉ có thể hủy yêu cầu khi đang ở trạng thái PENDING_REQUEST',
        status: httpStatus.BAD_REQUESTED
      })
    }

    return await databaseServices.prisma.$transaction(async (tx) => {
      // 1. Update channelMember → CANCELED (giữ row để audit, không xóa)
      const channelMember = await tx.channelMember.update({
        where: { channelId_userId: { channelId, userId } },
        data: { status: MemberStatus.CANCELED }
      })

      // 2. Đồng bộ workspaceMember
      await syncWorkspaceMember(tx, channel.workspaceId!, userId, channelId)

      return {
        channelId: channelMember.channelId.toString(),
        userId: channelMember.userId.toString(),
        status: MemberStatus.CANCELED as string
      }
    })
  }

  async inviteUserToChannel(channelId: bigint, userId: bigint, invitedById: bigint) {
    const channel = await databaseServices.prisma.channel.findUnique({
      where: { id: channelId },
      select: { id: true, workspaceId: true }
    })

    if (!channel?.workspaceId) {
      throw new ErrorWithStatus({
        message: 'Channel không tồn tại hoặc không thuộc workspace nào',
        status: httpStatus.NOTFOUND
      })
    }

    // Kiểm tra trạng thái member hiện tại
    const existing = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } }
    })

    if (existing) {
      if (existing.status === MemberStatus.ACTIVE) {
        throw new ErrorWithStatus({
          message: 'User đã là thành viên của channel này',
          status: httpStatus.BAD_REQUESTED
        })
      }
      if (existing.status === MemberStatus.PENDING_INVITE) {
        throw new ErrorWithStatus({
          message: 'Đã có lời mời tham gia channel cho user này',
          status: httpStatus.BAD_REQUESTED
        })
      }
    }

    return await databaseServices.prisma.$transaction(async (tx) => {
      // Upsert channelMember với PENDING_INVITE + invitedById
      const channelMember = await tx.channelMember.upsert({
        where: { channelId_userId: { channelId, userId } },
        create: {
          channelId,
          userId,
          role: ChannelMemberRole.MEMBER,
          status: MemberStatus.PENDING_INVITE,
          invitedById,
          joinedAt: new Date()
        },
        update: {
          status: MemberStatus.PENDING_INVITE,
          invitedById
        }
      })

      // Đồng bộ workspaceMember
      await syncWorkspaceMember(tx, channel.workspaceId!, userId, channelId)

      return {
        channelId: channelMember.channelId.toString(),
        userId: channelMember.userId.toString(),
        status: MemberStatus.PENDING_INVITE as string,
        invitedById: channelMember.invitedById ? channelMember.invitedById.toString() : invitedById.toString(),
        createdAt: channelMember.joinedAt.toISOString()
      }
    })
  }

  async revokeInvite(channelId: bigint, userId: bigint, revokedById: bigint) {
    const channel = await databaseServices.prisma.channel.findUnique({
      where: { id: channelId },
      select: { id: true, workspaceId: true }
    })

    if (!channel?.workspaceId) {
      throw new ErrorWithStatus({
        message: 'Channel không tồn tại hoặc không thuộc workspace nào',
        status: httpStatus.NOTFOUND
      })
    }

    const existing = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } }
    })

    if (!existing || existing.status !== MemberStatus.PENDING_INVITE) {
      throw new ErrorWithStatus({
        message: 'Không có lời mời nào đang pending để thu hồi',
        status: httpStatus.BAD_REQUESTED
      })
    }

    return await databaseServices.prisma.$transaction(async (tx) => {
      // Update channelMember → LEFT (terminal state)
      const channelMember = await tx.channelMember.update({
        where: { channelId_userId: { channelId, userId } },
        data: { status: MemberStatus.LEFT }
      })

      // Đồng bộ workspaceMember
      await syncWorkspaceMember(tx, channel.workspaceId!, userId, channelId)

      return {
        channelId: channelMember.channelId.toString(),
        userId: channelMember.userId.toString(),
        status: MemberStatus.LEFT as string,
        revokedById: revokedById.toString()
      }
    })
  }

  /**
   * Flow #4: User chấp nhận lời mời (PENDING_INVITE -> ACTIVE)
   * - Channel phải thuộc workspace.
   * - Phải có row channelMember với status = PENDING_INVITE của đúng user.
   * - Update status -> ACTIVE, joinedAt = now.
   * - Đồng bộ workspaceMember qua helper syncWorkspaceMember.
   */
  async acceptInvite(channelId: bigint, userId: bigint) {
    const channel = await databaseServices.prisma.channel.findUnique({
      where: { id: channelId },
      select: { id: true, workspaceId: true }
    })

    if (!channel?.workspaceId) {
      throw new ErrorWithStatus({
        message: 'Channel không tồn tại hoặc không thuộc workspace nào',
        status: httpStatus.NOTFOUND
      })
    }

    const existing = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } }
    })

    if (!existing) {
      throw new ErrorWithStatus({
        message: 'Bạn không có lời mời nào cho channel này',
        status: httpStatus.NOTFOUND
      })
    }

    if (existing.status !== MemberStatus.PENDING_INVITE) {
      throw new ErrorWithStatus({
        message: 'Chỉ accept được lời mời đang ở trạng thái PENDING_INVITE',
        status: httpStatus.BAD_REQUESTED
      })
    }

    return await databaseServices.prisma
      .$transaction(async (tx) => {
        // Update channelMember -> ACTIVE
        const channelMember = await tx.channelMember.update({
          where: { channelId_userId: { channelId, userId } },
          data: {
            status: MemberStatus.ACTIVE,
            joinedAt: new Date()
          }
        })

        // Đồng bộ workspaceMember
        await syncWorkspaceMember(tx, channel.workspaceId!, userId, channelId)

        return {
          channelId: channelMember.channelId.toString(),
          userId: channelMember.userId.toString(),
          status: MemberStatus.ACTIVE as string
        }
      })
      .then(async (result) => {
        // Sau khi transaction commit thành công → invalidate cache
        await invalidateChannelMembers(channelId)
        return result
      })
  }

  /**
   * Flow #5: User từ chối lời mời (PENDING_INVITE -> LEFT, terminal)
   * - Channel phải thuộc workspace.
   * - Phải có row channelMember với status = PENDING_INVITE của đúng user.
   * - Update status -> LEFT (giữ row để audit, không xóa).
   * - Không ghi đè joinedAt (giữ timestamp cũ để truy vết).
   * - Đồng bộ workspaceMember qua helper syncWorkspaceMember.
   */
  async rejectInvite(channelId: bigint, userId: bigint) {
    const channel = await databaseServices.prisma.channel.findUnique({
      where: { id: channelId },
      select: { id: true, workspaceId: true }
    })

    if (!channel?.workspaceId) {
      throw new ErrorWithStatus({
        message: 'Channel không tồn tại hoặc không thuộc workspace nào',
        status: httpStatus.NOTFOUND
      })
    }

    const existing = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } }
    })

    if (!existing || existing.status !== MemberStatus.PENDING_INVITE) {
      throw new ErrorWithStatus({
        message: 'Không có lời mời nào để từ chối',
        status: httpStatus.BAD_REQUESTED
      })
    }

    return await databaseServices.prisma.$transaction(async (tx) => {
      // Update channelMember -> LEFT (terminal state, giữ row audit)
      const channelMember = await tx.channelMember.update({
        where: { channelId_userId: { channelId, userId } },
        data: { status: MemberStatus.LEFT }
      })

      // Đồng bộ workspaceMember
      await syncWorkspaceMember(tx, channel.workspaceId!, userId, channelId)

      return {
        channelId: channelMember.channelId.toString(),
        userId: channelMember.userId.toString(),
        status: MemberStatus.LEFT as string
      }
    })
  }

  /**
   * Flow #6: Admin duyệt yêu cầu join (PENDING_REQUEST -> ACTIVE)
   * - Channel phải thuộc workspace.
   * - Phải có row channelMember với status = PENDING_REQUEST của đúng user.
   * - Update status -> ACTIVE, joinedAt = now.
   * - Đồng bộ workspaceMember qua helper syncWorkspaceMember.
   */
  async approveJoinRequest(channelId: bigint, userId: bigint, adminId: bigint) {
    const channel = await databaseServices.prisma.channel.findUnique({
      where: { id: channelId },
      select: { id: true, workspaceId: true }
    })

    if (!channel?.workspaceId) {
      throw new ErrorWithStatus({
        message: 'Channel không tồn tại hoặc không thuộc workspace nào',
        status: httpStatus.NOTFOUND
      })
    }

    const existing = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } }
    })

    if (!existing) {
      throw new ErrorWithStatus({
        message: 'User này không có yêu cầu tham gia channel',
        status: httpStatus.NOTFOUND
      })
    }

    if (existing.status !== MemberStatus.PENDING_REQUEST) {
      throw new ErrorWithStatus({
        message: 'Chỉ approve được yêu cầu đang ở trạng thái PENDING_REQUEST',
        status: httpStatus.BAD_REQUESTED
      })
    }

    return await databaseServices.prisma
      .$transaction(async (tx) => {
        // Update channelMember -> ACTIVE
        const channelMember = await tx.channelMember.update({
          where: { channelId_userId: { channelId, userId } },
          data: {
            status: MemberStatus.ACTIVE,
            joinedAt: new Date()
          }
        })

        // Đồng bộ workspaceMember
        await syncWorkspaceMember(tx, channel.workspaceId!, userId, channelId)

        return {
          channelId: channelMember.channelId.toString(),
          userId: channelMember.userId.toString(),
          status: MemberStatus.ACTIVE as string,
          approvedById: adminId.toString()
        }
      })
      .then(async (result) => {
        // ★ Sau khi transaction commit → user đã chính thức là ACTIVE
        // → cache cũ (không có user này) sẽ sai → phải invalidate
        await invalidateChannelMembers(channelId)
        return result
      })
  }

  /**
   * Flow #7: Admin từ chối yêu cầu join (PENDING_REQUEST -> LEFT, terminal)
   * - Channel phải thuộc workspace.
   * - Phải có row channelMember với status = PENDING_REQUEST của đúng user.
   * - Update status -> LEFT (giữ row để audit, không xóa).
   * - Không ghi đè joinedAt (giữ timestamp cũ để truy vết).
   * - Đồng bộ workspaceMember qua helper syncWorkspaceMember.
   */
  async rejectJoinRequest(channelId: bigint, userId: bigint, adminId: bigint) {
    const channel = await databaseServices.prisma.channel.findUnique({
      where: { id: channelId },
      select: { id: true, workspaceId: true }
    })

    if (!channel?.workspaceId) {
      throw new ErrorWithStatus({
        message: 'Channel không tồn tại hoặc không thuộc workspace nào',
        status: httpStatus.NOTFOUND
      })
    }

    const existing = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } }
    })

    if (!existing || existing.status !== MemberStatus.PENDING_REQUEST) {
      throw new ErrorWithStatus({
        message: 'Không có yêu cầu join nào để từ chối',
        status: httpStatus.BAD_REQUESTED
      })
    }

    return await databaseServices.prisma.$transaction(async (tx) => {
      // Update channelMember -> LEFT (terminal state, giữ row audit)
      const channelMember = await tx.channelMember.update({
        where: { channelId_userId: { channelId, userId } },
        data: { status: MemberStatus.LEFT }
      })

      // Đồng bộ workspaceMember
      await syncWorkspaceMember(tx, channel.workspaceId!, userId, channelId)

      return {
        channelId: channelMember.channelId.toString(),
        userId: channelMember.userId.toString(),
        status: MemberStatus.LEFT as string,
        rejectedById: adminId.toString()
      }
    })
  }

  async updateChannelMemberRole(channelId: bigint, targetUserId: bigint, newRole: ChannelMemberRole, actorId: bigint) {
    const channel = await databaseServices.prisma.channel.findUnique({
      where: { id: channelId },
      select: { id: true }
    })

    if (!channel) {
      throw new ErrorWithStatus({
        message: 'Channel không tồn tại',
        status: httpStatus.NOTFOUND
      })
    }

    // Không cho API này set OWNER.
    if (newRole === ChannelMemberRole.OWNER) {
      throw new ErrorWithStatus({
        message: 'Không thể cấp OWNER channel qua API này',
        status: httpStatus.BAD_REQUESTED
      })
    }

    // Không cho tự đổi vai trò của chính mình.
    // Owner tự hạ quyền → mất OWNER vĩnh viễn, mà API này lại chặn set OWNER
    // nên không ai có thể cấp lại được.
    if (targetUserId === actorId) {
      throw new ErrorWithStatus({
        message: 'Không thể tự đổi vai trò của chính mình',
        status: httpStatus.BAD_REQUESTED
      })
    }

    const target = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId: targetUserId } },
      select: { role: true, status: true }
    })

    if (!target || target.status !== MemberStatus.ACTIVE) {
      throw new ErrorWithStatus({
        message: 'Thành viên channel không tồn tại hoặc không active',
        status: httpStatus.NOTFOUND
      })
    }

    // Không cho đổi role của chủ kênh (OWNER).
    // Lấy từ `channel_members.role` — nguồn sự thật — thay vì `channel.createdById`
    // vì cột này nullable và có thể lệch (owner xoá account → onDelete: SetNull).
    if (target.role === ChannelMemberRole.OWNER) {
      throw new ErrorWithStatus({
        message: 'Không thể đổi role của owner channel',
        status: httpStatus.BAD_REQUESTED
      })
    }

    // Role đã đúng sẵn → không cần ghi DB lại, cũng không cần bắn socket.
    if (target.role === newRole) {
      return {
        channelId: channelId.toString(),
        userId: targetUserId.toString(),
        role: target.role,
        updatedById: actorId.toString(),
        changed: false
      }
    }

    const updated = await databaseServices.prisma.channelMember.update({
      where: { channelId_userId: { channelId, userId: targetUserId } },
      data: { role: newRole }
    })

    await invalidateChannelPermissionContext(channelId, targetUserId)
    await invalidateChannelMembers(channelId)

    return {
      channelId: channelId.toString(),
      userId: targetUserId.toString(),
      role: updated.role,
      updatedById: actorId.toString(),
      changed: true
    }
  }

  async getPinnedMessages(channelId: bigint) {
    const pins = await databaseServices.prisma.pinnedMessage.findMany({
      where: {
        channelId,
        message: {
          deletedAt: null,
          messageType: { not: MessageType.CONFIG }
        }
      },
      orderBy: {
        pinnedAt: 'desc'
      },
      include: {
        message: {
          // Select giống hệt `getMessagesForDM` để shape response đồng nhất.
          select: {
            id: true,
            channelId: true,
            senderId: true,
            content: true,
            messageType: true,
            replyToId: true,
            createdAt: true,
            updatedAt: true,
            deletedAt: true,
            attachments: true,
            sender: {
              select: {
                id: true,
                username: true,
                avatar: true,
                fullName: true,
                channelNicknames: {
                  select: {
                    nickname: true
                  },
                  where: {
                    channelId
                  }
                }
              }
            }
          }
        },
        user: {
          select: {
            id: true,
            username: true,
            avatar: true,
            fullName: true
          }
        }
      }
    })

    return pins.map((pin) => {
      const sender = pin.message.sender
      const nickname = sender.channelNicknames[0]?.nickname

      return {
        id: pin.message.id.toString(),
        channelId: pin.message.channelId.toString(),
        senderId: pin.message.senderId.toString(),
        content: pin.message.content,
        messageType: pin.message.messageType,
        replyToId: pin.message.replyToId?.toString() ?? null,
        createdAt: pin.message.createdAt.toISOString(),
        updatedAt: pin.message.updatedAt.toISOString(),
        deletedAt: pin.message.deletedAt?.toISOString() ?? null,
        attachments: pin.message.attachments,
        isPinned: true,
        pinnedId: pin.id.toString(),
        pinnedBy: pin.pinnedBy.toString(),
        pinnedAt: pin.pinnedAt.toISOString(),
        pinnedByUser: {
          id: pin.user.id.toString(),
          username: pin.user.username,
          avatar: pin.user.avatar,
          fullName: pin.user.fullName
        },
        sender: {
          ...sender,
          nickname: nickname ?? null,
          channelNicknames: undefined
        }
      }
    })
  }

  /**
   * Tạo message CONFIG ghi lại thao tác ghim / bỏ ghim tin nhắn.
   *
   * Payload chứa thông tin của:
   * - Người thực hiện (`actorNickname` / `actorUserName` / `actorUsername`).
   * - Người gửi tin nhắn bị ghim (`targetNickname` / `targetUserName` / `targetUsername`).
   *
   * Nhờ vậy client hiển thị được câu "X đã ghim tin nhắn của Y" mà không cần query thêm.
   */
  private async createPinConfigMessage(params: {
    channelId: bigint
    messageId: bigint
    senderId: bigint
    userId: bigint
    action: 'message_pinned' | 'message_unpinned'
  }) {
    const { channelId, messageId, senderId, userId, action } = params

    // Lấy song song: user gửi tin nhắn + user thực hiện + nickname của cả 2 trong channel.
    const [sender, actorNickname, senderNickname] = await Promise.all([
      databaseServices.prisma.user.findUnique({
        where: { id: senderId },
        select: {
          id: true,
          username: true,
          fullName: true
        }
      }),
      databaseServices.prisma.channelMemberNickname.findUnique({
        where: { channelId_userId: { channelId, userId } },
        select: { nickname: true }
      }),
      databaseServices.prisma.channelMemberNickname.findUnique({
        where: { channelId_userId: { channelId, userId: senderId } },
        select: { nickname: true }
      })
    ])

    const configMessage = await databaseServices.prisma.message.create({
      data: {
        channelId,
        senderId: userId,
        messageType: MessageType.CONFIG,
        content: JSON.stringify({
          action,
          targetMessageId: messageId.toString(),
          targetUserId: sender?.id.toString() ?? senderId.toString(),
          targetUserName: sender?.fullName ?? null,
          targetUsername: sender?.username ?? null,
          targetNickname: senderNickname?.nickname ?? null,
          actorNickname: actorNickname?.nickname ?? null
        })
      },
      include: {
        sender: true
      }
    })

    return {
      ...configMessage,
      id: configMessage.id.toString(),
      channelId: configMessage.channelId.toString(),
      senderId: configMessage.senderId.toString(),
      sender: {
        ...configMessage.sender,
        id: configMessage.sender.id.toString()
      }
    }
  }

  /**
   * Ghim 1 tin nhắn vào channel.
   *
   * Validate:
   * - Tin nhắn tồn tại và thuộc đúng channel này → 404 nếu không khớp
   *   (chặn việc ghim nhầm tin nhắn của channel khác).
   * - Tin nhắn chưa bị xoá → 400.
   * - Tin nhắn không phải hệ thống (CONFIG) → 400.
   *
   * Trả về message theo CÙNG SHAPE với API messages (`GET /channels/:id/messages`)
   * kèm metadata ghim, để client tái dùng được component hiển thị tin nhắn.
   */
  async pinMessage(channelId: bigint, messageId: bigint, userId: bigint) {
    const message = await databaseServices.prisma.message.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        channelId: true,
        senderId: true,
        content: true,
        messageType: true,
        replyToId: true,
        createdAt: true,
        updatedAt: true,
        deletedAt: true,
        attachments: true,
        sender: {
          select: {
            id: true,
            username: true,
            avatar: true,
            fullName: true,
            channelNicknames: {
              select: {
                nickname: true
              },
              where: {
                channelId
              }
            }
          }
        }
      }
    })

    if (!message || message.channelId !== channelId) {
      throw new ErrorWithStatus({
        message: 'Tin nhắn không tồn tại trong channel này',
        status: httpStatus.NOTFOUND
      })
    }

    // Capture TRƯỚC khi TS narrow `deletedAt` thành `null` (sau check bên dưới).
    const deletedAt = message.deletedAt

    if (message.deletedAt !== null) {
      throw new ErrorWithStatus({
        message: 'Không thể ghim tin nhắn đã bị xoá',
        status: httpStatus.BAD_REQUESTED
      })
    }

    if (message.messageType === MessageType.CONFIG) {
      throw new ErrorWithStatus({
        message: 'Không thể ghim tin nhắn hệ thống',
        status: httpStatus.BAD_REQUESTED
      })
    }

    // `messageId` là unique → upsert để tránh lỗi P2002 khi ghim lại 2 lần.
    const pin = await databaseServices.prisma.pinnedMessage.upsert({
      where: { messageId },
      create: {
        channelId,
        messageId,
        pinnedBy: userId
      },
      update: {
        // Ghim lại → coi như ghim mới → đưa lên đầu danh sách.
        pinnedBy: userId,
        pinnedAt: new Date()
      }
    })

    const user = await databaseServices.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        avatar: true,
        fullName: true
      }
    })

    // Message CONFIG (system log): ghi lại việc ghim tin nhắn của ai.
    const configMessage = await this.createPinConfigMessage({
      channelId,
      messageId,
      senderId: message.senderId,
      userId,
      action: 'message_pinned'
    })

    const sender = message.sender
    const nickname = sender.channelNicknames[0]?.nickname

    return {
      // Message theo shape của API messages
      id: message.id.toString(),
      channelId: message.channelId.toString(),
      senderId: message.senderId.toString(),
      content: message.content,
      messageType: message.messageType,
      replyToId: message.replyToId?.toString() ?? null,
      createdAt: message.createdAt.toISOString(),
      updatedAt: message.updatedAt.toISOString(),
      deletedAt: deletedAt?.toISOString() ?? null,
      attachments: message.attachments,
      isPinned: true,
      // Metadata ghim
      pinnedId: pin.id.toString(),
      pinnedBy: pin.pinnedBy.toString(),
      pinnedAt: pin.pinnedAt.toISOString(),
      pinnedByUser: {
        id: user?.id.toString() ?? userId.toString(),
        username: user?.username ?? null,
        avatar: user?.avatar ?? null,
        fullName: user?.fullName ?? null
      },
      sender: {
        ...sender,
        nickname: nickname ?? null,
        channelNicknames: undefined
      },
      configMessage
    }
  }

  /**
   * Bỏ ghim 1 tin nhắn khỏi channel.
   *
   * Kiểm tra `channelId` khớp để không xoá nhầm pin của channel khác
   * (message thuộc đúng 1 channel nên tự nó đã là ràng buộc, nhưng vẫn kiểm tra
   * để trả về đúng mã lỗi cho client).
   *
   */
  async unpinMessage(
    channelId: bigint,
    messageId: bigint,
    userId: bigint
  ): Promise<{ count: number; configMessage: unknown }> {
    // Lấy thông tin message gốc TRƯỚC khi xoá pin (để tạo message CONFIG).
    const originMessage = await databaseServices.prisma.message.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        channelId: true,
        senderId: true
      }
    })

    const { count } = await databaseServices.prisma.pinnedMessage.deleteMany({
      where: {
        channelId,
        messageId
      }
    })

    let configMessage: unknown = null

    if (count > 0 && originMessage && originMessage.channelId === channelId) {
      configMessage = await this.createPinConfigMessage({
        channelId,
        messageId,
        senderId: originMessage.senderId,
        userId,
        action: 'message_unpinned'
      })
    }

    return { count, configMessage }
  }
}

export async function syncWorkspaceMember(
  tx: Prisma.TransactionClient,
  workspaceId: bigint,
  userId: bigint,
  channelId?: bigint
): Promise<void> {
  // 1. Đếm channelMember theo status (kèm join channel.workspaceId)
  const [nActive, nPending, nBanned, nEverActive] = await Promise.all([
    tx.channelMember.count({
      where: {
        userId,
        status: MemberStatus.ACTIVE,
        channel: { workspaceId }
      }
    }),
    tx.channelMember.count({
      where: {
        userId,
        status: { in: [MemberStatus.PENDING_REQUEST, MemberStatus.PENDING_INVITE] },
        channel: { workspaceId }
      }
    }),
    tx.channelMember.count({
      where: {
        userId,
        status: MemberStatus.BANNED,
        channel: { workspaceId }
      }
    }),
    // Kiểm tra user đã từng thuộc workspace chưa (qua các terminal state ACTIVE/LEFT/BANNED)
    tx.channelMember.count({
      where: {
        userId,
        status: { in: [MemberStatus.ACTIVE, MemberStatus.LEFT, MemberStatus.BANNED] },
        channel: { workspaceId }
      }
    })
  ])

  const wsMember = await tx.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } }
  })

  let newStatus: MemberStatus | null
  if (nActive > 0) {
    newStatus = MemberStatus.ACTIVE
  } else if (nPending > 0) {
    newStatus = MemberStatus.PENDING_REQUEST
  } else if (nBanned > 0) {
    newStatus = MemberStatus.BANNED
  } else if (nEverActive > 0) {
    newStatus = MemberStatus.LEFT // giữ row audit
  } else {
    newStatus = null // xóa row
  }

  // 4. Áp dụng
  if (newStatus === null) {
    if (wsMember) {
      await tx.workspaceMember.delete({
        where: { workspaceId_userId: { workspaceId, userId } }
      })
    }
    return
  }

  if (!wsMember) {
    await tx.workspaceMember.create({
      data: {
        workspaceId,
        userId,
        role: WorkspaceMemberRole.MEMBER,
        status: newStatus,
        joinedAt: new Date()
      }
    })
    return
  }

  if (wsMember.status !== newStatus) {
    await tx.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId, userId } },
      data: { status: newStatus }
    })
  }

  // ★ Invalidate cache phân quyền của user trong channel vừa thay đổi.
  // Hàm này là "choke point" duy nhất cho mọi flow đổi membership
  // (mời / accept / rời / duyệt / từ chối / hủy request) → gọi ở đây là đủ.
  if (channelId !== undefined) {
    await invalidateChannelPermissionContext(channelId, userId)
    await invalidateChannelMembers(channelId)
  }
}

export default new ChannelService()

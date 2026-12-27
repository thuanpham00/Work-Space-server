/* eslint-disable @typescript-eslint/no-explicit-any */
import { configChannel, INVITE_LINK_CREATE_COOLDOWN_MS } from '~/constants/channel'
import {
  ChannelMemberRole,
  ChannelType,
  DMRequestStatus,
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
import { generateUniqueInviteCode, unifiedToEmoji } from '~/utils/utils'
import { envConfig } from '~/utils/config'
import type { Prisma } from '~/generated/prisma/client'
import {
  invalidateChannelLatestMessage,
  invalidateChannelMembers,
  invalidateChannelPermissionContext
} from './redis.services'
import { assertNotBlocked } from './relation.services'
import { getUnreadCountForUser, invalidateUnread, removeActiveChannel } from './unread.services'

/** 1 row reaction thô của Prisma (đủ field để gộp). */
type ReactionRow = {
  userId: bigint
  emoji: {
    unicode: string
    shortcode: string
  }
  user: {
    id: bigint
    fullName: string | null
    username: string | null
    avatar: string | null
  }
}

/**
 * Gộp các row `message_reactions` thành `ReactionGroup[]` theo emoji.
 *
 * Dùng chung cho:
 * - `getAggregatedReactions` (API thả / gỡ cảm xúc)
 * - `getMessagesForDM` (API messages, include reactions)
 *
 * Thứ tự: count giảm dần, cùng count thì nhóm xuất hiện trước (theo `createdAt`
 * của row đầu tiên) đứng trước → UI không nhảy lung tung giữa các lần refetch.
 */
const groupReactionRows = (rows: ReactionRow[], currentUserId: bigint) => {
  const groups = new Map<
    string,
    { unified: string; shortcode: string; users: ReactionRow['user'][]; firstAt: number }
  >()

  for (const row of rows) {
    const unified = row.emoji.unicode
    const existing = groups.get(unified)

    if (existing) {
      existing.users.push(row.user)
      continue
    }

    groups.set(unified, {
      unified,
      shortcode: row.emoji.shortcode,
      users: [row.user],
      firstAt: groups.size
    })
  }

  return [...groups.values()]
    .sort((a, b) => b.users.length - a.users.length || a.firstAt - b.firstAt)
    .map((group) => ({
      // Server không lưu ký tự emoji → dựng lại từ codepoint.
      emoji: unifiedToEmoji(group.unified),
      unified: group.unified,
      shortcode: group.shortcode,
      count: group.users.length,
      userIds: group.users.map((user) => user.id.toString()),
      // Danh sách người đã thả → client hiển thị tooltip "ai thả cảm xúc này".
      users: group.users.map((user) => ({
        id: user.id.toString(),
        fullName: user.fullName,
        username: user.username,
        avatar: user.avatar
      })),
      reactedByMe: group.users.some((user) => user.id === currentUserId)
    }))
}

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
        },
        // Link mời mặc định, không hết hạn → kênh mới luôn có link để chia sẻ.
        invites: {
          create: {
            code: await generateUniqueInviteCode(databaseServices.prisma),
            status: ChannelInviteStatus.ACTIVE,
            expiresAt: null,
            createdById: creatorId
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

  /**
   * Mốc "đã xóa tới đâu" của user trong channel (null = chưa từng xóa).
   * Tin có id <= mốc bị ẩn với riêng user này - dùng chung cho mọi query đọc tin.
   */
  async getClearedUpToMessageId(channelId: bigint, userId: bigint): Promise<bigint | null> {
    const member = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } },
      select: { clearedUpToMessageId: true }
    })
    return member?.clearedUpToMessageId ?? null
  }

  async getMessagesForDM(channelId: bigint, limit: number, page: number, currentUserId: bigint) {
    // "Xóa cuộc trò chuyện" là per-user: chỉ ẩn tin cũ với chính người xóa.
    const clearedUpTo = await this.getClearedUpToMessageId(channelId, currentUserId)

    // Điều kiện chung cho cả danh sách lẫn count → phân trang không lệch.
    const where: Prisma.MessageWhereInput = {
      channelId,
      // Tin đã thu hồi không hiện trong khung chat.
      deletedAt: null,
      ...(clearedUpTo !== null ? { id: { gt: clearedUpTo } } : {})
    }

    const [messages, total] = await Promise.all([
      databaseServices.prisma.message.findMany({
        where,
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
          },
          // Tin gốc để client render preview; vẫn trả về khi đã thu hồi (deletedAt != null)
          // → client hiển thị "Tin nhắn gốc đã bị xóa" thay vì mất ngữ cảnh.
          replyTo: {
            select: {
              id: true,
              senderId: true,
              content: true,
              messageType: true,
              deletedAt: true,
              // Đính kèm của tin gốc → client render thumbnail ảnh / tên file trong reply preview.
              attachments: {
                select: {
                  id: true,
                  fileName: true,
                  fileUrl: true,
                  mimeType: true
                }
              },
              sender: {
                select: { id: true, fullName: true, username: true }
              }
            }
          },
          // Cảm xúc của tin nhắn → gộp lại thành ReactionGroup ở bước map bên dưới.
          reactions: {
            orderBy: { createdAt: 'asc' },
            select: {
              userId: true,
              emoji: {
                select: {
                  unicode: true,
                  shortcode: true
                }
              },
              // Lấy thông tin người thả để client hiện tooltip.
              user: {
                select: {
                  id: true,
                  fullName: true,
                  username: true,
                  avatar: true
                }
              }
            }
          }
        }
      }),
      databaseServices.prisma.message.count({
        where
      })
    ])

    const messagesWithNicknames = messages.map((message) => {
      const sender = message.sender
      const nickname = sender.channelNicknames[0]?.nickname
      const replyTo = message.replyTo
      return {
        ...message,
        isPinned: message.pinned !== null,
        // `pinned` là dữ liệu nội bộ → không lộ ra response.
        pinned: undefined,
        // `reactions` thô (rows) → gộp thành ReactionGroup[] theo emoji.
        reactions: groupReactionRows(message.reactions, currentUserId),
        // Chuẩn hoá BigInt → string để khớp type client (Message.replyTo).
        // Tin gốc đã bị user này "xóa cuộc trò chuyện" → không lộ nội dung.
        replyTo:
          replyTo && (clearedUpTo === null || replyTo.id > clearedUpTo)
            ? {
                id: replyTo.id.toString(),
                senderId: replyTo.senderId.toString(),
                content: replyTo.content,
                messageType: replyTo.messageType,
                deletedAt: replyTo.deletedAt?.toISOString() ?? null,
                attachments: replyTo.attachments.map((attachment) => ({
                  id: attachment.id.toString(),
                  fileName: attachment.fileName,
                  fileUrl: attachment.fileUrl,
                  mimeType: attachment.mimeType
                })),
                sender: { ...replyTo.sender, id: replyTo.sender.id.toString() }
              }
            : null,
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

  /**
   * "Xóa cuộc trò chuyện" phía user (kiểu WhatsApp).
   *
   * Không xóa row nào: set `ChannelMember.clearedUpToMessageId = max(message.id)` của channel
   * → mọi query đọc tin của user này lọc `id > mốc`. Người kia giữ nguyên lịch sử.
   * Đồng thời đẩy `lastReadMessageId` lên mốc để unread về 0.
   */
  async clearConversation(channelId: bigint, userId: bigint) {
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
      select: { type: true }
    })

    if (!channel) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy channel',
        status: httpStatus.NOTFOUND
      })
    }

    if (channel.type !== ChannelType.DM) {
      throw new ErrorWithStatus({
        message: 'Chỉ xóa được cuộc trò chuyện DM',
        status: httpStatus.BAD_REQUESTED
      })
    }

    return await databaseServices.prisma.$transaction(async (tx) => {
      const maxMessage = await tx.message.findFirst({
        where: { channelId },
        orderBy: { id: 'desc' },
        select: { id: true }
      })

      const clearedUpToMessageId = maxMessage?.id ?? null

      const member = await tx.channelMember.update({
        where: { channelId_userId: { channelId, userId } },
        data: { clearedUpToMessageId, clearedAt: new Date() },
        select: { clearedUpToMessageId: true, clearedAt: true }
      })

      if (clearedUpToMessageId !== null) {
        await tx.channelReadState.upsert({
          where: { userId_channelId: { userId, channelId } },
          create: {
            userId,
            channelId,
            lastReadMessageId: clearedUpToMessageId,
            lastReadAt: new Date()
          },
          update: {
            lastReadMessageId: clearedUpToMessageId,
            lastReadAt: new Date()
          }
        })
      }

      return member
    })
  }

  async getAttachmentsForChannel(channelId: bigint, userId: bigint, limit: number, page: number, type: string) {
    // "Xóa cuộc trò chuyện" là per-user → panel media không được lộ attachment của tin đã ẩn.
    const clearedUpTo = await this.getClearedUpToMessageId(channelId, userId)

    // lấy danh sách tin nhắn thuộc về channelId từ đó lấy danh sách attachments

    // nếu type === image thì attachment.mimeType.startsWith("image/")
    // nếu type === file thì !attachment.mimeType.startsWith("image/")
    const where = {
      message: {
        channelId,
        ...(clearedUpTo !== null ? { id: { gt: clearedUpTo } } : {})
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

  async getChannelStatus(channelId: bigint, userId: bigint, options: { allowPrivate?: boolean } = {}) {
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
      databaseServices.prisma.channel.findFirst({
        where: {
          id: channelId,
          deletedAt: null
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

    // Mặc định không trả metadata của kênh riêng tư cho người ngoài: link mời của kênh
    // private không hợp lệ, và đây cũng là lớp chặn cuối nếu kênh vừa chuyển private
    // sau khi `getChannelByInviteCode` đã kiểm tra (TOCTOU) → 404 thay vì lộ dữ liệu.
    if (!options.allowPrivate && channel?.isPrivate) {
      const isMember =
        channelMember !== null &&
        (channelMember.status === MemberStatus.ACTIVE || channelMember.status === MemberStatus.PENDING_INVITE)

      if (!isMember) {
        throw new ErrorWithStatus({
          message: 'Link mời không hợp lệ hoặc đã hết hạn',
          status: httpStatus.NOTFOUND
        })
      }
    }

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

  async updateChannel(channelId: bigint, body: UpdateChannelBody, actorId: bigint) {
    // Kiểm tra channel có tồn tại không
    const existingChannel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null }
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

    const privacyChanged = body.isPrivate !== undefined && body.isPrivate !== existingChannel.isPrivate

    // Đổi privacy:
    // - Public → private: link mời trở nên vô dụng (request-join chặn private) và
    //   còn làm lộ tên/mô tả/thành viên kênh private cho ai đang giữ link
    //   → thu hồi toàn bộ link ACTIVE ngay, coi như admin đã "đóng cửa".
    // - Private → public: kênh public luôn có link để chia sẻ (giống kênh mới tạo)
    //   → tạo link không hết hạn nếu chưa có link ACTIVE nào.
    //
    // Cập nhật channel + xử lý link trong CÙNG transaction: không có khoảng thời gian
    // kênh đã private nhưng link vẫn ACTIVE (hoặc ngược lại) nếu request lỗi giữa chừng.
    const result = await databaseServices.prisma.$transaction(async (tx) => {
      const updated = await tx.channel.update({
        where: { id: channelId },
        data: updateData
      })

      if (!privacyChanged) return { channel: updated, revoked: [], created: null }

      const activeInvites = await tx.channelInvite.findMany({
        where: { channelId, status: ChannelInviteStatus.ACTIVE },
        select: { id: true, code: true }
      })

      // Dùng `updated.isPrivate` (giá trị thật trong transaction), không dùng body.
      if (updated.isPrivate) {
        if (activeInvites.length === 0) return { channel: updated, revoked: [], created: null }

        await tx.channelInvite.updateMany({
          where: { id: { in: activeInvites.map((invite) => invite.id) } },
          data: {
            status: ChannelInviteStatus.REVOKED,
            revokedAt: new Date(),
            revokedById: actorId
          }
        })

        return { channel: updated, revoked: activeInvites.map((invite) => invite.code), created: null }
      }

      // Private → public: đã có link ACTIVE thì giữ nguyên, chưa có thì tạo mới.
      if (activeInvites.length > 0) return { channel: updated, revoked: [], created: null }

      const invite = await tx.channelInvite.create({
        data: {
          code: await generateUniqueInviteCode(tx),
          channelId,
          status: ChannelInviteStatus.ACTIVE,
          expiresAt: null,
          createdById: actorId
        }
      })

      return { channel: updated, revoked: [], created: invite.code }
    })

    const { channel: updatedChannel, revoked: revokedInviteCodes, created: createdInviteCode } = result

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
      revokedInviteCodes,
      createdInviteCode,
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
    const now = new Date()

    const invite = await databaseServices.prisma.channelInvite.findFirst({
      where: {
        channelId,
        status: ChannelInviteStatus.ACTIVE
      },
      orderBy: { createdAt: 'desc' },
      include: {
        createdBy: {
          select: { id: true, fullName: true, username: true }
        }
      }
    })

    if (!invite) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy link mời',
        status: httpStatus.NOTFOUND
      })
    }

    // Link ACTIVE nhưng đã quá hạn: vẫn trả về kèm isExpired để UI phân biệt
    // "chưa từng có link" (404) với "link vừa hết hạn" (200 + isExpired).
    // Không revoke ở đây: GET là thao tác đọc, việc dọn do job định kỳ đảm nhận.
    const isExpired = invite.expiresAt !== null && invite.expiresAt.getTime() <= now.getTime()

    return {
      code: invite.code,
      url: `${envConfig.frontend_url}/invite/${invite.code}`,
      expiresAt: invite.expiresAt ? invite.expiresAt.toISOString() : null,
      isExpired,
      createdBy: invite.createdBy
        ? {
            id: invite.createdBy.id.toString(),
            fullName: invite.createdBy.fullName,
            username: invite.createdBy.username
          }
        : null,
      createdAt: invite.createdAt.toISOString()
    }
  }

  /**
   * Tạo link invite mới cho channel (OWNER/ADMIN).
   * - Revoke link ACTIVE cũ (nếu có) trước khi tạo mới → atomic.
   * - ttlSeconds: number = TTL giây; null = không hết hạn; undefined = mặc định 7 ngày.
   * - Cooldown: đang có link ACTIVE tạo < 15 phút trước thì chặn (tránh rotate liên tục
   *   làm vô hiệu link đang chia sẻ). Link đã hết hạn thì được tạo ngay.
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
      // 0. Cooldown: link ACTIVE còn hạn vừa được tạo < INVITE_LINK_CREATE_COOLDOWN_MS
      const activeLink = await tx.channelInvite.findFirst({
        where: {
          channelId,
          status: ChannelInviteStatus.ACTIVE,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true }
      })

      if (activeLink) {
        const remainingMs = activeLink.createdAt.getTime() + INVITE_LINK_CREATE_COOLDOWN_MS - Date.now()
        if (remainingMs > 0) {
          throw new ErrorWithStatus({
            message: `Vừa tạo link mới, vui lòng chờ ${Math.ceil(remainingMs / 60000)} phút trước khi tạo lại`,
            status: httpStatus.TOO_MANY_REQUESTS
          })
        }
      }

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

  /**
   * Dọn link ACTIVE đã quá hạn → REVOKED (job định kỳ gọi).
   *
   * Lý do: link hết hạn không còn dùng được nhưng vẫn mang status ACTIVE trong DB,
   * làm sai lệch giả định "mỗi channel tối đa 1 link ACTIVE" và phình dữ liệu rác.
   * `revokedById = null` vì đây là hết hạn tự nhiên, không phải ai thu hồi.
   */
  async cleanupExpiredInviteLinks() {
    const result = await databaseServices.prisma.channelInvite.updateMany({
      where: {
        status: ChannelInviteStatus.ACTIVE,
        expiresAt: { not: null, lte: new Date() }
      },
      data: {
        status: ChannelInviteStatus.REVOKED,
        revokedAt: new Date(),
        revokedById: null
      }
    })

    return result.count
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
    // Người đã chặn (2 chiều) không được hiện trong list mời.
    const blocks = await databaseServices.prisma.userBlock.findMany({
      where: {
        OR: [{ blockerId: userId }, { blockedId: userId }]
      },
      select: { blockerId: true, blockedId: true }
    })
    const blockedUserIds = blocks.map((b) => (b.blockerId === userId ? b.blockedId : b.blockerId))

    const existingMembers = await databaseServices.prisma.channelMember.findMany({
      where: {
        channelId,
        status: {
          in: [MemberStatus.ACTIVE, MemberStatus.BANNED]
        }
      },
      select: { userId: true }
    })
    const excludedUserIds = [...existingMembers.map((m) => m.userId), ...blockedUserIds]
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
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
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
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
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
    // Người mời / người được mời đã chặn nhau → không mời được.
    await assertNotBlocked(invitedById, userId)

    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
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
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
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
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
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
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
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
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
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
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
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
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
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

  /**
   * Kick thành viên khỏi channel group (OWNER: ADMIN/MEMBER, ADMIN: MEMBER).
   *
   * - Ghi `status = LEFT` (giữ row + tin nhắn, mời lại được).
   * - Không kick OWNER channel, không kick OWNER workspace, không tự kick.
   * - Đồng bộ workspaceMember qua `syncWorkspaceMember`: hết kênh ACTIVE → LEFT.
   */
  async kickChannelMember(channelId: bigint, targetUserId: bigint, actorId: bigint) {
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
      select: {
        id: true,
        name: true,
        type: true,
        workspaceId: true,
        workspace: { select: { ownerId: true } }
      }
    })

    if (!channel) {
      throw new ErrorWithStatus({
        message: 'Channel không tồn tại',
        status: httpStatus.NOTFOUND
      })
    }

    if (channel.type === ChannelType.DM) {
      throw new ErrorWithStatus({
        message: 'Không thể kick thành viên trong hội thoại trực tiếp',
        status: httpStatus.BAD_REQUESTED
      })
    }

    if (targetUserId === actorId) {
      throw new ErrorWithStatus({
        message: 'Không thể tự kick chính mình',
        status: httpStatus.BAD_REQUESTED
      })
    }

    const members = await databaseServices.prisma.channelMember.findMany({
      where: { channelId, userId: { in: [actorId, targetUserId] } },
      select: { userId: true, role: true, status: true }
    })

    const actor = members.find((m) => m.userId === actorId)
    const target = members.find((m) => m.userId === targetUserId)

    if (!target || target.status !== MemberStatus.ACTIVE) {
      throw new ErrorWithStatus({
        message: 'Thành viên channel không tồn tại hoặc không active',
        status: httpStatus.NOTFOUND
      })
    }

    if (target.role === ChannelMemberRole.OWNER) {
      throw new ErrorWithStatus({
        message: 'Không thể kick chủ kênh',
        status: httpStatus.BAD_REQUESTED
      })
    }

    if (channel.workspace?.ownerId === targetUserId) {
      throw new ErrorWithStatus({
        message: 'Không thể kick chủ workspace',
        status: httpStatus.BAD_REQUESTED
      })
    }

    const canKick =
      actor?.role === ChannelMemberRole.OWNER ||
      (actor?.role === ChannelMemberRole.ADMIN && target.role === ChannelMemberRole.MEMBER)

    if (!canKick) {
      throw new ErrorWithStatus({
        message: 'Bạn không đủ quyền kick thành viên này',
        status: httpStatus.FORBIDDEN
      })
    }

    await databaseServices.prisma.$transaction(async (tx) => {
      await tx.channelMember.update({
        where: { channelId_userId: { channelId, userId: targetUserId } },
        // Rời/kích xong thì mất toàn bộ quyền: vào lại mặc định là MEMBER.
        data: { status: MemberStatus.LEFT, role: ChannelMemberRole.MEMBER }
      })

      if (channel.workspaceId) {
        await syncWorkspaceMember(tx, channel.workspaceId, targetUserId, channelId)
      }
    })

    await invalidateChannelPermissionContext(channelId, targetUserId)
    await invalidateChannelMembers(channelId)

    return {
      channelId: channelId.toString(),
      channelName: channel.name,
      workspaceId: channel.workspaceId ? channel.workspaceId.toString() : null,
      userId: targetUserId.toString(),
      kickedById: actorId.toString()
    }
  }

  /**
   * Tự rời khỏi channel group (ADMIN/MEMBER).
   *
   * - OWNER không được rời (kênh luôn phải có chủ) → chỉ có thể xóa kênh.
   * - DM không áp dụng (rời DM = ẩn hội thoại, flow khác).
   * - Ghi `status = LEFT`, đồng bộ workspaceMember qua `syncWorkspaceMember`.
   */
  async leaveChannel(channelId: bigint, userId: bigint) {
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
      select: { id: true, name: true, type: true, workspaceId: true }
    })

    if (!channel) {
      throw new ErrorWithStatus({
        message: 'Channel không tồn tại',
        status: httpStatus.NOTFOUND
      })
    }

    if (channel.type === ChannelType.DM) {
      throw new ErrorWithStatus({
        message: 'Không thể rời hội thoại trực tiếp qua API này',
        status: httpStatus.BAD_REQUESTED
      })
    }

    const member = await databaseServices.prisma.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } },
      select: { role: true, status: true }
    })

    if (!member || member.status !== MemberStatus.ACTIVE) {
      throw new ErrorWithStatus({
        message: 'Bạn không phải thành viên của channel này',
        status: httpStatus.FORBIDDEN
      })
    }

    if (member.role === ChannelMemberRole.OWNER) {
      throw new ErrorWithStatus({
        message: 'Chủ kênh không thể rời kênh, hãy xóa kênh thay thế',
        status: httpStatus.BAD_REQUESTED
      })
    }

    await databaseServices.prisma.$transaction(async (tx) => {
      await tx.channelMember.update({
        where: { channelId_userId: { channelId, userId } },
        // Rời/kích xong thì mất toàn bộ quyền: vào lại mặc định là MEMBER.
        data: { status: MemberStatus.LEFT, role: ChannelMemberRole.MEMBER }
      })

      if (channel.workspaceId) {
        await syncWorkspaceMember(tx, channel.workspaceId, userId, channelId)
      }
    })

    await invalidateChannelPermissionContext(channelId, userId)
    await invalidateChannelMembers(channelId)

    return {
      channelId: channelId.toString(),
      channelName: channel.name,
      workspaceId: channel.workspaceId ? channel.workspaceId.toString() : null,
      userId: userId.toString()
    }
  }

  /**
   * Đóng kênh (soft delete) - chỉ channel OWNER.
   *
   * - Chặn DM.
   * - Chặn xóa kênh active cuối cùng của workspace (workspace luôn còn >= 1 kênh).
   * - Đánh cờ `deletedAt`/`deletedById`, KHÔNG xóa data (member, tin nhắn, invite...).
   * - Đồng bộ workspaceMember cho từng member ACTIVE sau khi ẩn kênh.
   * - Dọn Redis: unread counter, active-channel ZSET, member cache, permission context.
   */
  async closeChannel(channelId: bigint, actorId: bigint) {
    const channel = await databaseServices.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
      select: {
        id: true,
        name: true,
        type: true,
        workspaceId: true,
        members: {
          where: { status: MemberStatus.ACTIVE },
          select: { userId: true, role: true, status: true }
        }
      }
    })

    if (!channel) {
      throw new ErrorWithStatus({
        message: 'Channel không tồn tại',
        status: httpStatus.NOTFOUND
      })
    }

    if (channel.type === ChannelType.DM) {
      throw new ErrorWithStatus({
        message: 'Không thể đóng hội thoại trực tiếp bằng API này',
        status: httpStatus.BAD_REQUESTED
      })
    }

    const actor = channel.members.find((m) => m.userId === actorId)
    if (!actor || actor.status !== MemberStatus.ACTIVE) {
      throw new ErrorWithStatus({
        message: 'Bạn không phải thành viên của channel này',
        status: httpStatus.FORBIDDEN
      })
    }

    if (actor.role !== ChannelMemberRole.OWNER) {
      throw new ErrorWithStatus({
        message: 'Chỉ chủ kênh mới có thể đóng kênh',
        status: httpStatus.FORBIDDEN
      })
    }

    if (channel.workspaceId) {
      const remaining = await databaseServices.prisma.channel.count({
        where: {
          workspaceId: channel.workspaceId,
          id: { not: channelId },
          deletedAt: null
        }
      })

      if (remaining <= 0) {
        throw new ErrorWithStatus({
          message: 'Không thể đóng kênh cuối cùng của workspace',
          status: httpStatus.BAD_REQUESTED
        })
      }
    }

    const memberIds = channel.members.map((m) => m.userId)

    await databaseServices.prisma.$transaction(async (tx) => {
      await tx.channel.update({
        where: { id: channelId },
        data: { deletedAt: new Date(), deletedById: actorId }
      })

      if (channel.workspaceId) {
        for (const memberId of memberIds) {
          await syncWorkspaceMember(tx, channel.workspaceId, memberId, channelId)
        }
      }
    })

    const channelIdStr = channelId.toString()
    await invalidateUnread(channelIdStr)
    await removeActiveChannel(channelIdStr)
    await invalidateChannelMembers(channelId)
    // Xoá toàn bộ perm cache của kênh (kể cả pending member) vì kênh đã đóng.
    await invalidateChannelPermissionContext(channelId)

    return {
      channelId: channelIdStr,
      channelName: channel.name,
      workspaceId: channel.workspaceId ? channel.workspaceId.toString() : null,
      deletedById: actorId.toString()
    }
  }

  async getPinnedMessages(channelId: bigint, userId: bigint) {
    // "Xóa cuộc trò chuyện" là per-user → không lộ nội dung tin đã ẩn qua danh sách ghim.
    const clearedUpTo = await this.getClearedUpToMessageId(channelId, userId)

    const pins = await databaseServices.prisma.pinnedMessage.findMany({
      where: {
        channelId,
        message: {
          deletedAt: null,
          messageType: { not: MessageType.CONFIG },
          ...(clearedUpTo !== null ? { id: { gt: clearedUpTo } } : {})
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
   * Đảm bảo tin nhắn tồn tại, thuộc đúng channel và cho phép thả cảm xúc.
   *
   * Dùng chung cho add / remove reaction (và các bước sau nếu cần) để không
   * lặp lại validate:
   * - Không tồn tại hoặc thuộc channel khác → 404 (chặn thả nhầm tin channel khác).
   * - Đã bị xoá → 400.
   * - Tin hệ thống (CONFIG) → 400.
   */
  private async ensureReactableMessage(channelId: bigint, messageId: bigint) {
    const message = await databaseServices.prisma.message.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        channelId: true,
        messageType: true,
        deletedAt: true
      }
    })

    if (!message || message.channelId !== channelId) {
      throw new ErrorWithStatus({
        message: 'Tin nhắn không tồn tại trong channel này',
        status: httpStatus.NOTFOUND
      })
    }

    if (message.deletedAt !== null) {
      throw new ErrorWithStatus({
        message: 'Không thể thả cảm xúc tin nhắn đã bị xoá',
        status: httpStatus.BAD_REQUESTED
      })
    }

    if (message.messageType === MessageType.CONFIG) {
      throw new ErrorWithStatus({
        message: 'Không thể thả cảm xúc tin nhắn hệ thống',
        status: httpStatus.BAD_REQUESTED
      })
    }

    return message
  }

  /**
   * Lấy toàn bộ cảm xúc của 1 tin nhắn, đã gộp theo emoji.
   *
   * Trả về trạng thái ĐẦY ĐỦ (không phải delta) → client chỉ cần thay thế,
   * không phải cộng dồn → tránh double-count khi vừa optimistic vừa nhận socket.
   *
   * Thứ tự: count giảm dần, cùng count thì theo `createdAt` sớm nhất của nhóm
   * (emoji được thả trước đứng trước) để UI không nhảy lung tung.
   */
  async getAggregatedReactions(messageId: bigint, currentUserId: bigint) {
    const rows = await databaseServices.prisma.messageReaction.findMany({
      where: { messageId },
      orderBy: { createdAt: 'asc' },
      select: {
        userId: true,
        emoji: {
          select: {
            unicode: true,
            shortcode: true
          }
        },
        user: {
          select: {
            id: true,
            fullName: true,
            username: true,
            avatar: true
          }
        }
      }
    })

    return groupReactionRows(rows, currentUserId)
  }

  /**
   * Thả cảm xúc lên 1 tin nhắn.
   *
   * Idempotent nhờ composite key `(messageId, userId, emojiId)`:
   * - `emoji` upsert theo `unicode` (client chỉ gửi `unified`).
   * - reaction upsert theo composite key → thả lại cùng emoji không lỗi P2002.
   *
   * Trả về danh sách cảm xúc ĐẦY ĐỦ của tin nhắn sau khi đổi.
   */
  async addReaction(
    channelId: bigint,
    messageId: bigint,
    userId: bigint,
    input: { unified: string; shortcode?: string }
  ) {
    await this.ensureReactableMessage(channelId, messageId)

    const emoji = await databaseServices.prisma.emoji.upsert({
      where: { unicode: input.unified },
      create: {
        unicode: input.unified,
        shortcode: input.shortcode ?? input.unified
      },
      update: {}
    })

    await databaseServices.prisma.messageReaction.upsert({
      where: {
        messageId_userId_emojiId: {
          messageId,
          userId,
          emojiId: emoji.id
        }
      },
      create: {
        messageId,
        userId,
        emojiId: emoji.id
      },
      update: {}
    })

    return this.getAggregatedReactions(messageId, userId)
  }

  /**
   * Gỡ cảm xúc khỏi 1 tin nhắn.
   *
   * - Luôn lọc theo `userId` của người gọi → KHÔNG bao giờ xoá cảm xúc của người khác.
   * - Idempotent: emoji chưa tồn tại hoặc mình chưa thả → `deleteMany` trả 0,
   *   vẫn trả danh sách hiện tại thay vì throw (client bấm 2 lần không lỗi).
   *
   * Trả về danh sách cảm xúc ĐẦY ĐỦ của tin nhắn sau khi đổi.
   */
  async removeReaction(channelId: bigint, messageId: bigint, userId: bigint, unified: string) {
    await this.ensureReactableMessage(channelId, messageId)

    const emoji = await databaseServices.prisma.emoji.findUnique({
      where: { unicode: unified },
      select: { id: true }
    })

    // Emoji chưa từng được thả ở hệ thống → không có gì để xoá.
    if (emoji) {
      await databaseServices.prisma.messageReaction.deleteMany({
        where: {
          messageId,
          userId,
          emojiId: emoji.id
        }
      })
    }

    return this.getAggregatedReactions(messageId, userId)
  }

  /**
   * Thu hồi tin nhắn của CHÍNH mình (soft delete).
   *
   * Quy tắc:
   * - Chỉ người gửi mới thu hồi được tin của mình → 403 nếu khác sender.
   * - Không thu hồi tin hệ thống (CONFIG) → 400.
   * - Đã thu hồi trước đó → idempotent, trả lại trạng thái hiện tại (không throw).
   *
   * Vì sao soft delete (`deletedAt`) thay vì xoá row:
   * - Giữ `replyTo` của tin khác không bị SetNull → câu trả lời không mất ngữ cảnh.
   * - Giữ id để unread counter (`id > lastReadMessageId`) và phân trang không lệch.
   * - `content` bị set null để nội dung gốc thật sự không còn trong DB.
   */
  async recallMessage(channelId: bigint, messageId: bigint, userId: bigint) {
    const message = await databaseServices.prisma.message.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        channelId: true,
        senderId: true,
        messageType: true,
        deletedAt: true
      }
    })

    if (!message || message.channelId !== channelId) {
      throw new ErrorWithStatus({
        message: 'Tin nhắn không tồn tại trong channel này',
        status: httpStatus.NOTFOUND
      })
    }

    if (message.senderId !== userId) {
      throw new ErrorWithStatus({
        message: 'Bạn chỉ có thể thu hồi tin nhắn của chính mình',
        status: httpStatus.FORBIDDEN
      })
    }

    if (message.messageType === MessageType.CONFIG) {
      throw new ErrorWithStatus({
        message: 'Không thể thu hồi tin nhắn hệ thống',
        status: httpStatus.BAD_REQUESTED
      })
    }

    // Idempotent: đã thu hồi rồi thì không ghi đè mốc thời gian cũ.
    if (message.deletedAt === null) {
      await databaseServices.prisma.message.update({
        where: { id: messageId },
        data: {
          deletedAt: new Date(),
          content: null
        }
      })

      // Tin mới nhất của channel có thể chính là tin vừa thu hồi → cache cũ.
      await invalidateChannelLatestMessage(channelId.toString())
    }

    return {
      messageId: messageId.toString(),
      channelId: channelId.toString()
    }
  }

  /**
   * Chỉnh sửa nội dung tin nhắn của CHÍNH mình.
   *
   * Quy tắc:
   * - Chỉ người gửi mới sửa được tin của mình → 403 nếu khác sender.
   * - Không sửa tin đã thu hồi (deletedAt) → 400.
   * - Không sửa tin hệ thống (CONFIG) → 400.
   *
   * `updatedAt` tự cập nhật nhờ `@updatedAt` trong Prisma schema → client
   * có thể dựa vào đó để hiển thị "(đã chỉnh sửa)".
   */
  async editMessage(channelId: bigint, messageId: bigint, userId: bigint, content: string) {
    const message = await databaseServices.prisma.message.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        channelId: true,
        senderId: true,
        messageType: true,
        deletedAt: true
      }
    })

    if (!message || message.channelId !== channelId) {
      throw new ErrorWithStatus({
        message: 'Tin nhắn không tồn tại trong channel này',
        status: httpStatus.NOTFOUND
      })
    }

    if (message.deletedAt !== null) {
      throw new ErrorWithStatus({
        message: 'Không thể chỉnh sửa tin nhắn đã thu hồi',
        status: httpStatus.BAD_REQUESTED
      })
    }

    if (message.messageType === MessageType.CONFIG) {
      throw new ErrorWithStatus({
        message: 'Không thể chỉnh sửa tin nhắn hệ thống',
        status: httpStatus.BAD_REQUESTED
      })
    }

    if (message.senderId !== userId) {
      throw new ErrorWithStatus({
        message: 'Bạn chỉ có thể chỉnh sửa tin nhắn của chính mình',
        status: httpStatus.FORBIDDEN
      })
    }

    const updated = await databaseServices.prisma.message.update({
      where: { id: messageId },
      data: { content },
      select: { id: true, content: true, updatedAt: true }
    })

    // Preview / unread có thể dựa vào content của tin mới nhất → cache cũ.
    await invalidateChannelLatestMessage(channelId.toString())

    return {
      messageId: updated.id.toString(),
      channelId: channelId.toString(),
      content: updated.content ?? content,
      updatedAt: updated.updatedAt.toISOString()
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
        channel: { workspaceId, deletedAt: null }
      }
    }),
    tx.channelMember.count({
      where: {
        userId,
        status: { in: [MemberStatus.PENDING_REQUEST, MemberStatus.PENDING_INVITE] },
        channel: { workspaceId, deletedAt: null }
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

export interface ForwardTargetFriend {
  userId: string
  username: string | null
  displayName: string | null
  fullName: string | null
  avatar: string | null
  channelId: string | null
}

export interface ForwardTargetChannel {
  channelId: string
  name: string | null
  isPrivate: boolean
  /** Giá trị enum ChannelMemberRole ("OWNER" | "ADMIN" | "MEMBER"). */
  role: string
  workspaceId: string
  workspaceName: string | null
  workspaceAvatar: string | null
  /** Giá trị enum WorkspaceMemberRole ("OWNER" | "MEMBER"). */
  workspaceRole: string
}

export interface ForwardTargetsResponse {
  friends: ForwardTargetFriend[]
  channels: ForwardTargetChannel[]
}

/**
 * Lấy hoặc tạo DM channel giữa 2 user (idempotent).
 * Dùng chung cho acceptFriend, chuyển tiếp tin nhắn và (sau này) tin nhắn chờ.
 * Kiểm tra block 2 chiều trước khi tạo, không tạo trùng trong race nhờ
 * kiểm tra lại sau khi Prisma báo unique constraint (P2002).
 */
/**
 * Tìm DM đã có ít nhất 1 tin nhắn thực giữa 2 user.
 * Dùng cho nút "Nhắn tin": nếu chưa có tin → chưa tạo channel, trả null
 * (channel chỉ được tạo khi tin đầu tiên được gửi).
 */
export const findExistingDMWithMessage = async (userA: bigint, userB: bigint) => {
  const channel = await databaseServices.prisma.channel.findFirst({
    where: {
      type: ChannelType.DM,
      deletedAt: null,
      AND: [
        { members: { some: { userId: userA, status: MemberStatus.ACTIVE } } },
        { members: { some: { userId: userB, status: MemberStatus.ACTIVE } } }
      ],
      messages: { some: { deletedAt: null, messageType: { not: 'CONFIG' } } }
    },
    select: { id: true }
  })
  return channel?.id ?? null
}

export const getOrCreateDM = async (userA: bigint, userB: bigint) => {
  if (userA === userB) {
    throw new ErrorWithStatus({
      message: 'Không thể tạo cuộc trò chuyện với chính mình',
      status: httpStatus.BAD_REQUESTED
    })
  }
  await assertNotBlocked(userA, userB)

  const existing = await databaseServices.prisma.channel.findFirst({
    where: {
      type: ChannelType.DM,
      deletedAt: null,
      AND: [
        { members: { some: { userId: userA, status: MemberStatus.ACTIVE } } },
        { members: { some: { userId: userB, status: MemberStatus.ACTIVE } } }
      ]
    },
    select: { id: true }
  })
  if (existing) return existing.id

  try {
    const created = await databaseServices.prisma.channel.create({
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
        },
        nicknames: {
          create: [
            { userId: userA, nickname: '' },
            { userId: userB, nickname: '' }
          ]
        },
        members: {
          create: [
            { userId: userA, joinedAt: new Date() },
            { userId: userB, joinedAt: new Date() }
          ]
        }
      },
      select: { id: true }
    })
    return created.id
  } catch (error: any) {
    // Race: 2 request cùng tạo DM → đọc lại channel vừa được tạo.
    if (error?.code === 'P2002') {
      const raced = await databaseServices.prisma.channel.findFirst({
        where: {
          type: ChannelType.DM,
          deletedAt: null,
          AND: [{ members: { some: { userId: userA } } }, { members: { some: { userId: userB } } }]
        },
        select: { id: true }
      })
      if (raced) return raced.id
    }
    throw error
  }
}

/**
 * Danh sách đích chuyển tiếp tin nhắn (1 lần gọi):
 * - Bạn bè: khớp đúng danh sách "Tin nhắn trực tiếp" (/friends/channels) —
 *   chỉ các user có DM channel ACTIVE với mình, đã lọc block 2 chiều (mỗi người 1 dòng).
 * - Channel thuộc mọi workspace user là member ACTIVE, kèm tên workspace để hiển thị kế bên.
 */
export const getForwardTargets = async (userId: bigint): Promise<ForwardTargetsResponse> => {
  const [dmMemberships, channelMemberships] = await Promise.all([
    databaseServices.prisma.channelMember.findMany({
      where: {
        userId,
        status: MemberStatus.ACTIVE,
        // Chỉ forward tới DM bình thường / đã chấp nhận có tin, không forward vào request đang chờ/từ chối
        dmRequestStatus: { in: [DMRequestStatus.NONE, DMRequestStatus.ACCEPTED] },
        channel: {
          workspace: null,
          type: ChannelType.DM,
          deletedAt: null,
          messages: {
            some: {
              deletedAt: null,
              messageType: { not: 'CONFIG' }
            }
          },
          members: {
            some: { userId: { not: userId }, status: MemberStatus.ACTIVE }
          },
          // Chặn 2 chiều: ẩn DM nếu một trong hai bên chặn bên kia.
          OR: [
            { createdBy: null },
            {
              createdBy: {
                blocksSent: { none: { blockedId: userId } },
                blocksReceived: { none: { blockerId: userId } }
              }
            }
          ],
          AND: [
            {
              members: {
                every: {
                  user: {
                    blocksSent: { none: { blockedId: userId } },
                    blocksReceived: { none: { blockerId: userId } }
                  }
                }
              }
            }
          ]
        }
      },
      select: {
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
            }
          }
        }
      }
    }),
    databaseServices.prisma.channelMember.findMany({
      where: {
        userId,
        status: MemberStatus.ACTIVE,
        channel: {
          deletedAt: null,
          type: { in: [ChannelType.TEXT, ChannelType.VOICE] },
          workspace: { deletedAt: null, members: { some: { userId, status: MemberStatus.ACTIVE } } }
        }
      },
      select: {
        role: true,
        channel: {
          select: {
            id: true,
            name: true,
            isPrivate: true,
            workspaceId: true,
            workspace: {
              select: {
                id: true,
                name: true,
                avatar: true,
                members: { where: { userId, status: MemberStatus.ACTIVE }, select: { role: true } }
              }
            }
          }
        }
      },
      orderBy: { joinedAt: 'asc' }
    })
  ])

  const friends: ForwardTargetFriend[] = dmMemberships
    .flatMap((m): ForwardTargetFriend[] => {
      const user = m.channel.members.find((member) => member.user)?.user
      if (!user) return []
      return [
        {
          userId: user.id.toString(),
          username: user.username,
          displayName: user.displayName,
          fullName: user.fullName,
          avatar: user.avatar,
          channelId: m.channel.id.toString()
        }
      ]
    })
    .sort((a, b) =>
      (a.displayName || a.fullName || a.username || '').localeCompare(b.displayName || b.fullName || b.username || '')
    )

  const channels: ForwardTargetChannel[] = channelMemberships
    .filter((m) => m.channel.workspace)
    .map((m) => ({
      channelId: m.channel.id.toString(),
      name: m.channel.name,
      isPrivate: m.channel.isPrivate,
      role: m.role,
      workspaceId: m.channel.workspace!.id.toString(),
      workspaceName: m.channel.workspace!.name,
      workspaceAvatar: m.channel.workspace!.avatar,
      workspaceRole: m.channel.workspace!.members[0]?.role ?? WorkspaceMemberRole.MEMBER
    }))

  return { friends, channels }
}

export default new ChannelService()

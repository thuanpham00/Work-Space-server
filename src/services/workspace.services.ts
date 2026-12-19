/* eslint-disable @typescript-eslint/no-explicit-any */
import { configChannel } from '~/constants/channel'
import { ChannelMemberRole, ChannelType, MemberStatus, WorkspaceMemberRole } from '~/constants/enum'
import { ChannelCreationPolicy } from '~/generated/prisma/enums'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import { Channel, ChannelInviteStatus } from '~/models/responses/channel.response'
import {
  type Workspace as WorkspaceResponse,
  type WorkspaceCategory,
  type WorkspaceMembersTree,
  type WorkspaceMembersTreeCategory
} from '~/models/responses/workspace.response'
import databaseServices from '~/services/database.services'
import { invalidateChannelMembers, invalidateChannelPermissionContext } from '~/services/redis.services'
import { invalidateUnread, removeActiveChannel } from '~/services/unread.services'
import { generateUniqueInviteCode } from '~/utils/utils'
import type { CreateWorkspaceBody, UpdateWorkspaceBody } from '~/models/schemas/workspace.schema'
import type { Prisma } from '~/generated/prisma/client'

/** Thông tin tối thiểu để dựng 1 channel "đủ" (member owner, config, nickname, invite). */
type ChannelScaffoldInput = {
  workspaceId: bigint
  categoryId: bigint
  ownerId: bigint
  name: string
  description?: string | null
  type: string
  isPrivate?: boolean
}

class Workspace {
  /**
   * Dựng 1 channel mới ở mức tối thiểu để dùng được ngay:
   * - ChannelMember OWNER cho `ownerId`
   * - ChannelConfig (accent mặc định, nền rỗng)
   * - ChannelMemberNickname rỗng
   * - ChannelInvite ACTIVE (không hết hạn) để có link mời sẵn
   *
   * Dùng chung cho `createWorkspaceForUser` (workspace mặc định khi đăng ký)
   * và `createWorkspace` (user tự tạo workspace).
   */
  private async createChannelScaffold(tx: Prisma.TransactionClient, input: ChannelScaffoldInput) {
    const channel = await tx.channel.create({
      data: {
        workspaceId: input.workspaceId,
        categoryId: input.categoryId,
        name: input.name,
        description: input.description ?? null,
        type: input.type.toUpperCase() as ChannelType,
        isPrivate: input.isPrivate ?? false,
        createdById: input.ownerId,
        config: {
          create: {
            accent: configChannel.defaultAccent,
            backgroundUrl: ''
          }
        },
        nicknames: {
          create: [{ userId: input.ownerId, nickname: '' }]
        },
        members: {
          create: {
            userId: input.ownerId,
            role: ChannelMemberRole.OWNER,
            joinedAt: new Date()
          }
        }
      }
    })

    const code = await generateUniqueInviteCode(tx as any)
    await tx.channelInvite.create({
      data: {
        code,
        channelId: channel.id,
        status: ChannelInviteStatus.ACTIVE,
        expiresAt: null,
        createdById: input.ownerId
      }
    })

    return channel
  }

  async createWorkspaceForUser(
    userId: bigint,
    workspaceName: string = 'Workspace mặc định',
    description: string = 'Workspace mặc định được tạo khi đăng ký tài khoản'
  ) {
    await databaseServices.prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.create({
        data: {
          name: workspaceName,
          description,
          ownerId: userId,
          members: {
            create: [
              {
                userId: userId,
                role: WorkspaceMemberRole.OWNER,
                joinedAt: new Date()
              }
            ]
          }
        }
      })

      const category = await tx.categoryChannel.create({
        data: {
          name: 'Chung',
          position: 0,
          workspaceId: workspace.id
        }
      })

      const defaultChannelSpecs = [
        { name: 'general', description: 'Kênh chung' },
        { name: 'announcements', description: 'Kênh thông báo' },
        { name: 'random', description: 'Kênh tán gẫu' }
      ]

      const createdChannels = []
      for (const spec of defaultChannelSpecs) {
        const channel = await this.createChannelScaffold(tx, {
          workspaceId: workspace.id,
          categoryId: category.id,
          ownerId: userId,
          name: spec.name,
          description: spec.description,
          type: ChannelType.TEXT,
          isPrivate: false
        })

        createdChannels.push(channel)
      }

      // Invalidate cache phân quyền cho các channel vừa tạo (channel mới chưa có cache,
      // nhưng owner có thể đã có cache cũ từ lần gọi trước → xoá cho chắc).
      await Promise.all(createdChannels.map((c) => invalidateChannelPermissionContext(c.id)))
    })
  }

  /**
   * Tạo workspace do user tự khởi tạo (owner = user đang đăng nhập).
   *
   * Toàn bộ dữ liệu khởi tạo nằm trong 1 transaction:
   * - Workspace + WorkspaceMember OWNER
   * - CategoryChannel đầu tiên (`categoryName`, mặc định "Chung", position 0)
   * - Channel mẫu (tuỳ chọn) trong category đó + scaffold đầy đủ
   *
   * Trả về workspace dạng response (đã stringify id, kèm categories) để client
   * dùng ngay, không phải gọi thêm `GET /workspaces/:id`.
   */
  async createWorkspace(userId: bigint, payload: CreateWorkspaceBody): Promise<WorkspaceResponse> {
    const createdChannelIds: bigint[] = []

    const workspace = await databaseServices.prisma.$transaction(async (tx) => {
      const createdWorkspace = await tx.workspace.create({
        data: {
          name: payload.name,
          description: payload.description ?? null,
          avatar: payload.avatar ?? null,
          ownerId: userId,
          channelCreationPolicy: (payload.policy ?? ChannelCreationPolicy.OWNER_ONLY) as ChannelCreationPolicy,
          members: {
            create: [
              {
                userId,
                role: WorkspaceMemberRole.OWNER,
                joinedAt: new Date()
              }
            ]
          }
        }
      })

      const category = await tx.categoryChannel.create({
        data: {
          name: payload.categoryName?.trim() || 'Chung',
          position: 0,
          workspaceId: createdWorkspace.id
        }
      })

      if (payload.channel) {
        const channel = await this.createChannelScaffold(tx, {
          workspaceId: createdWorkspace.id,
          categoryId: category.id,
          ownerId: userId,
          name: payload.channel.name,
          description: payload.channel.description,
          type: payload.channel.type,
          isPrivate: payload.channel.isPrivate
        })

        createdChannelIds.push(channel.id)
      }

      return createdWorkspace
    })

    // Cache phân quyền / danh sách member của channel mới (phòng trường hợp id trùng cache cũ).
    await Promise.all(
      createdChannelIds.map(async (channelId) => {
        await invalidateChannelPermissionContext(channelId)
        await invalidateChannelMembers(channelId)
      })
    )

    const detail = await this.getWorkSpaceDetail(workspace.id, userId)

    if (!detail) {
      throw new ErrorWithStatus({
        message: 'Workspace không tồn tại',
        status: httpStatus.NOTFOUND
      })
    }

    return detail
  }

  private getDataCategory(categoryData: any[]): WorkspaceCategory[] {
    return [...categoryData]
      .sort((a, b) => a.position - b.position)
      .map((category) => ({
        ...category,
        id: category.id.toString(),
        workspaceId: category.workspaceId.toString(),
        name: category.name ? category.name : null,
        position: category.position,
        createdAt: category.createdAt,
        updatedAt: category.updatedAt,
        channels: category.channels
          ? [...category.channels]
              .filter((channel: Channel & { members?: unknown[] }) => (channel.members?.length ?? 0) > 0)
              .sort((a: Channel, b: Channel) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
              .map((channel: Channel) => {
                const { members } = channel
                const role = (members?.[0]?.role ?? ChannelMemberRole.MEMBER) as ChannelMemberRole
                return {
                  id: channel.id.toString(),
                  workspaceId: channel.workspaceId ? channel.workspaceId.toString() : null,
                  categoryId: channel.categoryId ? channel.categoryId.toString() : null,
                  name: channel.name ? channel.name : null,
                  description: channel.description ? channel.description : null,
                  type: channel.type ? channel.type : null,
                  isPrivate: channel.isPrivate,
                  createdAt: channel.createdAt,
                  updatedAt: channel.updatedAt,
                  role: role
                }
              })
          : []
      }))
  }

  // có
  async getWorkspacesOfUser(userId: bigint): Promise<WorkspaceResponse[]> {
    const workspaces = await databaseServices.prisma.workspace.findMany({
      where: {
        deletedAt: null,
        OR: [{ ownerId: userId }, { members: { some: { userId, status: MemberStatus.ACTIVE } } }]
      },
      include: {
        members: {
          where: {
            userId: userId,
            status: MemberStatus.ACTIVE
          },
          select: {
            role: true
          }
        },
        categories: {
          include: {
            channels: {
              where: { deletedAt: null },
              include: {
                members: {
                  where: {
                    userId: userId,
                    status: MemberStatus.ACTIVE
                  },
                  select: {
                    role: true
                  }
                }
              }
            }
          }
        }
      }
    })

    return workspaces.map((workspace) => {
      const categories = this.getDataCategory(workspace.categories)
      const { members: workspaceMembers, ...restWorkspace } = workspace

      const role = (workspaceMembers?.[0]?.role ??
        (workspace.ownerId === userId ? WorkspaceMemberRole.OWNER : WorkspaceMemberRole.MEMBER)) as WorkspaceMemberRole

      return {
        ...restWorkspace,
        id: workspace.id.toString(),
        ownerId: workspace.ownerId ? workspace.ownerId.toString() : null,
        name: workspace.name ? workspace.name : null,
        description: workspace.description ? workspace.description : null,
        avatar: workspace.avatar ? workspace.avatar : null,
        createdAt: workspace.createdAt.toISOString(),
        updatedAt: workspace.updatedAt.toISOString(),
        deletedAt: workspace.deletedAt?.toISOString() ?? null,
        role: role,
        categories
      }
    })
  }

  // có
  async getWorkSpaceDetail(workspaceId: bigint, userId: bigint): Promise<WorkspaceResponse | null> {
    const workspace = await databaseServices.prisma.workspace.findFirst({
      where: {
        id: workspaceId,
        deletedAt: null
      },
      include: {
        categories: {
          include: {
            channels: {
              where: { deletedAt: null },
              include: {
                members: {
                  where: {
                    userId: userId,
                    status: MemberStatus.ACTIVE
                  },
                  select: {
                    role: true
                  }
                }
              }
            }
          }
        }
      }
    })

    if (!workspace) {
      throw new ErrorWithStatus({
        message: 'Workspace không tồn tại',
        status: httpStatus.NOTFOUND
      })
    }

    // Chỉ workspace member ACTIVE mới được xem workspace.
    // Row tồn tại nhưng status = LEFT/CANCELED/PENDING_* => không có quyền truy cập.
    const findMember = await databaseServices.prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId, userId },
        status: MemberStatus.ACTIVE
      },
      select: {
        role: true
      }
    })

    if (!findMember) {
      throw new ErrorWithStatus({
        message: 'Bạn không thuộc workspace này',
        status: httpStatus.FORBIDDEN
      })
    }

    const categories = this.getDataCategory(workspace.categories)

    return {
      ...workspace,
      id: workspace.id.toString(),
      ownerId: workspace.ownerId ? workspace.ownerId.toString() : null,
      name: workspace.name ? workspace.name : null,
      description: workspace.description ? workspace.description : null,
      avatar: workspace.avatar ? workspace.avatar : null,
      createdAt: workspace.createdAt.toISOString(),
      updatedAt: workspace.updatedAt.toISOString(),
      deletedAt: workspace.deletedAt?.toISOString() ?? null,
      role: findMember.role as WorkspaceMemberRole,
      categories
    }
  }

  /**
   * Cây thành viên theo kênh của workspace.
   *
   * CHỈ OWNER WORKSPACE được xem.
   * - Owner xem được TẤT CẢ channel (kể cả private) và toàn bộ member.
   * - Member thường bị từ chối (403) — UI cũng chỉ hiển thị mục này cho owner.
   *
   * Chỉ lấy member ACTIVE của từng channel (không tính PENDING, LEFT hay BANNED).
   */
  async getWorkspaceMembersTree(workspaceId: bigint, userId: bigint): Promise<WorkspaceMembersTree> {
    const workspace = await databaseServices.prisma.workspace.findFirst({
      where: { id: workspaceId, deletedAt: null },
      select: {
        id: true,
        name: true,
        ownerId: true,
        members: {
          where: { userId, status: MemberStatus.ACTIVE },
          select: { role: true }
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
    const isOwner = workspace.ownerId === userId || (member?.role as WorkspaceMemberRole) === WorkspaceMemberRole.OWNER

    if (!isOwner) {
      throw new ErrorWithStatus({
        message: 'Chỉ owner workspace được xem danh sách thành viên',
        status: httpStatus.FORBIDDEN
      })
    }

    const categories = await databaseServices.prisma.categoryChannel.findMany({
      where: { workspaceId },
      orderBy: { position: 'asc' },
      select: {
        id: true,
        name: true,
        position: true,
        channels: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            name: true,
            type: true,
            isPrivate: true,
            categoryId: true,
            members: {
              where: { status: MemberStatus.ACTIVE },
              orderBy: { joinedAt: 'asc' },
              select: {
                role: true,
                joinedAt: true,
                user: {
                  select: {
                    id: true,
                    username: true,
                    displayName: true,
                    fullName: true,
                    avatar: true
                  }
                }
              }
            }
          }
        }
      }
    })

    let totalChannels = 0

    const mappedCategories: WorkspaceMembersTreeCategory[] = categories.map((category) => {
      // Owner xem được tất cả channel (kể cả private) → không filter.
      const visibleChannels = category.channels

      totalChannels += visibleChannels.length

      const mappedChannels = visibleChannels.map((channel) => {
        const members = channel.members.map((m) => {
          const member = {
            userId: m.user.id.toString(),
            username: m.user.username,
            displayName: m.user.displayName,
            fullName: m.user.fullName,
            avatar: m.user.avatar,
            role: m.role as ChannelMemberRole
          }

          return member
        })

        return {
          id: channel.id.toString(),
          name: channel.name,
          type: channel.type,
          isPrivate: channel.isPrivate,
          categoryId: channel.categoryId ? channel.categoryId.toString() : null,
          memberCount: members.length,
          members
        }
      })

      return {
        id: category.id.toString(),
        name: category.name,
        position: category.position,
        channels: mappedChannels
      }
    })

    return {
      workspaceId: workspace.id.toString(),
      workspaceName: workspace.name,
      totalChannels,
      categories: mappedCategories
    }
  }

  async updateWorkspace(
    workspaceId: bigint,
    payload: UpdateWorkspaceBody
  ): Promise<(WorkspaceResponse & { previousPolicy: ChannelCreationPolicy | null }) | null> {
    const existingWorkspace = await databaseServices.prisma.workspace.findFirst({
      where: { id: workspaceId, deletedAt: null },
      select: { channelCreationPolicy: true }
    })

    if (!existingWorkspace) {
      throw new ErrorWithStatus({
        message: 'Workspace không tồn tại',
        status: httpStatus.NOTFOUND
      })
    }

    // Chỉ set field có mặt trong payload → không ghi đè field user không gửi.
    const data: any = {}
    if (payload.name !== undefined) data.name = payload.name
    if (payload.description !== undefined) data.description = payload.description
    // `avatar: ""` → set null (xoá ảnh đại diện)
    if (payload.avatar !== undefined) data.avatar = payload.avatar === '' ? null : payload.avatar
    if (payload.policy !== undefined) data.channelCreationPolicy = payload.policy

    const workspace = await databaseServices.prisma.workspace.update({
      where: { id: workspaceId },
      data,
      select: {
        id: true,
        name: true,
        description: true,
        avatar: true,
        ownerId: true,
        channelCreationPolicy: true,
        createdAt: true,
        updatedAt: true
      }
    })

    return {
      ...workspace,
      id: workspace.id.toString(),
      ownerId: workspace.ownerId ? workspace.ownerId.toString() : null,
      name: workspace.name ? workspace.name : null,
      description: workspace.description ? workspace.description : null,
      avatar: workspace.avatar ? workspace.avatar : null,
      createdAt: workspace.createdAt.toISOString(),
      updatedAt: workspace.updatedAt.toISOString(),
      role: WorkspaceMemberRole.OWNER,
      previousPolicy: existingWorkspace.channelCreationPolicy as ChannelCreationPolicy
    }
  }

  /**
   * Đóng workspace (soft delete) - chỉ workspace OWNER.
   *
   * - Đánh cờ `deletedAt`/`deletedById` cho workspace, KHÔNG xóa data.
   * - Đóng luôn toàn bộ channel active của workspace: mọi query channel chỉ lọc
   *   `channel.deletedAt` nên nếu bỏ bước này user vẫn dùng được API channel.
   * - Dọn Redis cho từng channel (unread, active channel, member cache, permission context).
   * - Không chạy `syncWorkspaceMember`: quyền truy cập đã bị chặn bởi `workspace.deletedAt`,
   *   đổi member sang LEFT sẽ sai nghĩa.
   */
  async closeWorkspace(workspaceId: bigint, actorId: bigint) {
    const workspace = await databaseServices.prisma.workspace.findFirst({
      where: { id: workspaceId, deletedAt: null },
      select: {
        id: true,
        name: true,
        ownerId: true,
        members: {
          where: { userId: actorId },
          select: { role: true, status: true }
        },
        channels: {
          where: { deletedAt: null },
          select: { id: true }
        }
      }
    })

    if (!workspace) {
      throw new ErrorWithStatus({
        message: 'Workspace không tồn tại',
        status: httpStatus.NOTFOUND
      })
    }

    const actor = workspace.members[0]
    const isOwner =
      workspace.ownerId === actorId ||
      (actor?.status === MemberStatus.ACTIVE && actor?.role === WorkspaceMemberRole.OWNER)

    if (!isOwner) {
      throw new ErrorWithStatus({
        message: 'Chỉ owner workspace được đóng workspace',
        status: httpStatus.FORBIDDEN
      })
    }

    const now = new Date()

    await databaseServices.prisma.$transaction(async (tx) => {
      await tx.workspace.update({
        where: { id: workspaceId },
        data: { deletedAt: now, deletedById: actorId }
      })

      // Đóng toàn bộ channel active trong cùng transaction.
      await tx.channel.updateMany({
        where: { workspaceId, deletedAt: null },
        data: { deletedAt: now, deletedById: actorId }
      })
    })

    // Dọn cache sau commit (lỗi cache không được làm fail request đã đóng xong).
    for (const channel of workspace.channels) {
      const channelIdStr = channel.id.toString()
      await invalidateUnread(channelIdStr)
      await removeActiveChannel(channelIdStr)
      await invalidateChannelMembers(channel.id)
      await invalidateChannelPermissionContext(channel.id)
    }

    return {
      workspaceId: workspaceId.toString(),
      workspaceName: workspace.name,
      deletedById: actorId.toString(),
      closedChannelIds: workspace.channels.map((c) => c.id.toString())
    }
  }
}

export default new Workspace()

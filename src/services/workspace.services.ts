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
import { invalidateChannelPermissionContext } from '~/services/redis.services'
import { generateUniqueInviteCode } from '~/utils/utils'
import type { UpdateWorkspaceBody } from '~/models/schemas/workspace.schema'

class Workspace {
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
        const channel = await tx.channel.create({
          data: {
            workspaceId: workspace.id,
            categoryId: category.id,
            name: spec.name,
            description: spec.description,
            type: ChannelType.TEXT,
            isPrivate: false,
            createdById: userId
          }
        })

        await tx.channelMember.create({
          data: {
            userId: userId,
            channelId: channel.id,
            role: ChannelMemberRole.OWNER,
            joinedAt: new Date()
          }
        })

        await tx.channelConfig.create({
          data: {
            accent: configChannel.defaultAccent,
            backgroundUrl: '',
            channelId: channel.id
          }
        })

        createdChannels.push(channel)
      }

      for (const channel of createdChannels) {
        const code = await generateUniqueInviteCode(tx as any)
        await tx.channelInvite.create({
          data: {
            code,
            channelId: channel.id,
            status: ChannelInviteStatus.ACTIVE,
            expiresAt: null,
            createdById: userId
          }
        })

        await tx.channelMemberNickname.create({
          data: {
            nickname: '',
            userId: userId,
            channelId: channel.id
          }
        })
      }

      // Invalidate cache phân quyền cho các channel vừa tạo (channel mới chưa có cache,
      // nhưng owner có thể đã có cache cũ từ lần gọi trước → xoá cho chắc).
      await Promise.all(createdChannels.map((c) => invalidateChannelPermissionContext(c.id)))
    })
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
        role: role,
        categories
      }
    })
  }

  // có
  async getWorkSpaceDetail(workspaceId: bigint, userId: bigint): Promise<WorkspaceResponse | null> {
    const workspace = await databaseServices.prisma.workspace.findUnique({
      where: {
        id: workspaceId
      },
      include: {
        categories: {
          include: {
            channels: {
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
    const workspace = await databaseServices.prisma.workspace.findUnique({
      where: { id: workspaceId },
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
    const existingWorkspace = await databaseServices.prisma.workspace.findUnique({
      where: { id: workspaceId },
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
}

export default new Workspace()

/* eslint-disable @typescript-eslint/no-explicit-any */
import { configChannel } from '~/constants/channel'
import { ChannelMemberRole, ChannelType, MemberStatus, WorkspaceMemberRole } from '~/constants/enum'
import { ChannelCreationPolicy } from '~/generated/prisma/enums'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import { Channel, ChannelInviteStatus } from '~/models/responses/channel.response'
import { type Workspace as WorkspaceResponse, type WorkspaceCategory } from '~/models/responses/workspace.response'
import databaseServices from '~/services/database.services'
import { invalidateChannelPermissionContext } from '~/services/redis.services'
import { generateUniqueInviteCode } from '~/utils/utils'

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

  async updateChannelCreationPolicy(
    workspaceId: bigint,
    policy: ChannelCreationPolicy
  ): Promise<WorkspaceResponse | null> {
    const workspace = await databaseServices.prisma.workspace.update({
      where: { id: workspaceId },
      data: { channelCreationPolicy: policy },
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
      role: WorkspaceMemberRole.OWNER
    }
  }
}

export default new Workspace()

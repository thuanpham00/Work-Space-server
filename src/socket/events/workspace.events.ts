import { ChannelCreationPolicy, MemberStatus, NotificationType, WorkspaceMemberRole } from '~/constants/enum'
import databaseServices from '~/services/database.services'
import { isUserOnline } from '~/services/presence.services'
import { getUserBrief } from '~/services/redis.services'
import { emitToUser, pushNotification } from '~/socket/events/utils.events'

export const emitWorkspaceMembersUpdated = async (params: {
  workspaceId: bigint
  eventName: string
  /** Field bổ sung gắn vào payload (vd `policy` để client biết chính sách mới) */
  extra?: Record<string, unknown>
}): Promise<number> => {
  const members = await databaseServices.prisma.workspaceMember.findMany({
    where: {
      workspaceId: params.workspaceId,
      status: MemberStatus.ACTIVE
    },
    select: { userId: true }
  })

  if (members.length === 0) return 0

  // Lọc online trước rồi mới emit → không spam socket cho user offline.
  const targets = (
    await Promise.all(
      members.map(async (member) => ((await isUserOnline(Number(member.userId))) ? member.userId : null))
    )
  ).filter((id): id is bigint => id !== null)

  for (const userId of targets) {
    emitToUser(userId, params.eventName, {
      workspaceId: params.workspaceId.toString(),
      ...(params.extra ?? {})
    })
  }

  return targets.length
}

/**
 * Đồng bộ danh sách workspace ở sidebar khi owner vừa tạo workspace mới.
 *
 * Chỉ emit cho chính owner: người khác chưa là member nên chưa thấy workspace,
 * emit cho họ là vô ích. Mục đích là đồng bộ các TAB / THIẾT BỊ khác của owner —
 * tab vừa tạo đã tự navigate nên việc refresh cache là idempotent.
 */
export const emitWorkspaceCreated = (params: { workspaceId: bigint; ownerId: bigint }): void => {
  emitToUser(params.ownerId, 'workspace_created', {
    workspaceId: params.workspaceId.toString()
  })
}

export const emitWorkspaceCategoriesUpdated = async (params: { workspaceId: bigint }): Promise<void> => {
  try {
    // Chỉ OWNER mới quản lý được chủ đề → chỉ owner cần đồng bộ.
    // `workspaceOwnerValidator` coi là owner khi: `workspace.ownerId === userId`
    // HOẶC member có `role = OWNER && status = ACTIVE` → lấy cả 2 nguồn.
    const [workspace, ownerMembers] = await Promise.all([
      databaseServices.prisma.workspace.findUnique({
        where: { id: params.workspaceId, deletedAt: null },
        select: { ownerId: true }
      }),
      databaseServices.prisma.workspaceMember.findMany({
        where: {
          workspaceId: params.workspaceId,
          role: WorkspaceMemberRole.OWNER,
          status: MemberStatus.ACTIVE
        },
        select: { userId: true }
      })
    ])

    const targets = new Set<bigint>(ownerMembers.map((m) => m.userId))
    if (workspace?.ownerId) targets.add(workspace.ownerId)

    // Payload chỉ cần `workspaceId` → client invalidate đúng 3 cache liên quan.
    for (const ownerId of targets) {
      emitToUser(ownerId, 'workspace_categories_updated', {
        workspaceId: params.workspaceId.toString()
      })
    }
  } catch (err) {
    console.error('[workspace.events] emitWorkspaceCategoriesUpdated thất bại:', err)
  }
}

/**
 * Flow: Owner workspace đổi chính sách tạo kênh (OWNER_ONLY ↔ ALL_MEMBERS).
 *
 * → Tất cả member ACTIVE của workspace nhận 1 dòng notification trong chuông.
 *
 * Không toast: đây là thay đổi *gián tiếp* — user không bị chặn quyền ngay lập tức,
 * chỉ ảnh hưởng việc tạo kênh mới. Chuông là đủ.
 *
 * Loại trừ actor: người vừa bấm "Lưu" đã tự thấy → báo lại chỉ gây nhiễu.
 */
export const notifyWorkspacePolicyUpdated = async (params: {
  workspaceId: bigint
  actorId: bigint
  policy: ChannelCreationPolicy
  previousPolicy: ChannelCreationPolicy
}): Promise<void> => {
  try {
    const [workspace, actor] = await Promise.all([
      databaseServices.prisma.workspace.findUnique({
        where: { id: params.workspaceId, deletedAt: null },
        select: { id: true, name: true }
      }),
      getUserBrief(params.actorId)
    ])

    if (!workspace) return

    const memberIds = (
      await databaseServices.prisma.workspaceMember.findMany({
        where: {
          workspaceId: params.workspaceId,
          status: MemberStatus.ACTIVE
        },
        select: { userId: true, role: true }
      })
    ).filter((member) => member.userId !== params.actorId)

    if (memberIds.length === 0) return

    const workspaceLabel = workspace.name ?? 'workspace'
    const policyLabel = params.policy === ChannelCreationPolicy.OWNER_ONLY ? 'chỉ Owner' : 'tất cả thành viên'

    await Promise.all(
      memberIds.map(async (member) => {
        await pushNotification({
          userId: member.userId,
          type: NotificationType.WORKSPACE_POLICY_UPDATED,
          title: `Chính sách tạo kênh của ${workspaceLabel} đã thay đổi`,
          body: `${actor.name} đã đổi chính sách tạo kênh sang ${policyLabel}`,
          actorId: params.actorId,
          workspaceId: params.workspaceId,
          metadata: {
            workspaceName: workspace.name,
            policy: params.policy,
            previousPolicy: params.previousPolicy,
            workspaceRole: member.role as WorkspaceMemberRole,
            actorId: params.actorId.toString(),
            actorName: actor.name
          }
        })
      })
    )
  } catch (err) {
    console.error('[workspace.events] notifyWorkspacePolicyUpdated thất bại:', err)
  }
}

/**
 * Bắn socket `workspace_closed` tới toàn bộ member ACTIVE của workspace vừa đóng.
 *
 * Không dùng room workspace vì user đang ở sidebar / tab khác cũng phải biết.
 * Workspace đã bị đánh cờ `deletedAt` nên context (tên, người đóng) truyền vào
 * từ kết quả `closeWorkspace` thay vì query lại workspace.
 */
export const emitWorkspaceClosed = async (params: {
  workspaceId: bigint
  workspaceName: string | null
  actorId: bigint
}): Promise<void> => {
  try {
    const [actor, members] = await Promise.all([
      getUserBrief(params.actorId),
      databaseServices.prisma.workspaceMember.findMany({
        where: { workspaceId: params.workspaceId, status: MemberStatus.ACTIVE },
        select: { userId: true }
      })
    ])

    const payload = {
      workspaceId: params.workspaceId.toString(),
      workspaceName: params.workspaceName,
      closedById: actor.id,
      closedByName: actor.name
    }

    for (const member of members) {
      // Lọc online trước rồi mới emit → không spam socket cho user offline.
      if (!(await isUserOnline(Number(member.userId)))) continue
      emitToUser(member.userId, 'workspace_closed', payload)
    }
  } catch (err) {
    console.error('[workspace.events] emitWorkspaceClosed thất bại:', err)
  }
}

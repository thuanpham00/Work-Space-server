import { MemberStatus } from '~/constants/enum'
import databaseServices from '~/services/database.services'
import { isUserOnline } from '~/services/presence.services'
import { emitToUser } from '~/socket/events/utils.events'

export const emitWorkspaceMembersUpdated = async (params: {
  workspaceId: bigint
  eventName: string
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
    emitToUser(userId, params.eventName, { workspaceId: params.workspaceId.toString() })
  }

  return targets.length
}

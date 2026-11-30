import { Request } from 'express'
import { ChannelMemberRole, MemberStatus, WorkspaceMemberRole } from '~/constants/enum'
import { TokenPayload } from '~/models/responses/user.responses'

export interface AuthenticatedRequest extends Request {
  user: TokenPayload
  workspaceMember?: { role: WorkspaceMemberRole; status: MemberStatus }
  workspaceId?: string
  channelMember?: { role: ChannelMemberRole; status: MemberStatus }
  channel?: { id: string; workspaceId: string | null; isPrivate: boolean }
}

export interface GetAllUsersQueryParams {
  page?: string
  limit?: string
  search?: string
  type?: 'all' | 'users' | 'workspaces'
}

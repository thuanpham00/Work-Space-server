import { Channel } from '~/models/responses/channel.response'
import { ChannelMemberRole, MemberStatus, WorkspaceMemberRole } from '~/constants/enum'
import { ChannelCreationPolicy } from '~/generated/prisma/enums'

export interface WorkspaceMemberItem {
  id: string
  username: string
  displayName: string
  avatar: string | null
  fullName: string | null
  role: WorkspaceMemberRole
  joinedAt: string | null
}

export interface PaginatedMembers {
  members: WorkspaceMemberItem[]
  total: number
  page: number
  limit: number
  total_page: number
}

export interface WorkspaceRequestItem {
  userId: string
  username: string
  avatar: string | null
  fullName: string | null
  role: WorkspaceMemberRole
  type: 'invite' | 'join'
  invitedById: string | null
  invitedByName: string | null
  requestedById: string | null
  invitedAt: string | null
  joinedAt: string | null
}

export interface WorkspaceRequestsResponse {
  requests: WorkspaceRequestItem[]
  inviteCount: number
  joinCount: number
}

export interface WorkspaceCategory {
  id: string
  workspaceId: string
  name: string | null
  position: number
  createdAt: string
  updatedAt: string
  channels?: Channel[]
}

export interface Workspace {
  id: string
  name: string | null
  description: string | null
  avatar: string | null
  ownerId: string | null
  channelCreationPolicy: ChannelCreationPolicy
  createdAt: string
  updatedAt: string
  deletedAt?: string | null
  role: WorkspaceMemberRole
  categories?: WorkspaceCategory[]
}

export interface WorkspaceMember {
  workspaceId: string
  userId: string
  role: string
  status: MemberStatus
  joinedAt: string | null
  invitedAt: string | null
  acceptedAt: string | null
  rejectedAt: string | null
  invitedById: string | null
  requestedById: string
  approvedById: string | null
  approvedByType: string | null
}

export type InviteDenialReason =
  | 'OK'
  | 'ALREADY_MEMBER'
  | 'ALREADY_PENDING_INVITE'
  | 'ALREADY_PENDING_REQUEST'
  | 'FRIENDS_ONLY_POLICY'
  | 'NO_FRIEND_REQUEST'

export interface InviteSearchUserItem {
  id: string
  username: string | null
  displayName: string | null
  fullName: string | null
  avatar: string | null
  friendStatus: string | null
  workspaceInvitePolicy: 'EVERYONE' | 'FRIENDS_ONLY' | null
  existingWorkspaceStatus: MemberStatus | null
  canInvite: boolean
  reason: InviteDenialReason
}

export interface PaginatedInviteSearch {
  items: InviteSearchUserItem[]
  total: number
  page: number
  limit: number
  totalPages: number
}

export interface InviteLinkData {
  code: string
  url: string
  expiresAt: string | null
  isExpired: boolean
  createdBy: { id: string; fullName: string | null; username: string | null } | null
  createdAt: string
}

export interface RevokeInviteLinkResponse {
  code: string
  status: string
  revokedAt: string | null
}

/**
 * Cây thành viên theo kênh (route GET /workspaces/:workspaceId/members-tree).
 *
 * Cấu trúc: workspace → categories → channels → members.
 * Mỗi member là 1 user duy nhất (1 user có thể nằm ở nhiều channel).
 */
export interface WorkspaceMembersTreeMember {
  userId: string
  username: string | null
  displayName: string | null
  fullName: string | null
  avatar: string | null
  role: ChannelMemberRole
}

export interface WorkspaceMembersTreeChannel {
  id: string
  name: string | null
  type: string | null
  isPrivate: boolean
  categoryId: string | null
  memberCount: number
  members: WorkspaceMembersTreeMember[]
}

export interface WorkspaceMembersTreeCategory {
  id: string
  name: string | null
  position: number
  channels: WorkspaceMembersTreeChannel[]
}

export interface WorkspaceMembersTree {
  workspaceId: string
  workspaceName: string | null
  totalChannels: number
  categories: WorkspaceMembersTreeCategory[]
}

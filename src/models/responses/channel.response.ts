import { ChannelMemberRole, WorkspaceMemberRole } from '~/constants/enum'
import { User } from '~/models/responses/user.responses'

export enum ChannelType {
  TEXT = 'TEXT',
  VOICE = 'VOICE',
  DM = 'DM'
}

export interface Channel {
  id: string
  workspaceId: string | null
  categoryId: string | null
  name: string | null
  description: string | null
  type: string | null
  isPrivate: boolean
  createdAt: string
  updatedAt: string
  members?: ChannelMember[]
  role?: ChannelMemberRole
  previous?: {
    name: string | null
    description: string | null
    categoryId: string | null
    isPrivate: boolean
  }
}

export interface ChannelConfig {
  id: string
  channelId: string
  backgroundUrl: string
  backgroundColor: string
  accent: string
  createdAt: string
  updatedAt: string
}

export interface ChannelMemberNickname {
  id: string
  channelId: string
  userId: string
  user: User
  nickname: string
  updatedAt: string
}

export enum ChannelInviteStatus {
  ACTIVE = 'ACTIVE',
  REVOKED = 'REVOKED'
}

export interface ChannelRequestItem {
  userId: string
  username: string
  avatar: string | null
  fullName: string | null
  role: ChannelMemberRole
  type: 'invite' | 'join'
  invitedById: string | null
  invitedByName: string | null
  requestedById: string | null
  invitedAt: string | null
  joinedAt: string | null
}

export interface ChannelMember {
  userId: string
  username: string
  avatar: string
  fullName: string
  role: ChannelMemberRole
}

/**
 * Trạng thái channel kèm quyền của user hiện tại (route GET /channels/:channelId/status).
 */
export interface ChannelStatus {
  id: string | undefined
  workspaceId: string | null
  workspaceName: string | undefined
  categoryId: string | null
  name: string | null
  description: string | null
  type: string | null
  isPrivate: boolean | undefined
  createdAt: string
  updatedAt: string
  channelStatus: string | null
  channelRole: ChannelMemberRole | null
  workspaceRole: WorkspaceMemberRole | null
  workspaceOwner: {
    id: string
    username: string
    avatar: string | null
    fullName: string | null
  } | null
  quantityMembers: number
}

/**
 * Trạng thái unread của 1 channel (route GET /channels/unread).
 */
export interface UnreadChannelItem {
  workspaceId: string | null
  channelId: string
  type: string | null
  lastMessageId: string | null
  count: number
  unread: boolean
}

/**
 * Tin nhắn đã ghim trong 1 channel (route GET/POST/DELETE /channels/:channelId/pins).
 *
 * Shape của `message` GIỐNG HỆT API messages (`GET /channels/:id/messages`)
 * → client tái dùng được component hiển thị tin nhắn cho danh sách ghim.
 *
 * Bổ sung so với message thường: metadata ghim (`pinnedId`, `pinnedBy`, `pinnedAt`, `pinnedByUser`).
 */
export interface PinnedMessage {
  id: string
  channelId: string
  senderId: string
  content: string | null
  messageType: string
  replyToId: string | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
  isPinned: boolean
  /** Id của record trong bảng pinned_messages */
  pinnedId: string
  /** Người thực hiện ghim */
  pinnedBy: string
  pinnedAt: string
  pinnedByUser: {
    id: string
    username: string | null
    avatar: string | null
    fullName: string | null
  }
  sender: {
    id: string
    username: string | null
    avatar: string | null
    fullName: string | null
    nickname?: string | null
  }
}

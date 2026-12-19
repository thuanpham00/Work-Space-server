import { User } from '~/models/responses/user.responses'

export interface ReactionGroup {
  emoji: string
  unified: string
  shortcode: string
  count: number
  userIds: string[]
  users: {
    id: string
    fullName: string | null
    username: string | null
    avatar: string | null
  }[]
  reactedByMe: boolean
}

export interface ReplyMessagePreview {
  id: string
  senderId: string
  content: string | null
  messageType: string
  deletedAt: string | null
  sender: {
    id: string
    fullName: string | null
    username: string | null
  }
}

export interface Message {
  id: string
  channelId: string
  senderId: string
  content: string
  messageType: string
  replyToId: string | null
  replyTo: ReplyMessagePreview | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
  isPinned: boolean
  sender: User
  reactions: ReactionGroup[]
}

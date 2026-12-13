import { User } from '~/models/responses/user.responses'

export interface ReactionGroup {
  /** Ký tự emoji để render, vd "👍" */
  emoji: string
  /** Canonical key (codepoint hex lowercase), vd "1f44d" */
  unified: string
  /** Shortcode chính, vd "+1" */
  shortcode: string
  /** Số người đã thả emoji này */
  count: number
  /** Danh sách id user đã thả */
  userIds: string[]
  /** Thông tin người đã thả (để tooltip "ai thả cảm xúc này") */
  users: {
    id: string
    fullName: string | null
    username: string | null
    avatar: string | null
  }[]
  /** User đang request đã thả emoji này chưa */
  reactedByMe: boolean
}

export interface Message {
  id: string
  channelId: string
  senderId: string
  content: string
  messageType: string
  replyToId: string
  createdAt: string
  updatedAt: string
  /** ISO timestamp nếu tin đã bị thu hồi, ngược lại null. */
  deletedAt: string | null
  isPinned: boolean
  sender: User
  reactions: ReactionGroup[]
}

import { emitToUser } from '~/socket/events/utils.events'

/**
 * Payload của `friend_blocked` / `friend_unblocked` - CHUẨN HOÁ THEO NGƯỜI NHẬN.
 *
 * - Người bấm chặn/bỏ chặn (actor): nhận `{ partnerId, actor: true, action }` để
 *   UI chuyển nút "Chặn" ↔ "Bỏ chặn".
 * - Người còn lại: nhận `{ action }` tối giản, KHÔNG có id ai chặn ai. Họ chỉ cần
 *   biết "quan hệ vừa đổi" để refetch `relation` / `channelDetail` / `infoUser`.
 *
 * UI vẫn đồng bộ ở cả 2 phía, nhưng phía bị chặn không đọc được ai chặn mình
 * từ payload socket.
 */
export interface FriendBlockPayload {
  /** Đối tác của hành động (chỉ gửi cho actor) */
  partnerId?: string
  /** true nếu người nhận event là người bấm chặn/bỏ chặn */
  actor: boolean
  action: 'blocked' | 'unblocked'
}

const emitBlockChange = (
  event: 'friend_blocked' | 'friend_unblocked',
  blockerId: bigint,
  blockedId: bigint,
  action: FriendBlockPayload['action']
): void => {
  const forActor: FriendBlockPayload = { partnerId: blockedId.toString(), actor: true, action }
  const forPartner: FriendBlockPayload = { actor: false, action }

  emitToUser(blockerId, event, forActor)
  emitToUser(blockedId, event, forPartner)
}

/** A chặn B → đồng bộ UI cho cả A (tab khác) và B (đang mở DM). */
export const emitToBlockFriend = (blockerId: bigint, blockedId: bigint): void => {
  emitBlockChange('friend_blocked', blockerId, blockedId, 'blocked')
}

/** A bỏ chặn B → mở lại composer ở cả 2 phía. */
export const emitToUnblockFriend = (blockerId: bigint, blockedId: bigint): void => {
  emitBlockChange('friend_unblocked', blockerId, blockedId, 'unblocked')
}

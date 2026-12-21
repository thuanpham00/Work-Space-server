import { emitToUser } from '~/socket/events/utils.events'

/**
 * Payload của `friend_blocked` / `friend_unblocked`.
 *
 * Gửi cho CẢ 2 user (room `user:{id}`):
 * - `blockerId`: người bấm chặn / bỏ chặn.
 * - `blockedId`: người còn lại.
 *
 * Client tự suy ra UI (banner, nút Bỏ chặn, disable composer) bằng cách refetch
 * `relation` / `channelDetail` - payload không nói ai chặn ai cho phía bị chặn.
 */
export interface FriendBlockPayload {
  blockerId: string
  blockedId: string
  action: 'blocked' | 'unblocked'
}

/** A chặn B → đồng bộ UI cho cả A (tab khác) và B (đang mở DM). */
export const emitToBlockFriend = (blockerId: bigint, blockedId: bigint): void => {
  const payload: FriendBlockPayload = {
    blockerId: blockerId.toString(),
    blockedId: blockedId.toString(),
    action: 'blocked'
  }
  emitToUser(blockerId, 'friend_blocked', payload)
  emitToUser(blockedId, 'friend_blocked', payload)
}

/** A bỏ chặn B → mở lại composer ở cả 2 phía. */
export const emitToUnblockFriend = (blockerId: bigint, blockedId: bigint): void => {
  const payload: FriendBlockPayload = {
    blockerId: blockerId.toString(),
    blockedId: blockedId.toString(),
    action: 'unblocked'
  }
  emitToUser(blockerId, 'friend_unblocked', payload)
  emitToUser(blockedId, 'friend_unblocked', payload)
}

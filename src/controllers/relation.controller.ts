import { Response } from 'express'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import { AuthenticatedRequest } from '~/models/requests/user.requests'
import { ApiResponse, TokenPayload } from '~/models/responses/user.responses'
import { AddFriendBody } from '~/models/schemas/user.schemas'
import {
  blockUser,
  getBlockedUsers,
  getMutualData,
  getUserRelation,
  unblockUser,
  UserRelation
} from '~/services/relation.services'
import { emitToBlockFriend, emitToUnblockFriend } from '~/socket/events/block.event'

/** POST /friends/block body { friendId } */
export const blockUserController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { friendId } = req.body as AddFriendBody

  await blockUser(BigInt(user_id), BigInt(friendId))
  emitToBlockFriend(BigInt(user_id), BigInt(friendId))

  const response: ApiResponse<null> = {
    message: 'Đã chặn người dùng'
  }

  res.json(response)
}

/** DELETE /friends/block/:userId */
export const unblockUserController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { userId } = req.params as { userId: string }

  if (!userId) {
    throw new ErrorWithStatus({
      message: 'Thiếu thông tin userId',
      status: httpStatus.BAD_REQUESTED
    })
  }

  await unblockUser(BigInt(user_id), BigInt(userId))
  emitToUnblockFriend(BigInt(user_id), BigInt(userId))

  const response: ApiResponse<null> = {
    message: 'Đã bỏ chặn người dùng'
  }

  res.json(response)
}

/** GET /friends/blocked */
export const getBlockedUsersController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload

  const blocks = await getBlockedUsers(BigInt(user_id))

  const blocked = blocks.map((block) => ({
    ...block.blocked,
    id: block.blocked.id.toString(),
    blockedAt: block.createdAt.toISOString()
  }))

  const response: ApiResponse<{ users: typeof blocked; total: number }> = {
    message: 'Lấy danh sách người dùng đã chặn thành công',
    data: {
      users: blocked,
      total: blocked.length
    }
  }

  res.json(response)
}

/** GET /users/:userId/relation */
export const getUserRelationController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { userId } = req.params as { userId: string }

  if (!userId) {
    throw new ErrorWithStatus({
      message: 'Thiếu thông tin userId',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const relation: UserRelation = await getUserRelation(BigInt(user_id), BigInt(userId))

  const response: ApiResponse<{ relation: UserRelation }> = {
    message: 'Lấy quan hệ với người dùng thành công',
    data: { relation }
  }

  res.json(response)
}

/** GET /users/:userId/mutual */
export const getUserMutualController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { userId } = req.params as { userId: string }

  if (!userId || !user_id) {
    throw new ErrorWithStatus({
      message: 'Thiếu thông tin userId',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const viewerId = BigInt(user_id)
  const targetId = BigInt(userId)

  if (viewerId === targetId) {
    throw new ErrorWithStatus({
      message: 'Không thể lấy danh sách chung với chính mình',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const mutual = await getMutualData(viewerId, targetId)

  const response: ApiResponse<typeof mutual> = {
    message: 'Lấy danh sách chung thành công',
    data: mutual
  }

  res.json(response)
}

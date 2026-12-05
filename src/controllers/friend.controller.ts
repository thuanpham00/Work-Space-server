import { Response } from 'express'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import { AuthenticatedRequest } from '~/models/requests/user.requests'
import { FriendDMChannelResponse, FriendResponse, FriendStatusCountResponse } from '~/models/responses/friend.responses'
import { ApiResponse, TokenPayload } from '~/models/responses/user.responses'
import friendServices from '~/services/friend.services'
import { AddFriendBody } from '~/models/schemas/user.schemas'
import { FriendQuery } from '~/models/schemas/friend.schema'
import { QuerySearch } from '~/models/schemas/query.schema'
import {
  emitToAcceptFriend,
  emitToAddFriend,
  emitToCancelFriendRequest,
  emitToRejectFriend
} from '~/socket/events/friend.event'

// lấy ds bạn bè dựa trên trạng thái (chờ xác nhận, đã gửi yêu cầu kb cho user, tất cả) dựa trên token của user hiện tại
export const getAllFriendsController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { status, search } = req.query as FriendQuery

  const friends = await friendServices.getFriendsStatus(BigInt(user_id), status as string, search as string)

  const response: ApiResponse<{ friends: FriendResponse[]; total: number }> = {
    message: 'Lấy danh sách bạn bè thành công',
    data: {
      friends: friends as unknown as FriendResponse[],
      total: friends.length
    }
  }

  res.json(response)
}

export const getAllFriendsChannelsController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { search } = req.query as QuerySearch

  const channels = await friendServices.getAllChannelsFriends(BigInt(user_id), search as string)

  const response: ApiResponse<{ channels: FriendDMChannelResponse[]; total: number }> = {
    message: 'Lấy danh sách channel của bạn bè thành công',
    data: {
      channels: channels as unknown as FriendDMChannelResponse[],
      total: channels.length
    }
  }

  res.json(response)
}

export const getAllFriendsStatusController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload

  const statusCount = await friendServices.countFriendsStatus(BigInt(user_id))

  const response: ApiResponse<FriendStatusCountResponse> = {
    message: 'Lấy số lượng trạng thái bạn bè thành công',
    data: statusCount
  }

  res.json(response)
}

export const addFriendController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { friendId } = req.body as AddFriendBody

  if (user_id === friendId) {
    throw new ErrorWithStatus({
      message: 'Bạn không thể thêm chính mình làm bạn bè',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const isCreated = await friendServices.addFriend(BigInt(user_id), BigInt(friendId))

  if (isCreated) {
    // Gửi mới → B nhận notification + socket, A nhận socket xác nhận.
    await emitToAddFriend(BigInt(user_id), BigInt(friendId))

    const response: ApiResponse<null> = {
      message: 'Yêu cầu kết bạn đã được gửi thành công'
    }

    res.json(response)
    return
  }

  // Đã gửi trước đó → hủy lời mời + xoá notification lời mời ở phía A.
  await emitToCancelFriendRequest(BigInt(user_id), BigInt(friendId))

  const response: ApiResponse<null> = {
    message: 'Đã hủy yêu cầu kết bạn thành công'
  }

  res.json(response)
}

export const acceptFriendController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { friendId } = req.body as AddFriendBody

  if (user_id === friendId) {
    throw new ErrorWithStatus({
      message: 'Bạn không thể đồng ý kết bạn với chính mình',
      status: httpStatus.BAD_REQUESTED
    })
  }

  await friendServices.acceptFriend(BigInt(user_id), BigInt(friendId))

  await emitToAcceptFriend(BigInt(user_id), BigInt(friendId))

  const response: ApiResponse<null> = {
    message: 'Đồng ý kết bạn thành công'
  }

  res.json(response)
}

export const rejectFriendController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { friendId } = req.body as AddFriendBody

  if (user_id === friendId) {
    throw new ErrorWithStatus({
      message: 'Bạn không thể từ chối kết bạn với chính mình',
      status: httpStatus.BAD_REQUESTED
    })
  }

  await friendServices.rejectFriend(BigInt(user_id), BigInt(friendId))

  await emitToRejectFriend(BigInt(user_id), BigInt(friendId))

  const response: ApiResponse<null> = {
    message: 'Từ chối kết bạn thành công'
  }

  res.json(response)
}

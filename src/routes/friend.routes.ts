import { Router } from 'express'
import {
  acceptFriendController,
  addFriendController,
  getAllFriendsChannelsController,
  getAllFriendsController,
  getAllFriendsStatusController,
  rejectFriendController
} from '~/controllers/friend.controller'
import { accessTokenValidator } from '~/middlewares/auth.middlewares'
import { asyncHandler, validate, validateQuery } from '~/middlewares/errorHandler.middlewares'
import { friendSchema } from '~/models/schemas/friend.schema'
import { addFriendSchema } from '~/models/schemas/user.schemas'
import { querySearch } from '~/models/schemas/query.schema'
const router = Router()

// lấy danh sách bạn bè dựa trên trạng thái (pending, accepted, tất cả)
router.get('/', accessTokenValidator, validateQuery(friendSchema), asyncHandler(getAllFriendsController))

// lấy danh sách channel của bạn bè đã accept
router.get('/channels', accessTokenValidator, validateQuery(querySearch), asyncHandler(getAllFriendsChannelsController))

// lấy danh sách trạng thái bạn bè
router.get('/status/count', accessTokenValidator, asyncHandler(getAllFriendsStatusController))

// thêm bạn bè
router.post('/add', accessTokenValidator, validate(addFriendSchema), asyncHandler(addFriendController))

// đồng ý kết bạn
router.post('/accept', accessTokenValidator, validate(addFriendSchema), asyncHandler(acceptFriendController))

// từ chối kết bạn
router.post('/reject', accessTokenValidator, validate(addFriendSchema), asyncHandler(rejectFriendController))

export default router

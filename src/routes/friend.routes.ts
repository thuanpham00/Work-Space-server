import { Router } from 'express'
import {
  acceptFriendController,
  addFriendController,
  getAllFriendsChannelsController,
  getAllFriendsController,
  getAllFriendsStatusController,
  rejectFriendController
} from '~/controllers/friend.controller'
import {
  blockUserController,
  getBlockedUsersController,
  unblockUserController
} from '~/controllers/relation.controller'
import { accessTokenValidator } from '~/middlewares/auth.middlewares'
import { asyncHandler, validate, validateParams, validateQuery } from '~/middlewares/errorHandler.middlewares'
import { friendSchema } from '~/models/schemas/friend.schema'
import { addFriendSchema, userIdParamSchema } from '~/models/schemas/user.schemas'
import { querySearch } from '~/models/schemas/query.schema'
const router = Router()

// lấy danh sách bạn bè dựa trên trạng thái (pending, accepted, tất cả)
router.get('/', accessTokenValidator, validateQuery(friendSchema), asyncHandler(getAllFriendsController))

// lấy danh sách người dùng đã chặn
router.get('/blocked', accessTokenValidator, asyncHandler(getBlockedUsersController))

// lấy danh sách channel của bạn bè đã accept
router.get('/channels', accessTokenValidator, validateQuery(querySearch), asyncHandler(getAllFriendsChannelsController))

// lấy danh sách trạng thái bạn bè
router.get('/status/count', accessTokenValidator, asyncHandler(getAllFriendsStatusController))

// chặn người dùng
router.post('/block', accessTokenValidator, validate(addFriendSchema), asyncHandler(blockUserController))

// bỏ chặn người dùng
router.delete(
  '/block/:userId',
  accessTokenValidator,
  validateParams(userIdParamSchema),
  asyncHandler(unblockUserController)
)

// thêm bạn bè
router.post('/add', accessTokenValidator, validate(addFriendSchema), asyncHandler(addFriendController))

// đồng ý kết bạn
router.post('/accept', accessTokenValidator, validate(addFriendSchema), asyncHandler(acceptFriendController))

// từ chối kết bạn
router.post('/reject', accessTokenValidator, validate(addFriendSchema), asyncHandler(rejectFriendController))

export default router

import { Router } from 'express'
import {
  changePasswordController,
  getMeController,
  getUserSettingsController,
  getUserStatusController,
  loginController,
  logoutController,
  refreshTokenController,
  registerController,
  updateUserSettingsController,
  updateUser,
  uploadImageController
} from '../controllers/user.controller'
import { getUserMutualController, getUserRelationController } from '../controllers/relation.controller'
import { asyncHandler, validate, validateParams } from '../middlewares/errorHandler.middlewares'
import { uploadMiddleware } from '~/middlewares/upload.middlewares'
import {
  updateUserSchema,
  updateUserSettingsSchema,
  registerSchema,
  loginSchema,
  changePasswordSchema,
  userIdParamSchema
} from '../models/schemas/user.schemas'
import { accessTokenValidator, refreshTokenValidator } from '~/middlewares/auth.middlewares'

const router = Router()

// đăng ký
router.post('/register', validate(registerSchema), asyncHandler(registerController))

// đăng nhập
router.post('/login', validate(loginSchema), asyncHandler(loginController))

// đăng xuất
router.post('/logout', accessTokenValidator, refreshTokenValidator, asyncHandler(logoutController))

// làm mới token
router.post('/refresh-token', refreshTokenValidator, asyncHandler(refreshTokenController))

// lấy thông tin user hiện tại
router.get('/me', accessTokenValidator, asyncHandler(getMeController))

// lấy user settings (privacy, work mode, invite policy)
router.get('/settings', accessTokenValidator, asyncHandler(getUserSettingsController))

// lấy thông tin user và trạng thái friend của user đó với user hiện tại
router.get(
  '/:userId/status',
  accessTokenValidator,
  validateParams(userIdParamSchema),
  asyncHandler(getUserStatusController)
)

// lấy quan hệ (friend / blocked / stranger...) giữa user hiện tại và user đó
router.get(
  '/:userId/relation',
  accessTokenValidator,
  validateParams(userIdParamSchema),
  asyncHandler(getUserRelationController)
)

// lấy bạn chung + workspace chung giữa user hiện tại và user đó (1 API cho cả 2 tab)
router.get(
  '/:userId/mutual',
  accessTokenValidator,
  validateParams(userIdParamSchema),
  asyncHandler(getUserMutualController)
)

// cập nhật thông tin user hiện tại
router.patch('/me', accessTokenValidator, validate(updateUserSchema), asyncHandler(updateUser))

// cập nhật user settings (privacy, work mode, invite policy)
router.patch(
  '/settings',
  accessTokenValidator,
  validate(updateUserSettingsSchema),
  asyncHandler(updateUserSettingsController)
)

// thay đổi mật khẩu
router.post(
  '/change-password',
  accessTokenValidator,
  validate(changePasswordSchema),
  asyncHandler(changePasswordController)
)

// upload ảnh
router.post('/upload', accessTokenValidator, uploadMiddleware(), asyncHandler(uploadImageController))

export default router

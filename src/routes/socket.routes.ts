import { Request, Response, Router } from 'express'
import { accessTokenValidator } from '~/middlewares/auth.middlewares'
import { asyncHandler, validate } from '~/middlewares/errorHandler.middlewares'
import databaseServices from '~/services/database.services'
import { refreshTokenBodySchema } from '~/models/schemas/user.schemas'

const router = Router()

router.post(
  '/sync-refresh-token',
  accessTokenValidator,
  validate(refreshTokenBodySchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { refreshToken } = req.body

    res.cookie('refresh_token', refreshToken, {
      httpOnly: true,
      // secure: true,
      sameSite: 'lax',
      maxAge: 100 * 24 * 60 * 60 * 1000, // Đồng bộ thời gian sống cookie (100 ngày)
      path: '/'
    })

    res.json({ message: 'Refresh token synced successfully' })
  })
)

router.post(
  '/sync-remove-refresh-token',
  validate(refreshTokenBodySchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { refreshToken } = req.body

    await databaseServices.prisma.refreshToken.delete({
      where: {
        token: refreshToken
      }
    })

    res.clearCookie('refresh_token', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/'
    })

    res.json({ message: 'Refresh token removed successfully' })
  })
)

export default router

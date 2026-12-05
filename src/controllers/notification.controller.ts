import { Response } from 'express'
import { AuthenticatedRequest } from '~/models/requests/user.requests'
import { ApiResponse, TokenPayload } from '~/models/responses/user.responses'
import type { NotificationListResponse, NotificationResponse } from '~/models/responses/notification.response'
import { emitToUser } from '~/socket/events/utils.events'
import notificationServices from '~/services/notification.services'
import { NotificationIdParam, NotificationQuery } from '~/models/schemas/notification.schema'

export const listNotificationsController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { page, limit } = req.query as NotificationQuery

  const result = await notificationServices.listNotifications({
    userId: BigInt(user_id),
    page: Number(page),
    limit: Number(limit)
  })

  const response: ApiResponse<NotificationListResponse> = {
    message: 'Lấy danh sách thông báo thành công',
    data: result
  }

  res.json(response)
}

export const markNotificationAsReadController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const { id } = req.params as NotificationIdParam

  const notification = await notificationServices.markAsRead(BigInt(id), BigInt(user_id))

  const unreadCount = await notificationServices.countUnread(BigInt(user_id))

  // Đồng bộ tab/thiết bị khác của cùng user
  emitToUser(user_id, 'notification_read', {
    notificationId: notification.id,
    readAt: notification.readAt,
    unreadCount
  })

  const response: ApiResponse<{ notification: NotificationResponse; unreadCount: number }> = {
    message: 'Đánh dấu thông báo đã đọc thành công',
    data: { notification, unreadCount }
  }

  res.json(response)
}

export const markAllNotificationsAsReadController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload

  const updatedCount = await notificationServices.markAllAsRead(BigInt(user_id))

  // Đồng bộ tab/thiết bị khác của cùng user
  emitToUser(user_id, 'notification_read_all', { unreadCount: 0 })

  const response: ApiResponse<{ updatedCount: number; unreadCount: number }> = {
    message: 'Đánh dấu toàn bộ thông báo đã đọc thành công',
    data: { updatedCount, unreadCount: 0 }
  }

  res.json(response)
}

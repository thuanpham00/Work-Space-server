import { z } from 'zod'
import { Gender } from '~/constants/enum'

// Schema cho việc tạo user
export const registerSchema = z.object({
  email: z.string().email('Email không hợp lệ'),
  password: z.string().min(6, 'Mật khẩu phải có ít nhất 6 ký tự'),
  username: z.string().min(3, 'Username phải có ít nhất 3 ký tự'),
  fullName: z.string().min(1, 'Họ tên không được để trống').max(100, 'Họ tên không được quá 100 ký tự'),
  gender: z.enum(Gender, {
    error: 'Giới tính phải là MALE, FEMALE hoặc OTHER'
  }),
  phone: z.string().regex(/^[0-9+\-\s()]{6,20}$/, 'Số điện thoại không hợp lệ'),
  dateOfBirth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày sinh phải có định dạng YYYY-MM-DD')
    .refine((v) => !isNaN(Date.parse(v)), 'Ngày sinh không hợp lệ')
})

// Schema cho việc cập nhật user
export const updateUserSchema = z.object({
  avatar: z.string().max(500, 'Avatar không được quá 500 ký tự').optional().or(z.literal('')).nullable(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional().nullable(),
  fullName: z.string().max(100, 'Full name không được quá 100 ký tự').optional().nullable(),
  bio: z.string().max(500, 'Bio không được quá 500 ký tự').optional().nullable(),
  phone: z
    .string()
    .regex(/^[0-9+\-\s()]{6,20}$/, 'Số điện thoại không hợp lệ')
    .optional()
    .or(z.literal(''))
    .nullable(),
  dateOfBirth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày sinh phải có định dạng YYYY-MM-DD')
    .refine((v) => !isNaN(Date.parse(v)), 'Ngày sinh không hợp lệ')
    .optional()
    .nullable()
})

// Schema cho việc cập nhật user settings (privacy, work mode, invite policy)
export const updateUserSettingsSchema = z.object({
  showEmail: z.boolean().optional(),
  showPhone: z.boolean().optional(),
  showDateOfBirth: z.boolean().optional(),
  showGender: z.boolean().optional(),
  workMode: z.enum(['ONLINE', 'OFFLINE', 'BUSY']).optional(),
  workspaceInvitePolicy: z.enum(['EVERYONE', 'FRIENDS_ONLY']).optional()
})

// Schema cho việc đăng nhập
export const loginSchema = z.object({
  email: z.string().email('Email không hợp lệ'),
  password: z.string().min(1, 'Mật khẩu không được để trống')
})

// Schema cho việc đổi mật khẩu
export const changePasswordSchema = z
  .object({
    oldPassword: z.string().min(6, 'Mật khẩu cũ không được để trống'),
    newPassword: z.string().min(6, 'Mật khẩu mới phải có ít nhất 6 ký tự'),
    confirmNewPassword: z.string().min(6, 'Mật khẩu xác nhận không được để trống')
  })
  .refine((data) => data.newPassword === data.confirmNewPassword, {
    message: 'Mật khẩu xác nhận không khớp',
    path: ['confirmNewPassword']
  })
  .refine((data) => data.oldPassword !== data.newPassword, {
    message: 'Mật khẩu mới phải khác mật khẩu cũ',
    path: ['newPassword']
  })

// Schema cho việc tìm kiếm
export const searchUserSchema = z.object({
  q: z.string().min(1, 'Từ khóa tìm kiếm không được để trống')
})

export const addFriendSchema = z.object({
  friendId: z.string().min(1, 'ID của bạn bè không được để trống')
})

export const channelIdSchema = z.object({
  channelId: z.string().min(1, 'ID channel của bạn không được để trống')
})

// Schema param cho route upload file (param tên là `id`, không phải `channelId`)
export const channelUploadIdSchema = z.object({
  id: z.string().min(1, 'ID channel của bạn không được để trống')
})

// Schema param cho route workspace (param `workspaceId`)
export const workspaceIdParamSchema = z.object({
  workspaceId: z.string().min(1, 'ID workspace không được để trống')
})

// Schema param cho route lấy trạng thái user (param `userId`)
export const userIdParamSchema = z.object({
  userId: z.string().min(1, 'ID user không được để trống')
})

// Schema body cho route đồng bộ / xoá refresh token (cookie sync)
export const refreshTokenBodySchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token không được để trống')
})

// Schema param cho route revoke link mời (param `channelId` + `code`)
export const channelIdAndCodeParamSchema = z.object({
  channelId: z.string().min(1, 'ID channel không được để trống'),
  code: z.string().min(1, 'Mã link mời không được để trống')
})

// Schema cho route revoke invite (param có cả channelId + userId)
export const channelIdAndUserIdParamSchema = z.object({
  channelId: z.string().min(1, 'ID channel không được để trống'),
  userId: z.string().min(1, 'ID user không được để trống')
})

// Schema param cho route bỏ ghim tin nhắn (param có cả channelId + messageId)
export const channelIdAndMessageIdParamSchema = z.object({
  channelId: z.string().min(1, 'ID channel không được để trống'),
  messageId: z.string().min(1, 'ID tin nhắn không được để trống')
})

// Schema body cho route ghim tin nhắn
export const pinMessageSchema = z.object({
  messageId: z.string().min(1, 'ID tin nhắn không được để trống')
})

export type PinMessageBody = z.infer<typeof pinMessageSchema>

// Schema body cho route chỉnh sửa tin nhắn
export const editMessageSchema = z.object({
  content: z.string().trim().min(1, 'Nội dung tin nhắn không được để trống').max(4000, 'Tin nhắn tối đa 4000 ký tự')
})

export type EditMessageBody = z.infer<typeof editMessageSchema>

export const reactionBodySchema = z.object({
  unified: z.string().min(1, 'Emoji không được để trống'),
  shortcode: z.string().optional(),
  emoji: z.string().optional()
})

export type ReactionBody = z.infer<typeof reactionBodySchema>

// Schema query cho route gỡ cảm xúc tin nhắn.
// Dùng query string thay vì body vì DELETE body không được mọi proxy giữ lại.
export const reactionQuerySchema = z.object({
  unified: z.string().min(1, 'Emoji không được để trống')
})

export type ReactionQuery = z.infer<typeof reactionQuerySchema>

// Schema body cho route admin invite user vào channel
export const inviteUserBodySchema = z.object({
  userId: z.string().min(1, 'ID user được mời không được để trống')
})

// Schema body cho route đổi role channel (chỉ cho ADMIN/MEMBER)
export const updateChannelMemberRoleSchema = z.object({
  role: z.enum(['ADMIN', 'MEMBER'])
})

export type UpdateChannelMemberRoleBody = z.infer<typeof updateChannelMemberRoleSchema>

// Type inference từ schema
export type RegisterBody = z.infer<typeof registerSchema>
export type UpdateUserBody = z.infer<typeof updateUserSchema>
export type LoginBody = z.infer<typeof loginSchema>
export type ChangePasswordBody = z.infer<typeof changePasswordSchema>
export type SearchUserQuery = z.infer<typeof searchUserSchema>
export type AddFriendBody = z.infer<typeof addFriendSchema>
export type UpdateUserSettingsBody = z.infer<typeof updateUserSettingsSchema>
export type InviteUserBody = z.infer<typeof inviteUserBodySchema>
export type ChannelIdParams = z.infer<typeof channelIdSchema>
export type ChannelIdAndUserIdParams = z.infer<typeof channelIdAndUserIdParamSchema>
export type ChannelUploadIdParams = z.infer<typeof channelUploadIdSchema>
export type WorkspaceIdParams = z.infer<typeof workspaceIdParamSchema>
export type UserIdParams = z.infer<typeof userIdParamSchema>
export type RefreshTokenBody = z.infer<typeof refreshTokenBodySchema>
export type ChannelIdAndCodeParams = z.infer<typeof channelIdAndCodeParamSchema>
export type ChannelIdAndMessageIdParams = z.infer<typeof channelIdAndMessageIdParamSchema>

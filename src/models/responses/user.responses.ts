import { FriendStatusRequest, TokenType, WorkspaceInvitePolicy, WorkMode } from '~/constants/enum'

export interface User {
  id: string
  email: string
  username: string | null
  displayName: string | null
  avatar: string | null
  fullname: string | null
  bio: string | null
  phone: string | null
  dateOfBirth: string | null
  createdAt: Date
  updatedAt: Date
  gender: string | null
  friendStatus?: FriendStatusRequest | null
}

export interface PrivacySettings {
  showEmail: boolean
  showPhone: boolean
  showDateOfBirth: boolean
  showGender: boolean
  workMode: WorkMode
  workspaceInvitePolicy: WorkspaceInvitePolicy
}

export interface TokenPayload {
  user_id: string
  tokenType: TokenType
  exp: number
  iat: number
}

export interface AuthResponse {
  access_token: string
  user: User
}

export interface ApiResponse<T> {
  message: string
  data?: T
  error?: string
}

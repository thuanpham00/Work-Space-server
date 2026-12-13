import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import { envConfig } from '~/utils/config'
import { verifyToken } from '~/utils/jwt'
import { Request } from 'express'
import { JsonWebTokenError, TokenExpiredError } from 'jsonwebtoken'
import { FriendStatus, FriendStatusRequest, MemberStatus } from '~/constants/enum'
import databaseServices from '~/services/database.services'
import { randomBytes } from 'crypto'
import { PrismaClient } from '~/generated/prisma/client'

/**
 * Dựng lại ký tự emoji từ codepoint hex ("1f44d", "2764-fe0f").
 *
 * Bảng `emojis` chỉ lưu `unicode` (canonical key) nên khi trả response
 * cần chuyển ngược lại ký tự để client render trực tiếp.
 */
export const unifiedToEmoji = (unified: string): string => {
  try {
    return unified
      .split('-')
      .filter(Boolean)
      .map((part) => String.fromCodePoint(parseInt(part, 16)))
      .join('')
  } catch {
    // Codepoint rác (dữ liệu cũ / sai format) → trả nguyên key để không crash response.
    return unified
  }
}

export type AccessTokenStatus = 'valid' | 'expired' | 'invalid'
export const checkAccessToken = async (access_token: string): Promise<AccessTokenStatus> => {
  try {
    await verifyToken({
      token: access_token,
      privateKey: envConfig.secret_key_access_token
    })
    return 'valid'
  } catch (error) {
    if (error instanceof TokenExpiredError) return 'expired'
    return 'invalid'
  }
}

export const verifyAccessToken = async (access_token: string, req?: Request) => {
  if (!access_token) {
    throw new ErrorWithStatus({
      message: 'AccessToken bắt buộc!',
      status: httpStatus.UNAUTHORIZED
    })
  }
  try {
    const decode_authorization = await verifyToken({
      token: access_token,
      privateKey: envConfig.secret_key_access_token
    })
    if (req) {
      req.decode_authorization = decode_authorization
      return true
    }
    return decode_authorization
  } catch (error) {
    if (error instanceof TokenExpiredError) {
      throw new ErrorWithStatus({
        message: 'AccessToken expired',
        status: httpStatus.UNAUTHORIZED
      })
    }

    if (error instanceof JsonWebTokenError) {
      throw new ErrorWithStatus({
        message: 'AccessToken không hợp lệ',
        status: httpStatus.UNAUTHORIZED
      })
    }
    throw error
  }
}

export const normalizeSearchParams = (
  page: string | undefined,
  limit: string | undefined,
  search: string | undefined,
  options: { defaultLimit?: number; maxLimit?: number } = {}
) => {
  const defaultLimit = options.defaultLimit ?? 10
  const maxLimit = options.maxLimit ?? 100

  const pageNumber = Math.max(Number(page) || 1, 1)
  const rawLimit = Number(limit) || defaultLimit
  const limitNumber = Math.min(Math.max(rawLimit, 1), maxLimit)
  const searchTerm = (search ?? '').trim()

  return {
    pageNumber,
    limitNumber,
    skip: (pageNumber - 1) * limitNumber,
    searchTerm
  }
}

export const buildFriendStatusMap = async (
  meId: string,
  otherUserIds: bigint[]
): Promise<Map<string, FriendStatusRequest | null>> => {
  const map = new Map<string, FriendStatusRequest | null>()
  if (otherUserIds.length === 0) return map

  const friendships = await databaseServices.prisma.friend.findMany({
    where: {
      OR: [
        { requesterId: BigInt(meId), addresseeId: { in: otherUserIds } },
        { requesterId: { in: otherUserIds }, addresseeId: BigInt(meId) }
      ]
    },
    select: {
      status: true,
      requesterId: true,
      addresseeId: true
    }
  })

  for (const id of otherUserIds) {
    map.set(id.toString(), null)
  }

  for (const f of friendships) {
    const otherId = f.requesterId === BigInt(meId) ? f.addresseeId : f.requesterId

    if (f.status === FriendStatus.ACCEPTED) {
      map.set(otherId.toString(), FriendStatusRequest.ACCEPTED)
    } else if (f.status === FriendStatus.PENDING) {
      map.set(
        otherId.toString(),
        f.requesterId === BigInt(meId) ? FriendStatusRequest.REQUEST_SENT : FriendStatusRequest.REQUEST_RECEIVED
      )
    }
  }

  return map
}

export const buildChannelMemberMap = async (
  meId: bigint,
  channelIds: bigint[]
): Promise<Map<string, MemberStatus | null>> => {
  const map = new Map<string, MemberStatus | null>()
  if (channelIds.length === 0) return map

  const members = await databaseServices.prisma.channelMember.findMany({
    where: {
      channelId: { in: channelIds },
      userId: meId
    },
    select: {
      status: true,
      channelId: true
    }
  })

  for (const m of members) {
    map.set(m.channelId.toString(), m.status as MemberStatus)
  }
  return map
}

/**
 * Generate mã invite code ngẫu nhiên, dùng cho `ChannelInvite.code`.
 *
 * - Alphabet: chỉ gồm chữ + số, bỏ các ký tự dễ nhầm (0/O, 1/I/l) để user đọc dễ.
 * - Dùng `crypto.randomBytes` (Node built-in) thay cho `nanoid` để tránh thêm dependency.
 * - Độ dài 10 ký tự → không gian 51^10 ≈ 1.19e17, đủ rộng để không va chạm trong workspace.
 * - Check unique trong DB với tối đa `maxRetries` lần (mặc định 5).
 */
export async function generateUniqueInviteCode(
  prisma: PrismaClient | { channelInvite: { findUnique: (args: { where: { code: string } }) => Promise<unknown> } },
  maxRetries = 5
): Promise<string> {
  // Bỏ 0/O, 1/I/l để tránh nhầm lẫn khi đọc/nhập
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz'
  const len = 10

  for (let i = 0; i < maxRetries; i++) {
    // randomBytes đủ lớn → lấy byte, mod theo alphabet length, map sang ký tự
    const bytes = randomBytes(len)
    let code = ''
    for (let j = 0; j < len; j++) {
      code += alphabet[bytes[j] % alphabet.length]
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const exists = await (prisma as any).channelInvite.findUnique({ where: { code } })
    if (!exists) return code
  }

  throw new Error('Failed to generate unique invite code')
}

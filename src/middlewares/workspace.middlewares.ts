import { NextFunction, Response } from 'express'
import httpStatus from '~/constants/httpStatus'
import { ErrorWithStatus } from '~/constants/errors'
import databaseServices from '~/services/database.services'
import { MemberStatus, WorkspaceMemberRole } from '~/constants/enum'
import { TokenPayload } from '~/models/responses/user.responses'
import { AuthenticatedRequest } from '~/models/requests/user.requests'

export const checkActiveMembershipValidator = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const workspaceIdRaw = req.params.workspaceId as string
  const { user_id } = req.decode_authorization as TokenPayload

  if (!workspaceIdRaw || !user_id) {
    throw new ErrorWithStatus({
      message: 'Thiếu workspaceId hoặc user_id',
      status: httpStatus.BAD_REQUESTED
    })
  }

  if (!/^\d+$/.test(workspaceIdRaw)) {
    throw new ErrorWithStatus({
      message: 'Không tìm thấy workspace',
      status: httpStatus.NOTFOUND
    })
  }

  const userId = BigInt(user_id)
  const workspaceId = BigInt(workspaceIdRaw)

  const findWorkspace = await databaseServices.prisma.workspace.findFirst({
    where: { id: workspaceId, deletedAt: null },
    select: { id: true }
  })

  if (!findWorkspace) {
    throw new ErrorWithStatus({
      message: 'Không tìm thấy workspace',
      status: httpStatus.NOTFOUND
    })
  }

  const member = await databaseServices.prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { status: true }
  })

  if (!member || member.status !== MemberStatus.ACTIVE) {
    throw new ErrorWithStatus({
      message: 'Bạn không có quyền truy cập workspace này',
      status: httpStatus.FORBIDDEN
    })
  }

  next()
}

/**
 * Kiểm tra user là OWNER workspace.
 *
 * workspaceId được resolve theo thứ tự:
 * 1. req.params.workspaceId
 * 2. req.body.workspaceId
 * 3. req.body.categoryId -> category.workspaceId
 */
export const workspaceOwnerValidator = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
  const { user_id } = req.decode_authorization as TokenPayload
  if (!user_id) {
    throw new ErrorWithStatus({
      message: 'Thiếu user_id',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const rawWorkspaceId = (req.params.workspaceId ?? (req.body as { workspaceId?: string })?.workspaceId) as
    | string
    | undefined
  const rawCategoryId = (req.body as { categoryId?: string })?.categoryId

  let workspaceId: bigint

  const isValidId = (value: unknown): value is string => typeof value === 'string' && /^\d+$/.test(value)

  if (isValidId(rawWorkspaceId)) {
    workspaceId = BigInt(rawWorkspaceId)
  } else if (isValidId(rawCategoryId)) {
    const category = await databaseServices.prisma.categoryChannel.findUnique({
      where: { id: BigInt(rawCategoryId) },
      select: { workspaceId: true }
    })

    if (!category) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy category',
        status: httpStatus.NOTFOUND
      })
    }

    workspaceId = category.workspaceId
  } else {
    throw new ErrorWithStatus({
      message: 'Thiếu workspaceId hợp lệ',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const workspace = await databaseServices.prisma.workspace.findFirst({
    where: { id: workspaceId, deletedAt: null },
    select: {
      id: true,
      ownerId: true,
      members: {
        where: { userId: BigInt(user_id) },
        select: { role: true, status: true }
      }
    }
  })

  if (!workspace) {
    throw new ErrorWithStatus({
      message: 'Không tìm thấy workspace',
      status: httpStatus.NOTFOUND
    })
  }

  const member = workspace.members[0]
  const isOwnerById = workspace.ownerId === BigInt(user_id)
  const isOwnerByRole = member?.status === MemberStatus.ACTIVE && member.role === WorkspaceMemberRole.OWNER

  if (!isOwnerById && !isOwnerByRole) {
    throw new ErrorWithStatus({
      message: 'Chỉ owner workspace được thực hiện thao tác này',
      status: httpStatus.FORBIDDEN
    })
  }

  req.workspaceId = workspace.id.toString()
  req.workspaceMember = member
    ? {
        role: member.role as WorkspaceMemberRole,
        status: member.status as MemberStatus
      }
    : {
        role: WorkspaceMemberRole.OWNER,
        status: MemberStatus.ACTIVE
      }

  next()
}

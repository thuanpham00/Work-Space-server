import fs from 'fs'
import { Response } from 'express'
import { ChannelCreationPolicy } from '~/constants/enum'
import httpStatus from '~/constants/httpStatus'
import { AuthenticatedRequest } from '~/models/requests/user.requests'
import { ApiResponse, TokenPayload } from '~/models/responses/user.responses'
import { Workspace, WorkspaceMembersTree } from '~/models/responses/workspace.response'
import { UpdateWorkspaceBody, CreateWorkspaceBody } from '~/models/schemas/workspace.schema'
import { WorkspaceIdParams } from '~/models/schemas/user.schemas'
import workspaceServices from '~/services/workspace.services'
import r2Services from '~/services/r2.services'
import { getUploadedFile } from '~/middlewares/upload.middlewares'
import {
  emitWorkspaceClosed,
  emitWorkspaceCreated,
  emitWorkspaceMembersUpdated,
  notifyWorkspacePolicyUpdated
} from '~/socket/events/workspace.events'

export const getWorkspaceUserController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const workspaces = await workspaceServices.getWorkspacesOfUser(BigInt(user_id))

  const response: ApiResponse<{ workspaces: Workspace[]; total: number }> = {
    message: 'Lấy danh sách workspace thành công',
    data: {
      workspaces: workspaces,
      total: workspaces.length
    }
  }

  res.json(response)
}

export const createWorkspaceController = async (req: AuthenticatedRequest, res: Response) => {
  const { user_id } = req.decode_authorization as TokenPayload
  const payload = req.body as CreateWorkspaceBody

  const workspace = await workspaceServices.createWorkspace(BigInt(user_id), payload)

  // Đồng bộ các TAB / THIẾT BỊ khác của owner (tab đang mở ListMenu).
  emitWorkspaceCreated({ workspaceId: BigInt(workspace.id), ownerId: BigInt(user_id) })

  const response: ApiResponse<{ workspace: Workspace }> = {
    message: 'Tạo workspace thành công',
    data: {
      workspace
    }
  }

  res.status(httpStatus.CREATED).json(response)
}

export const getWorkspaceDetailController = async (req: AuthenticatedRequest, res: Response) => {
  const { workspaceId } = req.params as WorkspaceIdParams
  const { user_id } = req.decode_authorization as TokenPayload
  const workspaces = await workspaceServices.getWorkSpaceDetail(BigInt(workspaceId), BigInt(user_id))

  if (!workspaces) return res.status(404).json({ message: 'Workspace not found' })

  const response: ApiResponse<{ workspace: Workspace }> = {
    message: 'Lấy chi tiết workspace thành công',
    data: {
      workspace: workspaces
    }
  }

  res.json(response)
}

export const getWorkspaceMembersTreeController = async (req: AuthenticatedRequest, res: Response) => {
  const { workspaceId } = req.params as WorkspaceIdParams
  const { user_id } = req.decode_authorization as TokenPayload

  const tree = await workspaceServices.getWorkspaceMembersTree(BigInt(workspaceId), BigInt(user_id))

  const response: ApiResponse<{ membersTree: WorkspaceMembersTree }> = {
    message: 'Lấy danh sách thành viên theo kênh thành công',
    data: {
      membersTree: tree
    }
  }

  res.json(response)
}

/**
 * Đóng workspace (soft delete) - chỉ OWNER workspace (middleware đã chặn).
 * Đóng kèm toàn bộ channel active bên trong; socket `workspace_closed` ở phase sau.
 */
export const closeWorkspaceController = async (req: AuthenticatedRequest, res: Response) => {
  const { workspaceId } = req.params as WorkspaceIdParams
  const { user_id: actorId } = req.decode_authorization as TokenPayload

  const result = await workspaceServices.closeWorkspace(BigInt(workspaceId), BigInt(actorId))

  await emitWorkspaceClosed({
    workspaceId: BigInt(workspaceId),
    workspaceName: result.workspaceName,
    actorId: BigInt(actorId)
  })

  const response: ApiResponse<typeof result> = {
    message: 'Đóng workspace thành công',
    data: result
  }

  res.json(response)
}

export const updateWorkspaceController = async (req: AuthenticatedRequest, res: Response) => {
  const { workspaceId } = req.params as WorkspaceIdParams
  const payload = req.body as UpdateWorkspaceBody
  const { user_id: actorId } = req.decode_authorization as TokenPayload

  const workspace = await workspaceServices.updateWorkspace(BigInt(workspaceId), payload)

  const policyChanged = workspace ? workspace.previousPolicy !== workspace.channelCreationPolicy : false

  await emitWorkspaceMembersUpdated({
    workspaceId: BigInt(workspaceId),
    eventName: 'workspace_updated',
    extra: {
      policy: policyChanged ? workspace?.channelCreationPolicy : undefined,
      avatar: workspace?.avatar ?? null,
      name: workspace?.name ?? null,
      description: workspace?.description ?? null
    }
  })

  // Chỉ tạo notification khi policy THỰC SỰ đổi (bấm "Lưu" mà policy vẫn
  // vậy → không tạo noti, tránh spam chuông).
  if (workspace && policyChanged) {
    await notifyWorkspacePolicyUpdated({
      workspaceId: BigInt(workspaceId),
      actorId: BigInt(actorId),
      policy: workspace.channelCreationPolicy as ChannelCreationPolicy,
      previousPolicy: workspace.previousPolicy as ChannelCreationPolicy
    })
  }

  const response: ApiResponse<{ workspace: Workspace | null }> = {
    message: 'Cập nhật workspace thành công',
    data: {
      workspace
    }
  }

  res.json(response)
}

/**
 * Upload ảnh đại diện workspace.
 *
 * Mẫu giống `POST /users/upload`:
 * - `uploadMiddleware()` đã parse multipart → file nằm trong `req.uploadedFiles`
 * - đọc file từ disk → đẩy lên R2 (folder `workspace/{workspaceId}`)
 * - trả về `Media` (url, key, width, height...) → client dùng `url` để set avatar
 */
export const uploadWorkspaceAvatarController = async (req: AuthenticatedRequest, res: Response) => {
  const { workspaceId } = req.params as WorkspaceIdParams
  const imageFile = getUploadedFile(req, 'avatar')

  const buffer = fs.readFileSync(imageFile.filepath)
  const link = `workspace/${workspaceId}`

  const result = await r2Services.uploadImage(buffer, link)

  const response: ApiResponse<typeof result> = {
    message: 'Upload ảnh thành công',
    data: result
  }

  res.status(httpStatus.CREATED).json(response)
}

/**
 * Upload ảnh đại diện TRƯỚC khi có workspace (dùng cho modal tạo workspace).
 *
 * Khác `uploadWorkspaceAvatarController`:
 * - Không cần `workspaceId` (workspace chưa tồn tại) → không check quyền owner.
 * - Ảnh vào folder `workspace/pending`; client nhận `url` rồi gửi kèm trong
 *   body `POST /workspaces` (`avatar: url`).
 */
export const uploadWorkspaceAvatarDraftController = async (req: AuthenticatedRequest, res: Response) => {
  const imageFile = getUploadedFile(req, 'avatar')

  const buffer = fs.readFileSync(imageFile.filepath)
  const result = await r2Services.uploadImage(buffer, 'workspace/pending')

  const response: ApiResponse<typeof result> = {
    message: 'Upload ảnh thành công',
    data: result
  }

  res.status(httpStatus.CREATED).json(response)
}

import { Response } from 'express'
import { AuthenticatedRequest } from '~/models/requests/user.requests'
import { ApiResponse, TokenPayload } from '~/models/responses/user.responses'
import { Workspace } from '~/models/responses/workspace.response'
import { UpdateChannelCreationPolicyBody } from '~/models/schemas/workspace.schema'
import workspaceServices from '~/services/workspace.services'
import { emitWorkspaceMembersUpdated } from '~/socket/events/workspace.events'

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

export const getWorkspaceDetailController = async (req: AuthenticatedRequest, res: Response) => {
  const { workspaceId } = req.params
  const { user_id } = req.decode_authorization as TokenPayload
  const workspaces = await workspaceServices.getWorkSpaceDetail(BigInt(workspaceId as string), BigInt(user_id))

  if (!workspaces) return res.status(404).json({ message: 'Workspace not found' })

  const response: ApiResponse<{ workspace: Workspace }> = {
    message: 'Lấy chi tiết workspace thành công',
    data: {
      workspace: workspaces
    }
  }

  res.json(response)
}

export const updateChannelCreationPolicyController = async (req: AuthenticatedRequest, res: Response) => {
  const { workspaceId } = req.params as { workspaceId: string }
  const { policy } = req.body as UpdateChannelCreationPolicyBody

  const workspace = await workspaceServices.updateChannelCreationPolicy(BigInt(workspaceId), policy)

  emitWorkspaceMembersUpdated({
    workspaceId: BigInt(workspaceId),
    eventName: 'workspace_channel_creation_policy_updated'
  })

  const response: ApiResponse<{ workspace: Workspace | null }> = {
    message: 'Cập nhật chính sách tạo channel thành công',
    data: {
      workspace
    }
  }

  res.json(response)
}

import { Response } from 'express'
import { ErrorWithStatus } from '~/constants/errors'
import httpStatus from '~/constants/httpStatus'
import { AuthenticatedRequest } from '~/models/requests/user.requests'
import { ApiResponse, TokenPayload } from '~/models/responses/user.responses'
import { ChannelStatus } from '~/models/responses/channel.response'
import channelServices from '~/services/channel.services'
import channelInviteServices from '~/services/channelInvite.services'
import { ChannelInviteCodeParam } from '~/models/schemas/channelInvite.shema'

export const getChannelByInviteCodeController = async (req: AuthenticatedRequest, res: Response) => {
  const { code } = req.params as ChannelInviteCodeParam
  const { user_id: userId } = req.decode_authorization as TokenPayload

  if (!code) {
    throw new ErrorWithStatus({
      message: 'Thiếu code',
      status: httpStatus.BAD_REQUESTED
    })
  }

  const { channelId } = await channelInviteServices.getChannelByInviteCode(code)

  const { channel } = await channelServices.getChannelStatus(BigInt(channelId), BigInt(userId))

  const response: ApiResponse<{ channel: ChannelStatus }> = {
    message: 'Lấy trạng thái channel thành công',
    data: {
      channel: channel as ChannelStatus
    }
  }

  res.json(response)
}

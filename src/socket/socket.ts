import { Server } from 'socket.io'
import { Server as ServerHttp } from 'http'
import { checkAccessToken, verifyAccessToken } from '~/utils/utils'
import { TokenPayload } from '~/models/responses/user.responses'
import databaseServices from '~/services/database.services'
import { getOrCreateDM } from '~/services/channel.services'
import { assertNotBlocked } from '~/services/relation.services'
import {
  handleRefreshToken,
  handleSendGif,
  handleSendMessage,
  isDmBlocked,
  isMemberChannel,
  markReadToMessage,
  Socket_Room
} from '~/socket/utils'
import { initRedisAdapter } from '~/socket/redis.adapter'
import { setUserOffline, setUserOnline } from '~/services/presence.services'
import { setIO } from '~/socket/socket-instance'
import { envConfig } from '~/utils/config'

/**
 * socket = Kết nối cá nhân của 1 user. (Nên dùng socket.join là cầm tay duy nhất user đó dắt vào phòng).
   io = Máy chủ tổng (Server). (Nên dùng io.to(...).emit(...) là lệnh từ máy chủ tổng phát thanh xuống cho tất cả những user nào đang có mặt trong cái phòng đó).
 */

export let io: Server | null = null

export { Socket_Room }

export const initialSocket = async (httpSocket: ServerHttp) => {
  io = new Server(httpSocket, {
    cors: {
      origin: [envConfig.frontend_url], // url của frontend
      methods: ['GET', 'POST', 'PUT', 'DELETE']
    }
  })
  // Adapter phải attach TRƯỚC khi đăng ký handler, để mọi emit đi qua Redis pub/sub.
  // Nếu attach sau, các emit đầu tiên chỉ đi local → instance khác không nhận được.
  await initRedisAdapter(io)

  // middleware socket cấp server
  // chạy mỗi khi client bắt đầu handshake/kết nối tới server (ngay trước khi sự kiện connection xảy ra). - chạy 1 lần cho 1 lần kết nối
  io.use(async (socket, next) => {
    try {
      const cookieHeader = socket.handshake.headers.cookie
      const refresh_token = cookieHeader
        ?.split('; ')
        .find((row) => row.startsWith('refresh_token='))
        ?.split('=')[1]

      const { Authorization } = socket.handshake.auth
      if (!Authorization || typeof Authorization !== 'string') return next(new Error('Unauthorized'))
      const parts = Authorization.split(' ')

      if (parts.length < 2) return next(new Error('Unauthorized'))
      const access_token = parts[1]

      // kiểm tra token hợp lệ không và tài khoản đã xác thực chưa
      const decode_authorization = await verifyAccessToken(access_token)

      socket.handshake.auth.decode_authorization = decode_authorization
      socket.handshake.auth.access_token = access_token
      socket.handshake.auth.refresh_token = refresh_token
      next()
    } catch (error) {
      next({
        message: 'Unauthorized',
        name: 'UnauthorizedError',
        data: error
      }) // đúng kiểu dữ liệu mặc định của io.use
    }
  })

  // sự kiện mặc định của socket server - tự động chạy khi có connect từ client tới
  io.on('connection', async (socket) => {
    const { user_id } = socket.handshake.auth.decode_authorization as TokenPayload
    const userId = Number(user_id)
    // Channel đang mở trên socket này (chỉ join 1 channel tại 1 thời điểm)
    let activeChannelId: string | null = null
    // Mốc đọc THỰC TẾ mà socket này đã xác nhận qua `mark_read` (theo channel).
    // Khác với `latestMessageId`: rời/join lại không được phép ép mốc đọc lên
    // tin cuối khi tab khác của cùng user còn chưa xem tới tin đó.
    const lastReadByChannel = new Map<string, string>()
    // Serialize join/leave/mark_read: các handler này có await DB/Redis, nếu chạy
    // xen kẽ khi chuyển kênh nhanh sẽ rơi vào 2 room / chốt nhầm mốc đọc.
    let roomTransition: Promise<void> = Promise.resolve()
    const enqueueRoomTransition = (task: () => Promise<void>): Promise<void> => {
      const next = roomTransition.then(task, task)
      roomTransition = next.catch(() => undefined)
      return next
    }

    const emitChannelRead = (channelId: string, messageId?: string | null) => {
      io?.to(Socket_Room.user(String(userId))).emit('channel_read', { channelId, messageId: messageId ?? null })
    }

    /**
     * Chốt mốc đọc khi rời room: chỉ lưu mốc mà CHÍNH socket này đã đọc
     * (`mark_read`), không ép lên `latestMessageId`.
     * - Nếu chưa từng `mark_read` trên socket này → giữ nguyên mốc DB hiện tại,
     *   KHÔNG ghi đè, KHÔNG emit `channel_read` (tránh reset oan tab khác).
     * - Nếu đã có mốc → chỉ upsert khi mốc đó newer hơn mốc DB
     *   (`markReadToMessage` đã có guard không lùi + tính lại count từ DB).
     */
    const commitObservedRead = async (channelId: string): Promise<void> => {
      const observed = lastReadByChannel.get(channelId)
      if (!observed) return
      const isLatest = await markReadToMessage(userId, Number(channelId), Number(observed))
      if (isLatest) emitChannelRead(channelId, observed)
    }

    /**
     * Chuyển socket tới đúng 1 channel room.
     * - Join trùng channel hiện tại → bỏ qua hoàn toàn (không đụng mốc đọc).
     * - Đổi channel → rời room cũ + chốt mốc đọc đã quan sát, rồi join room mới.
     */
    const switchActiveChannel = async (channelId: string): Promise<void> => {
      if (activeChannelId === channelId) return

      if (activeChannelId) {
        const oldChannelId = activeChannelId
        activeChannelId = null
        socket.leave(Socket_Room.channel(oldChannelId))
        await commitObservedRead(oldChannelId)
      }

      activeChannelId = channelId
      socket.join(Socket_Room.channel(channelId))
    }

    socket.on('heartbeat', async () => {
      await setUserOnline(userId, socket.id)
    })

    socket.on('join_channel', (channel_id) => {
      const channelId = channel_id.toString()
      void enqueueRoomTransition(async () => {
        if (activeChannelId === channelId) return
        const isMember = await isMemberChannel(userId, Number(channelId))
        if (!isMember) return

        await switchActiveChannel(channelId)
      })
    })

    socket.on('leave_channel', (channel_id) => {
      const channelId = channel_id.toString()
      void enqueueRoomTransition(async () => {
        if (activeChannelId === channelId) {
          activeChannelId = null
          await commitObservedRead(channelId)
        }
        socket.leave(Socket_Room.channel(channelId))
      })
    })

    socket.on('send_message', async (data, ack?: (res: unknown) => void) => {
      // Tin đầu tiên tới user chưa có DM: CHỈ tại đây mới tạo Channel + 2 ChannelMember,
      // set PENDING phía nhận (ensureDMRequestOnSend trong handleSendMessage), rồi gửi tin.
      if (!data?.channel_id && data?.target_user_id) {
        try {
          const senderId = BigInt(userId)
          const targetId = BigInt(data.target_user_id)
          await assertNotBlocked(senderId, targetId)
          const channelId = await getOrCreateDM(senderId, targetId)
          const channelIdStr = channelId.toString()
          // Đồng bộ room + activeChannelId với ACK `channelId` trả về cho client
          // (client không emit `join_channel` riêng cho DM tạo mới), để handler
          // `mark_read` bên dưới không bị chặn bởi activeChannelId cũ / null.
          await enqueueRoomTransition(() => switchActiveChannel(channelIdStr))
          const res = await handleSendMessage(io as Server, {
            userId,
            user_id,
            data: { ...data, channel_id: channelIdStr }
          })
          if (!res) return ack?.({ ok: false })
          return ack?.({ ok: true, message: res, channelId: channelIdStr })
        } catch {
          return ack?.({ ok: false })
        }
      }

      const isMember = await isMemberChannel(userId, Number(data.channel_id))
      if (!isMember) return ack?.({ ok: false })

      // DM bị chặn hoặc người gửi đã từ chối request → bỏ qua im lặng.
      if (await isDmBlocked(userId, Number(data.channel_id))) return ack?.({ ok: false })

      const res = await handleSendMessage(io as Server, { userId, user_id, data })
      if (!res) return ack?.({ ok: false })
      ack?.({ ok: true, message: res, channelId: String(data.channel_id) })
    })

    socket.on('send_gif', async (data) => {
      const isMember = await isMemberChannel(userId, Number(data.channel_id))
      if (!isMember) return

      if (await isDmBlocked(userId, Number(data.channel_id))) return

      await handleSendGif(io as Server, { userId, user_id, data })
    })

    socket.on('mark_read', (data) => {
      const channelId = data?.channel_id?.toString()
      const messageId = Number(data?.message_id)
      if (!channelId || !Number.isFinite(messageId) || messageId <= 0) return

      void enqueueRoomTransition(async () => {
        // Chỉ chấp nhận khi user đang mở đúng channel này trên socket này.
        if (activeChannelId !== channelId) return

        const isMember = await isMemberChannel(userId, Number(channelId))
        if (!isMember) return

        // Lưu mốc thực tế để `leave_channel` / đổi kênh không ép lên tin cuối.
        const prev = lastReadByChannel.get(channelId)
        if (!prev || BigInt(messageId) > BigInt(prev)) {
          lastReadByChannel.set(channelId, String(messageId))
        }

        const isLatest = await markReadToMessage(userId, Number(channelId), messageId)
        if (isLatest) {
          // Đồng bộ các tab/thiết bị khác của cùng user.
          emitChannelRead(channelId, String(messageId))
        }
      })
    })

    // sự kiện mặc định của socket server - nếu ngắt kết nối (client ngắt, đóng tab) -> nó chạy
    socket.on('disconnect', async () => {
      await setUserOffline(userId, socket.id)
    })

    // đánh dấu online trong Redis
    await setUserOnline(userId, socket.id)

    const workspaceMembers = await databaseServices.prisma.workspaceMember.findMany({
      where: { userId },
      select: { workspaceId: true }
    })

    // join room workspace
    for (const member of workspaceMembers) {
      socket.join(Socket_Room.workspace(member.workspaceId.toString()))
    }
  })

  setIO(io)
}

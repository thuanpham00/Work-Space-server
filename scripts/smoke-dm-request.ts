/**
 * Smoke test Phase 1 Tin nhắn chờ (không gọi socket, kiểm tra trực tiếp service + DB).
 * Chạy: npx tsx scripts/smoke-dm-request.ts
 */
import 'dotenv/config'
import { DMRequestStatus } from '../src/generated/prisma/enums'
import databaseServices from '../src/services/database.services'
import { dmRequestService } from '../src/services/dmRequest.services'
import { redis } from '../src/services/redis.services'

async function main() {
  const prisma = databaseServices.prisma

  // Chọn 2 user chưa là friend, chưa bị block, chưa có DM
  const users = await prisma.user.findMany({ take: 20, select: { id: true, username: true } })
  let pair: { a: bigint; b: bigint } | null = null
  for (let i = 0; i < users.length && !pair; i++) {
    for (let j = i + 1; j < users.length && !pair; j++) {
      const a = users[i].id
      const b = users[j].id
      const [friend, block, dm] = await Promise.all([
        prisma.friend.findFirst({ where: { OR: [{ requesterId: a, addresseeId: b }, { requesterId: b, addresseeId: a }] } }),
        prisma.userBlock.findFirst({ where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] } }),
        prisma.channel.findFirst({ where: { type: 'DM', deletedAt: null, AND: [{ members: { some: { userId: a } } }, { members: { some: { userId: b } } }] } })
      ])
      if (!friend && !block && !dm) pair = { a, b }
    }
  }
  if (!pair) {
    console.log('Không tìm thấy cặp user phù hợp để smoke test')
    return
  }
  const { a, b } = pair
  console.log(`Cặp test: A=${a} (gửi), B=${b} (nhận)`)

  // 1. Tạo DM + PENDING cho B bằng đúng logic ensureDMRequestOnSend
  const { ensureDMRequestOnSend } = await import('../src/services/dmRequest.services')
  const created = await ensureDMRequestOnSend(a, b)
  if (!created?.isNewRequest) throw new Error('Không tạo được request PENDING')
  const channelId = created.channelId
  console.log('1. ensureDMRequestOnSend -> PENDING:', channelId.toString())

  // 2. Trạng thái 2 phía + không lọt /friends/channels của B
  const members = await prisma.channelMember.findMany({
    where: { channelId },
    select: { userId: true, dmRequestStatus: true }
  })
  console.log('2. member statuses:', members.map((m) => `${m.userId}:${m.dmRequestStatus}`).join(', '))

  const [count, list, detail] = await Promise.all([
    dmRequestService.getDMRequestCount(b),
    dmRequestService.getDMRequests(b, {}),
    dmRequestService.getDMRequestDetail(b, channelId)
  ])
  console.log('3. count/list/detail:', count.count, list.total, detail.channelId)

  // 3. Accept -> ACCEPTED, KHÔNG có Friend mới
  await dmRequestService.acceptDMRequest(b, channelId)
  const afterAccept = await prisma.channelMember.findUnique({
    where: { channelId_userId: { channelId, userId: b } },
    select: { dmRequestStatus: true }
  })
  const friendship = await prisma.friend.findFirst({
    where: { OR: [{ requesterId: a, addresseeId: b }, { requesterId: b, addresseeId: a }], status: 'ACCEPTED' }
  })
  console.log('4. sau accept:', afterAccept?.dmRequestStatus, 'friendCreated=', Boolean(friendship))
  if (afterAccept?.dmRequestStatus !== DMRequestStatus.ACCEPTED || friendship) {
    throw new Error('Accept không đúng kỳ vọng')
  }

  // Dọn data test
  await prisma.channel.delete({ where: { id: channelId } })
  console.log('5. đã dọn DM test')
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(async () => {
    await databaseServices.prisma.$disconnect()
    redis.disconnect()
    process.exit(process.exitCode ?? 0)
  })

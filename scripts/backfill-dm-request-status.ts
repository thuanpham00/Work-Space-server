/**
 * Backfill dm_request_status cho channel_members hiện tại.
 *
 * - channel.type = DM      -> dm_request_status = ACCEPTED (DM có sẵn = chat bình thường)
 * - channel.type != DM     -> dm_request_status = NONE     (group/workspace: không áp dụng)
 *
 * Chạy: npx tsx scripts/backfill-dm-request-status.ts
 * Idempotent: chạy lại nhiều lần không đổi dữ liệu đã đúng.
 */
import 'dotenv/config'
import { ChannelType, DMRequestStatus } from '../src/generated/prisma/enums'
import databaseServices from '../src/services/database.services'

async function main() {
  const prisma = databaseServices.prisma

  const dmUpdated = await prisma.channelMember.updateMany({
    where: {
      channel: { type: ChannelType.DM },
      dmRequestStatus: { not: DMRequestStatus.ACCEPTED }
    },
    data: { dmRequestStatus: DMRequestStatus.ACCEPTED }
  })

  const groupUpdated = await prisma.channelMember.updateMany({
    where: {
      channel: { type: { not: ChannelType.DM } },
      dmRequestStatus: { not: DMRequestStatus.NONE }
    },
    data: { dmRequestStatus: DMRequestStatus.NONE }
  })

  const breakdown = await prisma.channelMember.groupBy({
    by: ['dmRequestStatus'],
    _count: { _all: true }
  })

  const byChannelType = await prisma.channel.groupBy({
    by: ['type'],
    _count: { _all: true }
  })

  console.log(`Backfill xong: DM -> ACCEPTED: ${dmUpdated.count}, group -> NONE: ${groupUpdated.count}`)
  console.table(
    breakdown.map((row) => ({
      dmRequestStatus: row.dmRequestStatus,
      members: row._count._all
    }))
  )
  console.table(
    byChannelType.map((row) => ({
      channelType: row.type ?? 'NULL',
      channels: row._count._all
    }))
  )
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(async () => {
    await databaseServices.prisma.$disconnect()
  })

import 'dotenv/config'
import databaseServices from '../src/services/database.services'
import friendServices from '../src/services/friend.services'
import { redis } from '../src/services/redis.services'

async function main() {
  const p = databaseServices.prisma
  const rows = await p.friend.findMany({ select: { id: true, requesterId: true, addresseeId: true, status: true } })
  console.log('rows', rows.length, rows.map((r) => `${r.id}:${r.requesterId}->${r.addresseeId}:${r.status}`))
  for (const id of [1n, 2n, 10n]) {
    const list = await friendServices.getFriendsStatus(id, 'ACCEPTED', '')
    console.log(`getFriendsStatus(${id},ACCEPTED) len=${list.length}`, list.map((x) => x.id))
  }
}

main()
  .catch((err) => console.error(err))
  .finally(async () => {
    await databaseServices.prisma.$disconnect()
    redis.disconnect()
    process.exit(0)
  })

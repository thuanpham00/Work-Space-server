import databaseServices from './src/services/database.services'

const main = async () => {
  const ws = await databaseServices.prisma.workspace.findMany({
    where: { deletedAt: { not: null } },
    select: {
      id: true,
      name: true,
      deletedAt: true,
      deletedById: true,
      channels: { select: { id: true, deletedAt: true } },
      members: { select: { userId: true, status: true } }
    }
  })

  console.log('CLOSED WORKSPACES:', ws.length)
  for (const w of ws) {
    console.log(
      JSON.stringify({
        id: w.id.toString(),
        name: w.name,
        deletedAt: w.deletedAt?.toISOString(),
        deletedById: w.deletedById?.toString(),
        channels: w.channels.map((c) => ({ id: c.id.toString(), deletedAt: c.deletedAt?.toISOString() })),
        members: w.members.map((m) => ({ u: m.userId.toString(), s: m.status }))
      })
    )
  }

  const w58 = await databaseServices.prisma.workspace.findUnique({
    where: { id: BigInt(58) },
    select: { id: true, name: true, deletedAt: true, deletedById: true }
  })
  console.log(
    'WS58:',
    w58 && {
      id: w58.id.toString(),
      name: w58.name,
      deletedAt: w58.deletedAt?.toISOString(),
      deletedById: w58.deletedById?.toString()
    }
  )

  await databaseServices.disconnect()
}

main()

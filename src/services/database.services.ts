import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client'
import { Pool } from 'pg'

function createMariaDbAdapter() {
  const url = process.env.DATABASE_URL
  if (!url) {
    throw new Error('DATABASE_URL is not set')
  }

  const parsed = new URL(url)

  return new PrismaPg(
    new Pool({
      host: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : 5432,
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      database: parsed.pathname.slice(1)
    })
  )
}

class DatabaseService {
  prisma: PrismaClient

  constructor() {
    this.prisma = new PrismaClient({
      adapter: createMariaDbAdapter(),
      log: ['info', 'warn', 'error']
    })
  }
  async connect() {
    try {
      await this.prisma.$connect()
      console.log('✅ Connected to MySQL')
    } catch (error) {
      console.error('❌ Cannot connect MySQL', error)
      process.exit(1)
    }
  }

  async disconnect() {
    await this.prisma.$disconnect()
  }
}

export default new DatabaseService()

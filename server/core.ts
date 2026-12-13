import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { parse as parseUrl } from 'node:url'
import Fastify, { type FastifyRequest } from 'fastify'
import pg from 'pg'
import { Redis } from 'ioredis'
import { Server } from 'socket.io'
import { createAdapter } from '@socket.io/redis-adapter'
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk'
import { z } from 'zod'

export const app = Fastify({ logger: true, disableRequestLogging: true })
const origins = new Set((process.env.WEB_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean))
app.addHook('onRequest', async (req, reply) => {
  const origin = req.headers.origin
  if (origin && origins.has(origin)) {
    reply.header('Access-Control-Allow-Origin', origin)
    reply.header('Vary', 'Origin')
    reply.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS')
    reply.header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
  }
})
app.options('/v1/*', async (req, reply) => {
  if (!req.headers.origin || !origins.has(req.headers.origin)) return reply.code(403).send()
  return reply.code(204).send()
})
export const db = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const redisHost = process.env.REDIS_HOST
const redisPort = process.env.REDIS_PORT ?? '6379'
const redisUrl = process.env.REDIS_URL ?? (redisHost ? `redis://${redisHost}:${redisPort}` : 'redis://127.0.0.1:6379')
export const redis = new Redis(redisUrl)
const pub = redis.duplicate()
const sub = redis.duplicate()
for (const connection of [redis, pub, sub]) {
  connection.on('error', error => app.log.warn({ code: (error as NodeJS.ErrnoException).code }, 'Redis connection unavailable'))
}
export const io = new Server(app.server, {
  adapter: createAdapter(pub, sub),
  cors: { origin: [...origins] },
  allowRequest: (req, done) => {
    const origin = req.headers.origin
    const accepted = !origin || origins.has(origin) || parseUrl(origin).host === req.headers.host ||
      process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(parseUrl(origin).hostname ?? '')
    done(null, accepted)
  },
})
export const uuid = z.uuid()
export const phone = z.string().regex(/^\+91[6-9]\d{9}$/)
export const date = z.iso.datetime({ offset: true })
export const text = (max: number) => z.string().trim().min(1).max(max)
type User = { id: string; name: string; discoverable: boolean; role: string }
export class Problem extends Error {
  readonly statusCode: number
  constructor(statusCode: number, message: string) {
    super(message)
    this.statusCode = statusCode
  }
}
export function demand<T>(value: T, code: number, message: string): asserts value {
  if (!value) throw new Problem(code, message)
}
export const digest = (s: string) => createHash('sha256').update(s).digest('hex')
export const mac = (key: string, s: string | Buffer) => createHmac('sha256', key).update(s).digest('hex')
export function equal(a: string, b: string) {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
export async function session(token: unknown): Promise<User | undefined> {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return
  const { rows } = await db.query('SELECT u.id,u.name,u.discoverable,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=$1 AND expires>now()', [digest(token)])
  return rows[0]
}
export async function user(req: FastifyRequest) {
  const account = await session(req.headers.authorization?.match(/^Bearer (.+)$/)?.[1])
  demand(account, 401, 'Sign in to continue')
  return account
}
export async function newSession(id: string) {
  const token = randomBytes(32).toString('hex')
  await db.query('INSERT INTO sessions(token_hash,user_id) VALUES($1,$2)', [digest(token), id])
  return token
}
io.use(async (socket, next) => {
  try {
    const account = await session(socket.handshake.auth.token)
    if (!account) return next(new Error('Sign in to continue'))
    socket.data.user = account.id
    next()
  } catch { next(new Error('Session unavailable')) }
})
io.on('connection', socket => socket.join(socket.data.user))
export async function limit(key: string, max: number, seconds: number) {
  const count = await redis.eval("local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]); end; return n", 1, key, seconds)
  demand(Number(count) <= max, 429, 'Too many attempts. Try again later.')
}
export async function transaction<T>(run: (tx: pg.PoolClient) => Promise<T>) {
  const tx = await db.connect()
  try {
    await tx.query('BEGIN')
    const result = await run(tx)
    await tx.query('COMMIT')
    return result
  } catch (error) {
    await tx.query('ROLLBACK')
    throw error
  } finally { tx.release() }
}
export const one = (rows: any[], message = 'Item unavailable') => {
  demand(rows[0], 404, message)
  return rows[0]
}
export function param(req: FastifyRequest, key = 'id') {
  return uuid.parse((req.params as Record<string, string>)[key])
}
export function push(ids: string[], event: string, payload: unknown) {
  if (ids.length) io.to(ids).emit(event, payload)
}
const livekitUrl = process.env.LIVEKIT_URL ?? 'ws://localhost:7880'
const livekitKey = process.env.LIVEKIT_API_KEY ?? 'devkey'
const livekitSecret = process.env.LIVEKIT_API_SECRET ?? 'secret'
const rooms = new RoomServiceClient(process.env.LIVEKIT_INTERNAL_URL ?? livekitUrl.replace(/^ws/, 'http'), livekitKey, livekitSecret)
export async function roomToken(account: User, room: string, capacity: number, publish: boolean, maxSeconds?: number) {
  try { await rooms.createRoom({ name: room, maxParticipants: capacity, emptyTimeout: 60, departureTimeout: 60 }) }
  catch (error) {
    if ((error as { code?: string }).code !== 'already_exists') throw error
  }
  const access = new AccessToken(livekitKey, livekitSecret, { identity: account.id, name: account.name, ttl: Math.min(90, maxSeconds ?? 90) })
  access.addGrant({ room, roomJoin: true, canPublish: publish, canSubscribe: true, canPublishData: false })
  return { url: livekitUrl, token: await access.toJwt() }
}
export async function closeRoom(room: string) {
  try { await rooms.deleteRoom(room) }
  catch (error) {
    if ((error as { code?: string }).code !== 'not_found') throw error
  }
}
export async function removeParticipant(room: string, identity: string) {
  try { await rooms.removeParticipant(room, identity) }
  catch (error) {
    if ((error as { code?: string }).code !== 'not_found') throw error
  }
}
export async function providerJson(url: string, init?: RequestInit): Promise<any> {
  const result = await fetch(url, { ...init, signal: AbortSignal.timeout(8000) })
  if (!result.ok) {
    app.log.warn({ provider: new URL(url).hostname, status: result.status }, 'Provider request failed')
    throw new Problem(502, 'Service temporarily unavailable')
  }
  return result.json()
}
app.setErrorHandler((error: any, req, reply) => {
  if (error instanceof z.ZodError) return reply.code(400).send({ error: error.issues.map(issue => issue.path.join('.') + ' ' + issue.message).join(', ') })
  if (error.code === '23505' || error.code === '23P01') return reply.code(409).send({ error: 'That action conflicts with an existing record' })
  if (error.code === '23503') return reply.code(404).send({ error: 'Related item unavailable' })
  const status = error.statusCode && error.statusCode < 500 ? error.statusCode : error instanceof Problem ? error.statusCode : 500
  if (status >= 500) req.log.error({ route: req.routeOptions.url, code: error.code, kind: error.name }, 'Request failed')
  return reply.code(status).send({ error: status >= 500 && !(error instanceof Problem) ? 'Something went wrong' : error.message })
})

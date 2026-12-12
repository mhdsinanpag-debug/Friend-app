import { app, closeRoom, db, redis } from './core.ts'
import './auth.ts'
import './social.ts'
import './billing.ts'
import './events.ts'

app.get('/v1/health', async () => {
  await Promise.all([db.query('SELECT 1'), redis.ping()])
  return { ok: true }
})
async function expireRooms() {
  const { rows } = await db.query(`SELECT 'booking-' || b.id AS room FROM bookings b JOIN slots s ON b.slot_id=s.id
    WHERE s.starts+interval '15 minutes' BETWEEN now()-interval '2 minutes' AND now()
    UNION ALL SELECT 'event-' || id FROM events WHERE online AND ends BETWEEN now()-interval '2 minutes' AND now()`)
  await Promise.all(rows.map(({ room }) => closeRoom(room).catch(() => app.log.warn('Expired media room could not be closed'))))
}
await Promise.all([db.query('SELECT 1'), redis.ping()])
await app.listen({ port: Number(process.env.PORT || 3001), host: process.env.API_HOST ?? '127.0.0.1' })
setInterval(() => void expireRooms().catch(() => app.log.warn('Media room expiry sweep failed')), 15000).unref()

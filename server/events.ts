import { z } from 'zod'
import { app, db, user, demand, one, date, text, param, roomToken, closeRoom, removeParticipant, transaction } from './core.ts'

app.get('/v1/celebrities/:id/slots', async req => {
  await user(req)
  return (await db.query(`SELECT s.id,s.starts FROM slots s JOIN products p ON p.celebrity_id=s.celebrity_id AND p.enabled
    WHERE s.celebrity_id=$1 AND s.starts>now() AND NOT EXISTS(SELECT 1 FROM bookings WHERE slot_id=s.id AND NOT cancelled)
    ORDER BY s.starts LIMIT 100`, [param(req)])).rows
})
app.post('/v1/slots', async req => {
  const account = await user(req)
  const { starts } = z.object({ starts: date }).parse(req.body)
  demand(account.role === 'celebrity', 403, 'Celebrity profile required')
  const time = new Date(starts)
  demand(time > new Date() && time.getTime() % 900000 === 0, 400, 'Choose a future time on a 15-minute boundary')
  return (await db.query('INSERT INTO slots(celebrity_id,starts) VALUES($1,$2) RETURNING id,starts', [account.id, starts])).rows[0]
})
app.get('/v1/bookings', async req => {
  const { id } = await user(req)
  return (await db.query(`SELECT b.id,b.cancelled,b.video,b.user_id,s.celebrity_id,s.starts,
    CASE WHEN b.user_id=$1 THEN c.name ELSE u.name END AS name
    FROM bookings b JOIN slots s ON s.id=b.slot_id JOIN users c ON c.id=s.celebrity_id JOIN users u ON u.id=b.user_id
    WHERE b.user_id=$1 OR s.celebrity_id=$1 ORDER BY s.starts DESC LIMIT 100`, [id])).rows
})
app.post('/v1/slots/:id/book', async req => {
  const { id } = await user(req)
  const slotId = param(req)
  const { video } = z.object({ video: z.boolean() }).parse(req.body)
  return transaction(async tx => {
    const { rows } = await tx.query('SELECT s.*,p.id AS product FROM slots s JOIN products p ON p.celebrity_id=s.celebrity_id AND p.enabled WHERE s.id=$1 AND s.starts>now() FOR UPDATE OF s', [slotId])
    const slot = one(rows, 'Slot unavailable')
    demand(slot.celebrity_id !== id, 400, 'Choose another profile')
    const { rows: [purchase] } = await tx.query(`SELECT provider,reference,CASE WHEN next_cycle<=now() THEN next_cycle ELSE starts END AS starts FROM purchases WHERE user_id=$1 AND product_id=$2
      AND active AND starts<=now() AND (CASE WHEN next_cycle>now() THEN next_cycle ELSE ends END)>=$3::timestamptz+interval '15 minutes' ORDER BY ends DESC LIMIT 1 FOR UPDATE`, [id, slot.product, slot.starts])
    demand(purchase, 403, 'An active subscription covering this slot is required')
    return (await tx.query('INSERT INTO bookings(slot_id,user_id,product_id,provider,purchase_reference,cycle_start,video) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id', [slotId, id, slot.product, purchase.provider, purchase.reference, purchase.starts, video])).rows[0]
  })
})
app.post('/v1/bookings/:id/cancel', async req => {
  const account = await user(req)
  const result = await db.query(`UPDATE bookings b SET cancelled=true FROM slots s WHERE s.id=b.slot_id AND b.id=$1 AND ($2=b.user_id OR $2=s.celebrity_id) AND s.starts>now()`, [param(req), account.id])
  demand(result.rowCount, 409, 'Only upcoming bookings can be cancelled')
  return { ok: true }
})
app.post('/v1/bookings/:id/join', async req => {
  const account = await user(req)
  const id = param(req)
  const { rows } = await db.query(`SELECT b.video,extract(epoch FROM (s.starts+interval '15 minutes'-now()))::int AS seconds
    FROM bookings b JOIN slots s ON s.id=b.slot_id
    JOIN purchases p ON p.provider=b.provider AND p.reference=b.purchase_reference
    WHERE b.id=$1 AND $2 IN(b.user_id,s.celebrity_id) AND NOT b.cancelled
    AND p.active AND p.ends>now() AND now()>=s.starts AND now()<s.starts+interval '15 minutes'`, [id, account.id])
  const booking = one(rows, 'Call is available during the booked time')
  return { ...await roomToken(account, 'booking-' + id, 2, true, Math.max(1, booking.seconds)), video: booking.video, seconds: booking.seconds }
})

const eventData = z.object({
  title: text(100), description: text(2000), organizer: text(100), online: z.boolean(),
  city: text(100).optional(), venue: text(200).optional(), lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(), capacity: z.number().int().min(1).max(100000), starts: date, ends: date,
}).refine(e => new Date(e.ends) > new Date(e.starts), 'End must follow start')
  .refine(e => e.online ? e.capacity <= 50 : !!e.city && !!e.venue && e.lat !== undefined && e.lng !== undefined,
    'Provide venue and coordinates for an in-person event, or limit online capacity to 50')
const eventFields = 'e.id,e.owner,e.title,e.description,e.organizer,e.online,e.city,e.venue,e.capacity,e.starts,e.ends,e.status,ST_Y(e.location::geometry) AS lat,ST_X(e.location::geometry) AS lng'
const center = 'ST_SetSRID(ST_MakePoint($2::float8,$1::float8),4326)::geography'
async function organizer(id: string) {
  const { rowCount } = await db.query("SELECT 1 FROM purchases WHERE user_id=$1 AND product_id='organizer' AND active AND starts<=now() AND ends>now()", [id])
  demand(rowCount, 403, 'Organizer subscription required')
}
app.get('/v1/events', async req => {
  const { id } = await user(req)
  const query = z.object({
    lat: z.coerce.number().min(-90).max(90).optional(), lng: z.coerce.number().min(-180).max(180).optional(),
    radius: z.enum(['5','25','50']).default('25'), mode: z.enum(['nearby','online','mine']).default('nearby'),
    city: text(100).optional(),
  }).parse(req.query)
  demand((query.lat === undefined) === (query.lng === undefined), 400, 'Provide both coordinates')
  return (await db.query(`SELECT ${eventFields}, r.user_id IS NOT NULL AS attending, ST_Distance(e.location,${center}) AS distance
    FROM events e LEFT JOIN rsvps r ON r.event_id=e.id AND r.user_id=$5
    WHERE CASE WHEN $6='mine' THEN e.owner=$5 ELSE e.status='published' AND e.ends>now() AND
      CASE WHEN $6='online' THEN e.online ELSE NOT e.online AND
        CASE WHEN $1::float8 IS NOT NULL THEN ST_DWithin(e.location,${center},$3) WHEN $4::text IS NOT NULL THEN lower(e.city)=lower($4) ELSE true END END END
    ORDER BY distance NULLS LAST,e.starts LIMIT 100`, [query.lat, query.lng, Number(query.radius) * 1000, query.city, id, query.mode])).rows
})
app.post('/v1/events', async req => {
  const { id } = await user(req)
  await organizer(id)
  const e = eventData.parse(req.body)
  demand(new Date(e.starts) > new Date(), 400, 'Choose a future start')
  return (await db.query(`INSERT INTO events(owner,title,description,organizer,online,city,venue,location,capacity,starts,ends)
    VALUES($1,$2,$3,$4,$5,$6,$7,CASE WHEN $5 THEN NULL ELSE ST_SetSRID(ST_MakePoint($8,$9),4326)::geography END,$10,$11,$12) RETURNING id`,
  [id, e.title, e.description, e.organizer, e.online, e.city, e.venue, e.lng, e.lat, e.capacity, e.starts, e.ends])).rows[0]
})
app.put('/v1/events/:id', async req => {
  const { id } = await user(req)
  const event = param(req)
  await organizer(id)
  const e = eventData.parse(req.body)
  await transaction(async tx => {
    const { rows } = await tx.query("SELECT capacity FROM events WHERE id=$1 AND owner=$2 AND status<>'cancelled' AND starts>now() FOR UPDATE", [event, id])
    one(rows, 'Event unavailable for editing')
    const { rows: [count] } = await tx.query('SELECT count(*)::int AS total FROM rsvps WHERE event_id=$1', [event])
    demand(e.capacity >= count.total && new Date(e.starts) > new Date(), 409, 'Keep existing RSVPs and choose a future start')
    await tx.query(`UPDATE events SET title=$2,description=$3,organizer=$4,online=$5,city=$6,venue=$7,
      location=CASE WHEN $5 THEN NULL ELSE ST_SetSRID(ST_MakePoint($8,$9),4326)::geography END,capacity=$10,starts=$11,ends=$12 WHERE id=$1`,
    [event, e.title, e.description, e.organizer, e.online, e.city, e.venue, e.lng, e.lat, e.capacity, e.starts, e.ends])
  })
  return { ok: true }
})
app.post('/v1/events/:id/publish', async req => {
  const { id } = await user(req)
  await organizer(id)
  const result = await db.query("UPDATE events SET status='published' WHERE id=$1 AND owner=$2 AND status='draft' AND starts>now()", [param(req), id])
  demand(result.rowCount, 409, 'Event is unavailable for publishing')
  return { ok: true }
})
app.post('/v1/events/:id/cancel', async req => {
  const { id } = await user(req)
  const event = param(req)
  const { rows } = await db.query("UPDATE events SET status='cancelled' WHERE id=$1 AND owner=$2 RETURNING online", [event, id])
  if (one(rows).online) await closeRoom('event-' + event)
  return { ok: true }
})
app.post('/v1/events/:id/rsvp', async req => {
  const { id } = await user(req)
  const event = param(req)
  return transaction(async tx => {
    const { rows } = await tx.query("SELECT capacity,owner FROM events WHERE id=$1 AND status='published' AND ends>now() FOR UPDATE", [event])
    const record = one(rows)
    demand(record.owner !== id, 400, 'You are hosting this event')
    const { rows: [count] } = await tx.query('SELECT count(*)::int AS total,coalesce(bool_or(user_id=$2),false) AS registered FROM rsvps WHERE event_id=$1', [event, id])
    if (count.registered) return { ok: true }
    demand(count.total < record.capacity, 409, 'This event is full')
    await tx.query('INSERT INTO rsvps VALUES($1,$2)', [event, id])
    return { ok: true }
  })
})
app.delete('/v1/events/:id/rsvp', async req => {
  const { id } = await user(req)
  const event = param(req)
  const { rows } = await db.query('DELETE FROM rsvps r USING events e WHERE e.id=r.event_id AND r.event_id=$1 AND r.user_id=$2 RETURNING e.online', [event, id])
  if (rows[0]?.online) await removeParticipant('event-' + event, id)
  return { ok: true }
})
app.post('/v1/events/:id/join', async req => {
  const account = await user(req)
  const id = param(req)
  const { rows } = await db.query(`SELECT e.owner,e.capacity,extract(epoch FROM (e.ends-now()))::int AS seconds FROM events e LEFT JOIN rsvps r
    ON r.event_id=e.id AND r.user_id=$2 WHERE e.id=$1 AND e.online AND e.status='published' AND now() BETWEEN e.starts AND e.ends
    AND (e.owner=$2 OR r.user_id IS NOT NULL)`, [id, account.id])
  const event = one(rows, 'Join during the event after reserving a place')
  const publish = event.owner === account.id
  return { ...await roomToken(account, 'event-' + id, event.capacity + 1, publish, Math.max(1, event.seconds)), publish, video: publish, seconds: event.seconds }
})

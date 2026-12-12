import assert from 'node:assert/strict'
import { once } from 'node:events'
import pg from 'pg'
import { io } from 'socket.io-client'

const root = process.env.TEST_API ?? 'http://127.0.0.1:3001'
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const sockets = []
async function api(path, options = {}) {
  const { token, method = 'GET', body, status = 200 } = options
  const response = await fetch(root + '/v1' + path, {
    method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await response.json()
  assert.equal(response.status, status, method + ' ' + path + ': ' + JSON.stringify(data))
  return data
}
const post = (token, path, body, status) => api(path, { token, method: 'POST', body, status })
const get = (token, path) => api(path, { token })
const patch = (token, path, body) => api(path, { token, method: 'PATCH', body })
const unique = String(Date.now()).slice(-7)
async function signIn(suffix, name) {
  const phone = '+918' + unique + suffix
  await post(undefined, '/auth/request', { phone })
  await post(undefined, '/auth/verify', { phone, code: '654321' }, 400)
  const auth = await post(undefined, '/auth/verify', { phone, code: '123456' })
  await patch(auth.token, '/me', { name, discoverable: true })
  return { ...auth, phone }
}
async function connect(token) {
  const socket = io(root, { auth: { token } })
  sockets.push(socket)
  await once(socket, 'connect', { signal: AbortSignal.timeout(6000) })
  return socket
}
function tokenGrant(session) {
  return JSON.parse(Buffer.from(session.token.split('.')[1], 'base64url')).video
}
try {
  await api('/health')
  const [alice, bob, celebrity] = await Promise.all([signIn('01', 'Alice'), signIn('02', 'Bob'), signIn('03', 'Asha')])
  const a = alice.token, b = bob.token, c = celebrity.token
  const socket = await connect(b)
  await patch(b, '/me', { name: 'Bob', discoverable: false })
  assert.equal((await get(a, '/friends/search?number=' + encodeURIComponent(bob.phone))).user, null)
  await patch(b, '/me', { name: 'Bob', discoverable: true })
  const match = (await get(a, '/friends/search?number=' + encodeURIComponent(bob.phone))).user
  assert.deepEqual(match, { id: bob.user.id, name: 'Bob' })
  await post(a, '/friends/' + bob.user.id)
  await post(b, '/friends/' + alice.user.id + '/accept')
  await post(a, '/friends/' + celebrity.user.id)
  await post(c, '/friends/' + alice.user.id + '/accept')
  const direct = await post(a, '/conversations', { peers: [bob.user.id] })
  assert.equal((await post(b, '/conversations', { peers: [alice.user.id] })).id, direct.id)
  const messageNotice = once(socket, 'message', { signal: AbortSignal.timeout(5000) })
  const sent = await post(a, '/conversations/' + direct.id + '/messages', { content: 'Hello from Friends' })
  assert.equal((await messageNotice)[0].conversation, direct.id)
  assert.equal((await get(b, '/conversations/' + direct.id + '/messages'))[0].id, sent.id)
  await api('/conversations/' + direct.id + '/messages', { token: c, status: 404 })
  const group = await post(a, '/conversations', { title: 'Weekend plans', peers: [bob.user.id, celebrity.user.id] })
  const ringing = once(socket, 'incoming', { signal: AbortSignal.timeout(5000) })
  const call = await post(a, '/conversations/' + group.id + '/calls', { video: true })
  assert.equal((await ringing)[0].id, call.id)
  assert.equal(tokenGrant(await post(a, '/calls/' + call.id + '/join')).canPublish, true)
  assert.equal(tokenGrant(await post(b, '/calls/' + call.id + '/join')).room, 'call-' + call.id)
  await post(c, '/calls/' + call.id + '/leave')
  const ended = once(socket, 'call-ended', { signal: AbortSignal.timeout(5000) })
  await post(a, '/calls/' + call.id + '/leave')
  assert.equal((await ended)[0].id, call.id)
  await post(b, '/reports', { message: sent.id, reason: 'Integration report' })
  await post(b, '/blocks/' + alice.user.id)
  await post(a, '/conversations/' + direct.id + '/messages', { content: 'blocked' }, 403)
  await post(a, '/conversations/' + group.id + '/calls', { video: false }, 403)

  // Grant synthetic entitlements directly in the local test database. Provider sandbox tests use separate credentials.
  const product = 'test-' + unique
  await pool.query("UPDATE users SET role='celebrity' WHERE id=$1", [celebrity.user.id])
  await pool.query("INSERT INTO products(id,celebrity_id,amount_paise) VALUES($1,$2,19900)", [product, celebrity.user.id])
  await pool.query("INSERT INTO products(id,amount_paise) VALUES('organizer',49900) ON CONFLICT DO NOTHING")
  for (const [owner, item, key] of [[alice.user.id, product, 'a'], [bob.user.id, product, 'b'], [alice.user.id, 'organizer', 'organizer']]) {
    await pool.query("INSERT INTO purchases(provider,reference,user_id,product_id,starts,ends,active) VALUES('play',$1,$2,$3,now()-interval '1 day',now()+interval '29 days',true)", ['test-' + unique + key, owner, item])
  }
  const start = new Date(Math.ceil((Date.now() + 60000) / 900000) * 900000)
  const slot = await post(c, '/slots', { starts: start.toISOString() })
  const second = await post(c, '/slots', { starts: new Date(start.getTime() + 900000).toISOString() })
  assert.equal((await get(a, '/celebrities/' + celebrity.user.id + '/slots')).length, 2)
  const results = await Promise.all([a, b].map(token => fetch(root + '/v1/slots/' + slot.id + '/book', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: '{"video":true}',
  })))
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409])
  const winner = results[0].ok ? a : b
  const booked = await results.find(response => response.ok).json()
  await post(winner, '/slots/' + second.id + '/book', { video: false }, 409)
  await post(winner, '/bookings/' + booked.id + '/cancel')
  await post(winner, '/slots/' + second.id + '/book', { video: false })
  const starts = new Date(Date.now() + 60000).toISOString(), ends = new Date(Date.now() + 3600000).toISOString()
  const base = { title: 'Friends meetup ' + unique, description: 'An integration event', organizer: 'Friends', starts, ends, capacity: 1 }
  const onsite = await post(a, '/events', { ...base, online: false, city: 'Kochi', venue: 'Marine Drive', lat: 9.9816, lng: 76.2742 })
  await post(a, '/events/' + onsite.id + '/publish')
  assert.ok((await get(b, '/events?city=Kochi')).some(event => event.id === onsite.id))
  assert.ok((await get(b, '/events?lat=9.98&lng=76.27&radius=5')).some(event => event.id === onsite.id))
  assert.ok(!(await get(b, '/events?lat=12&lng=77&radius=50')).some(event => event.id === onsite.id))
  const online = await post(a, '/events', { ...base, online: true })
  await post(a, '/events/' + online.id + '/publish')
  await post(b, '/events/' + online.id + '/rsvp')
  await post(c, '/events/' + online.id + '/rsvp', undefined, 409)
  await pool.query("UPDATE events SET starts=now()-interval '1 minute' WHERE id=$1", [online.id])
  const guest = await post(b, '/events/' + online.id + '/join')
  assert.equal(tokenGrant(guest).canPublish, false)
  assert.equal(tokenGrant(await post(a, '/events/' + online.id + '/join')).canPublish, true)
  await post(c, '/events/' + online.id + '/join', undefined, 404)
  await post(a, '/events/' + online.id + '/cancel')
  console.log('Passed OTP, privacy, friend requests, realtime chat, call grants, blocking, booking races, nearby search, RSVP capacity and event media permissions.')
} finally {
  for (const socket of sockets) socket.disconnect()
  await pool.end()
}

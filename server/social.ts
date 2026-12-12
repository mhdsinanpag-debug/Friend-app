import { z } from 'zod'
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app'
import { getMessaging } from 'firebase-admin/messaging'
import { app, db, user, uuid, phone, text, param, one, demand, transaction, limit, push, roomToken, closeRoom, removeParticipant } from './core.ts'

const blocked = 'EXISTS(SELECT 1 FROM blocks WHERE (owner=$1 AND target=$2) OR (owner=$2 AND target=$1))'
const pair = 'low=least($1::uuid,$2::uuid) AND high=greatest($1::uuid,$2::uuid)'
const conversationBlocked = 'EXISTS(SELECT 1 FROM members m JOIN blocks b ON (b.owner=$2 AND b.target=m.user_id) OR (b.target=$2 AND b.owner=m.user_id) WHERE m.conversation_id=$1)'
async function membership(id: string, account: string) {
  const { rows } = await db.query(`SELECT c.id,${conversationBlocked} AS blocked FROM conversations c JOIN members m ON c.id=m.conversation_id WHERE c.id=$1 AND m.user_id=$2`, [id, account])
  const group = one(rows, 'Conversation unavailable')
  demand(!group.blocked, 403, 'Conversation unavailable')
}
async function recipients(conversation: string) {
  const { rows } = await db.query('SELECT user_id FROM members WHERE conversation_id=$1', [conversation])
  return rows.map(row => row.user_id as string)
}
app.get('/v1/friends/search', async req => {
  const account = await user(req)
  await limit('friend-search:' + account.id, 15, 60)
  const { number } = z.object({ number: phone }).parse(req.query)
  const { rows } = await db.query('SELECT u.id,u.name FROM users u WHERE u.phone=$2 AND u.discoverable AND u.id<>$1 AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=$1 AND target=u.id) OR (owner=u.id AND target=$1))', [account.id, number])
  return { user: rows[0] ?? null }
})
app.get('/v1/friends', async req => {
  const { id } = await user(req)
  return (await db.query(`SELECT u.id,u.name,f.accepted,f.sender FROM friendships f
    JOIN users u ON u.id=CASE WHEN f.low=$1 THEN f.high ELSE f.low END
    WHERE $1 IN(f.low,f.high) AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=$1 AND target=u.id) OR (owner=u.id AND target=$1))
    ORDER BY f.accepted,u.name`, [id])).rows
})
app.post('/v1/friends/:id', async req => {
  const account = await user(req)
  const peer = param(req)
  demand(peer !== account.id, 400, 'Choose another account')
  const values = [account.id, peer]
  const { rows } = await db.query(`SELECT u.discoverable,${blocked} AS blocked FROM users u WHERE u.id=$2`, values)
  demand(rows[0]?.discoverable && !rows[0].blocked, 404, 'Account unavailable')
  await limit('friend-request:' + account.id, 30, 3600)
  await db.query('INSERT INTO friendships(low,high,sender) VALUES(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1) ON CONFLICT DO NOTHING', values)
  push([peer], 'changed', {})
  return { ok: true }
})
app.post('/v1/friends/:id/accept', async req => {
  const { id } = await user(req)
  const peer = param(req)
  const result = await db.query(`UPDATE friendships SET accepted=true WHERE ${pair} AND sender=$2 AND NOT ${blocked}`, [id, peer])
  demand(result.rowCount, 404, 'Friend request unavailable')
  push([peer], 'changed', {})
  return { ok: true }
})
app.delete('/v1/friends/:id', async req => {
  const { id } = await user(req)
  const peer = param(req)
  await db.query('DELETE FROM friendships WHERE ' + pair, [id, peer])
  push([peer], 'changed', {})
  return { ok: true }
})
app.get('/v1/blocks', async req => {
  const { id } = await user(req)
  return (await db.query('SELECT u.id,u.name FROM blocks b JOIN users u ON u.id=b.target WHERE b.owner=$1', [id])).rows
})
app.post('/v1/blocks/:id', async req => {
  const { id } = await user(req)
  const peer = param(req)
  demand(id !== peer, 400, 'Choose another account')
  const calls = await transaction(async tx => {
    await tx.query('INSERT INTO blocks VALUES($1,$2) ON CONFLICT DO NOTHING', [id, peer])
    await tx.query('DELETE FROM friendships WHERE ' + pair, [id, peer])
    return (await tx.query(`UPDATE call_members m SET status='left'
      WHERE m.user_id=$1 AND m.status IN('ringing','joined') AND EXISTS(
        SELECT 1 FROM call_members p WHERE p.call_id=m.call_id AND p.user_id=$2
      ) RETURNING call_id`, [id, peer])).rows
  })
  for (const call of calls) {
    await removeParticipant('call-' + call.call_id, id).catch(() => app.log.warn('Could not remove blocked call participant'))
    push([id], 'call-ended', { id: call.call_id })
  }
  push([peer], 'changed', {})
  return { ok: true }
})
app.delete('/v1/blocks/:id', async req => {
  const { id } = await user(req)
  await db.query('DELETE FROM blocks WHERE owner=$1 AND target=$2', [id, param(req)])
  return { ok: true }
})
app.post('/v1/reports', async req => {
  const { id } = await user(req)
  const data = z.object({ target: uuid.optional(), message: uuid.optional(), reason: text(500) })
    .refine(value => value.target || value.message).parse(req.body)
  await limit('reports:' + id, 15, 3600)
  if (data.message) {
    const found = await db.query('SELECT 1 FROM messages a JOIN members m ON m.conversation_id=a.conversation_id WHERE a.id=$1 AND m.user_id=$2', [data.message, id])
    demand(found.rowCount, 404, 'Message unavailable')
  }
  await db.query('INSERT INTO reports(reporter,target,message_id,reason) VALUES($1,$2,$3,$4)', [id, data.target, data.message, data.reason])
  return { ok: true }
})
app.get('/v1/conversations', async req => {
  const { id } = await user(req)
  const { rows } = await db.query(`SELECT c.id,coalesce(c.title,string_agg(u.name, ', ' ORDER BY u.name)) AS title,
    array_agg(u.id ORDER BY u.name) AS peers, c.direct_key IS NOT NULL AS direct,
    last.content AS preview,last.created AS updated
    FROM conversations c JOIN members mine ON mine.conversation_id=c.id AND mine.user_id=$1
    JOIN members m ON m.conversation_id=c.id AND m.user_id<>$1 JOIN users u ON u.id=m.user_id
    LEFT JOIN LATERAL (SELECT content,created FROM messages WHERE conversation_id=c.id ORDER BY created DESC,id DESC LIMIT 1) last ON true
    WHERE NOT EXISTS(SELECT 1 FROM members cm JOIN blocks b ON (b.owner=$1 AND b.target=cm.user_id) OR (b.target=$1 AND b.owner=cm.user_id) WHERE cm.conversation_id=c.id)
    GROUP BY c.id,last.content,last.created ORDER BY last.created DESC NULLS LAST,c.id`, [id])
  return rows
})
app.post('/v1/conversations', async req => {
  const { id } = await user(req)
  const data = z.object({ peers: z.array(uuid).min(1).max(100), title: text(80).optional() }).parse(req.body)
  const peers = [...new Set(data.peers)].filter(peer => peer !== id)
  demand(peers.length, 400, 'Choose at least one friend')
  if (peers.length > 1) demand(data.title, 400, 'Enter a group name')
  const ids = [id, ...peers]
  const { rows } = await db.query(`SELECT
    (SELECT count(*)::int FROM friendships f WHERE accepted AND ((low=$1 AND high=ANY($2::uuid[])) OR (high=$1 AND low=ANY($2::uuid[])))) = $3 AS friends,
    EXISTS(SELECT 1 FROM blocks WHERE owner=ANY($4::uuid[]) AND target=ANY($4::uuid[])) AS blocked`, [id, peers, peers.length, ids])
  demand(rows[0].friends && !rows[0].blocked, 403, 'Choose accepted friends who can contact one another')
  const direct = peers.length === 1 ? ids.slice().sort().join(':') : null
  const group = await transaction(async tx => {
    const { rows: [record] } = await tx.query('INSERT INTO conversations(title,direct_key) VALUES($1,$2) ON CONFLICT(direct_key) DO UPDATE SET direct_key=EXCLUDED.direct_key RETURNING id', [direct ? null : data.title, direct])
    await tx.query('INSERT INTO members SELECT $1,unnest($2::uuid[]) ON CONFLICT DO NOTHING', [record.id, ids])
    return record
  })
  push(ids, 'changed', {})
  return group
})
app.get('/v1/conversations/:id/messages', async req => {
  const { id } = await user(req)
  const conversation = param(req)
  const cursor = z.object({ before: uuid.optional() }).parse(req.query)
  await membership(conversation, id)
  return (await db.query(`SELECT m.id,m.author,u.name,m.content,m.created FROM messages m JOIN users u ON u.id=m.author
    WHERE m.conversation_id=$1 AND ($2::uuid IS NULL OR (m.created,m.id)<(SELECT created,id FROM messages WHERE id=$2 AND conversation_id=$1))
    ORDER BY m.created DESC,m.id DESC LIMIT 50`, [conversation, cursor.before])).rows.reverse()
})
app.post('/v1/conversations/:id/messages', async req => {
  const account = await user(req)
  const conversation = param(req)
  await limit('message:' + account.id, 120, 60)
  await membership(conversation, account.id)
  const { content } = z.object({ content: text(4000) }).parse(req.body)
  const { rows } = await db.query(`INSERT INTO messages(conversation_id,author,content)
    SELECT $1,$2,$3 WHERE NOT ${conversationBlocked} RETURNING id,author,content,created`, [conversation, account.id, content])
  demand(rows.length, 403, 'Conversation unavailable')
  push(await recipients(conversation), 'message', { conversation })
  return { ...rows[0], name: account.name }
})
app.put('/v1/devices', async req => {
  const { id } = await user(req)
  const { token } = z.object({ token: text(4096) }).parse(req.body)
  await db.query('INSERT INTO devices(token,user_id) VALUES($1,$2) ON CONFLICT(token) DO UPDATE SET user_id=EXCLUDED.user_id', [token, id])
  return { ok: true }
})
async function notifyCall(ids: string[], call: { id: string; video: boolean }, name: string) {
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.FIREBASE_PROJECT_ID) return
  if (!getApps().length) initializeApp({ credential: applicationDefault(), projectId: process.env.FIREBASE_PROJECT_ID })
  const { rows } = await db.query('SELECT token FROM devices WHERE user_id=ANY($1::uuid[])', [ids])
  const messaging = getMessaging()
  for (let start = 0; start < rows.length; start += 500) {
    const tokens = rows.slice(start, start + 500).map(row => row.token as string)
    const result = await messaging.sendEachForMulticast({
      tokens, data: { call: call.id, caller: name, video: String(call.video) },
      android: { priority: 'high', ttl: 45000 },
    })
    const invalid = tokens.filter((_, index) => result.responses[index].error?.code === 'messaging/registration-token-not-registered')
    if (invalid.length) await db.query('DELETE FROM devices WHERE token=ANY($1::text[])', [invalid])
  }
}
app.post('/v1/conversations/:id/calls', async req => {
  const account = await user(req)
  const conversation = param(req)
  const { video } = z.object({ video: z.boolean() }).parse(req.body)
  await membership(conversation, account.id)
  await limit('call-start:' + account.id, 15, 60)
  const ids = await recipients(conversation)
  const call = await transaction(async tx => {
    const { rows: [created] } = await tx.query('INSERT INTO calls(conversation_id,creator,video) VALUES($1,$2,$3) RETURNING id,video,expires', [conversation, account.id, video])
    await tx.query("INSERT INTO call_members SELECT $1,peer,CASE WHEN peer=$2 THEN 'joined' ELSE 'ringing' END FROM unnest($3::uuid[]) AS peer", [created.id, account.id, ids])
    return created
  })
  const others = ids.filter(id => id !== account.id)
  push(others, 'incoming', { ...call, name: account.name })
  void notifyCall(others, call, account.name).catch(() => app.log.warn('Incoming-call push failed'))
  return call
})
app.get('/v1/calls', async req => {
  const { id } = await user(req)
  return (await db.query(`SELECT c.id,c.video,c.expires,c.ended,u.name,
    CASE WHEN m.status='ringing' AND (c.expires<=now() OR c.ended) THEN 'missed' ELSE m.status END AS status
    FROM calls c JOIN call_members m ON m.call_id=c.id JOIN users u ON u.id=c.creator
    WHERE m.user_id=$1 AND c.creator<>$1 AND NOT EXISTS(
      SELECT 1 FROM blocks b WHERE (b.owner=$1 AND b.target=c.creator) OR (b.target=$1 AND b.owner=c.creator)
    ) ORDER BY c.expires DESC LIMIT 30`, [id])).rows
})
app.post('/v1/calls/:id/join', async req => {
  const account = await user(req)
  const id = param(req)
  const call = await transaction(async tx => {
    const { rows } = await tx.query('SELECT c.id,c.video,c.conversation_id,c.ended,c.expires,m.status FROM calls c JOIN call_members m ON m.call_id=c.id WHERE c.id=$1 AND m.user_id=$2 FOR UPDATE OF c', [id, account.id])
    const record = one(rows, 'Call unavailable')
    const blockedGroup = await tx.query(`SELECT ${conversationBlocked} AS blocked`, [record.conversation_id, account.id])
    demand(!blockedGroup.rows[0].blocked, 403, 'Call unavailable')
    demand(!record.ended && (record.status === 'joined' || record.status === 'ringing' && record.expires > new Date()), 410, 'This call has ended')
    if (record.status === 'ringing') {
      const { rows: [count] } = await tx.query("SELECT count(*)::int AS total FROM call_members WHERE call_id=$1 AND status='joined'", [id])
      demand(count.total < 12, 409, 'This call is full')
      await tx.query("UPDATE call_members SET status='joined' WHERE call_id=$1 AND user_id=$2", [id, account.id])
    }
    return record
  })
  return { ...await roomToken(account, 'call-' + id, 12, true), video: call.video }
})
app.post('/v1/calls/:id/leave', async req => {
  const account = await user(req)
  const id = param(req)
  const result = await transaction(async tx => {
    const { rows } = await tx.query('SELECT c.creator,c.conversation_id,m.status FROM calls c JOIN call_members m ON m.call_id=c.id WHERE c.id=$1 AND m.user_id=$2 FOR UPDATE OF c', [id, account.id])
    const call = one(rows)
    const host = call.creator === account.id
    await tx.query("UPDATE call_members SET status=CASE WHEN status='ringing' THEN 'declined' ELSE 'left' END WHERE call_id=$1 AND user_id=$2 AND status IN('ringing','joined')", [id, account.id])
    if (host) await tx.query('UPDATE calls SET ended=true WHERE id=$1', [id])
    return { ...call, host }
  })
  if (result.host) {
    push(await recipients(result.conversation_id), 'call-ended', { id })
    await closeRoom('call-' + id)
  } else if (result.status === 'joined') {
    await removeParticipant('call-' + id, account.id)
  }
  return { ok: true }
})

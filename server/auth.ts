import { applicationDefault, initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { randomInt } from 'node:crypto'
import { z } from 'zod'
import { app, db, redis, phone, text, limit, demand, mac, newSession, user, digest } from './core.ts'

const dev = process.env.NODE_ENV !== 'production' && process.env.DEV_OTP === 'true'
const projectId = process.env.FIREBASE_PROJECT_ID
const firebaseMode = process.env.AUTH_PROVIDER === 'firebase'
if (firebaseMode && !projectId) throw new Error('Set FIREBASE_PROJECT_ID for Firebase authentication')
const firebase = firebaseMode ? getAuth(initializeApp({ credential: applicationDefault(), projectId }, 'friends-auth')) : undefined
const secret = process.env.OTP_SECRET
demand(firebaseMode || secret && secret.length >= 24, 500, 'Set an OTP_SECRET of at least 24 characters')
const secretKey = secret ?? ''
if (!firebaseMode && !dev && (!process.env.MSG91_AUTH_KEY || !process.env.MSG91_TEMPLATE_ID)) throw new Error('Set MSG91 credentials or explicitly enable development OTP')
if (firebase) app.post('/v1/auth/firebase', async req => {
  const { idToken } = z.object({ idToken: text(8192) }).parse(req.body)
  await limit('firebase-auth:' + req.ip, 30, 60)
  const identity = await firebase.verifyIdToken(idToken, true).catch(() => undefined)
  const number = phone.safeParse(identity?.phone_number)
  demand(identity?.firebase.sign_in_provider === 'phone' && number.success &&
    identity.auth_time >= Math.floor(Date.now() / 1000) - 300, 401, 'Sign in with a verified mobile number')
  return signIn(number.data)
})
else {
  app.post('/v1/auth/request', async req => {
    const { phone: number } = z.object({ phone }).parse(req.body)
    const key = mac(secretKey, number)
    await limit('otp-ip:' + req.ip, 12, 900)
    await limit('otp-number:' + key, 3, 600)
    const code = dev ? '123456' : String(randomInt(100000, 1000000))
    const stored = mac(secretKey, number + ':' + code)
    if (!dev) {
      const result = await fetch('https://control.msg91.com/api/v5/otp', {
        method: 'POST', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json', authkey: process.env.MSG91_AUTH_KEY! },
        body: JSON.stringify({ template_id: process.env.MSG91_TEMPLATE_ID, mobile: number.slice(1), otp: code, otp_expiry: 5 }),
      })
      const resultBody = await result.json()
      demand(result.ok && resultBody.type === 'success', 502, 'SMS delivery unavailable')
    }
    await redis.set('otp:' + key, stored, 'EX', 300)
    return { sent: true }
  })
  app.post('/v1/auth/verify', async req => {
    const { phone: number, code } = z.object({ phone, code: z.string().regex(/^\d{6}$/) }).parse(req.body)
    const key = mac(secretKey, number)
    await limit('otp-check-ip:' + req.ip, 30, 900)
    await limit('otp-check:' + key, 6, 300)
    const valid = await redis.eval("if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end; return redis.call('DEL',KEYS[1])", 1, 'otp:' + key, mac(secretKey, number + ':' + code))
    demand(valid === 1, 400, 'Incorrect or expired code')
    return signIn(number)
  })
}
async function signIn(number: string) {
  const { rows: [account] } = await db.query(
    "INSERT INTO users(phone,role) VALUES($1,$2) ON CONFLICT(phone) DO UPDATE SET phone=EXCLUDED.phone RETURNING id,name,discoverable,role",
    [number, number === process.env.ADMIN_PHONE ? 'admin' : 'member'],
  )
  return { token: await newSession(account.id), user: account }
}
app.get('/v1/me', user)
app.patch('/v1/me', async req => {
  const account = await user(req)
  const { name, discoverable } = z.object({ name: text(60), discoverable: z.boolean() }).parse(req.body)
  const { rows } = await db.query('UPDATE users SET name=$1,discoverable=$2 WHERE id=$3 RETURNING id,name,discoverable,role', [name, discoverable, account.id])
  return rows[0]
})
app.post('/v1/logout', async req => {
  const account = await user(req)
  const { device } = z.object({ device: z.string().optional() }).parse(req.body ?? {})
  if (device) await db.query('DELETE FROM devices WHERE token=$1 AND user_id=$2', [device, account.id])
  await db.query('DELETE FROM sessions WHERE token_hash=$1', [digest(req.headers.authorization!.slice(7))])
  return { ok: true }
})

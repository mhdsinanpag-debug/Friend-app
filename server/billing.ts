import { randomUUID } from 'node:crypto'
import { GoogleAuth, OAuth2Client } from 'google-auth-library'
import { z } from 'zod'
import { app, db, user, demand, one, text, param, uuid, transaction, mac, equal, providerJson } from './core.ts'

const productId = z.string().regex(/^[a-z0-9_-]{1,80}$/)
const item = (req: { params: unknown }) => productId.parse((req.params as { id: string }).id)
const razor = 'https://api.razorpay.com/v1'
const packageId = process.env.PLAY_PACKAGE ?? 'com.friends.app'
const playBase = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' + encodeURIComponent(packageId)
const google = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/androidpublisher'] })
const googleTokens = new OAuth2Client()
const pairLock = "SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2,0))"

app.get('/v1/products', async req => {
  const { id } = await user(req)
  return (await db.query(`SELECT p.id,p.celebrity_id,p.amount_paise,p.play_product,p.razorpay_plan IS NOT NULL AS web_available,
    coalesce(u.name,'Event organizer') AS name,
    EXISTS(SELECT 1 FROM purchases WHERE user_id=$1 AND product_id=p.id AND active AND starts<=now() AND ends>now()) AS subscribed
    FROM products p LEFT JOIN users u ON u.id=p.celebrity_id WHERE p.enabled ORDER BY p.celebrity_id NULLS FIRST,u.name`, [id])).rows
})
app.put('/v1/admin/products/:id', async req => {
  demand((await user(req)).role === 'admin', 403, 'Administrator access required')
  const id = item(req)
  const data = z.object({ celebrity: uuid.optional(), amount: z.number().int().positive(), razorpayPlan: text(100).optional(), playProduct: text(100).optional(), enabled: z.boolean().default(true) }).parse(req.body)
  demand((id === 'organizer') === !data.celebrity, 400, 'A celebrity is required for this product')
  await transaction(async tx => {
    if (data.celebrity) await tx.query("UPDATE users SET role='celebrity' WHERE id=$1 AND role='member'", [data.celebrity])
    const result = await tx.query(`INSERT INTO products(id,celebrity_id,amount_paise,razorpay_plan,play_product,enabled) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(id) DO UPDATE SET amount_paise=$3,razorpay_plan=$4,play_product=$5,enabled=$6
      WHERE products.celebrity_id IS NOT DISTINCT FROM EXCLUDED.celebrity_id`, [id, data.celebrity, data.amount, data.razorpayPlan, data.playProduct, data.enabled])
    demand(result.rowCount, 409, 'Product already belongs to another account')
  })
  return { ok: true }
})
app.get('/v1/admin/reports', async req => {
  demand((await user(req)).role === 'admin', 403, 'Administrator access required')
  return (await db.query('SELECT * FROM reports WHERE NOT resolved ORDER BY created LIMIT 100')).rows
})
app.post('/v1/admin/reports/:id/resolve', async req => {
  demand((await user(req)).role === 'admin', 403, 'Administrator access required')
  await db.query('UPDATE reports SET resolved=true WHERE id=$1', [param(req)])
  return { ok: true }
})
function razorHeaders() {
  const id = process.env.RAZORPAY_KEY_ID
  const secret = process.env.RAZORPAY_KEY_SECRET
  demand(id && secret, 503, 'Web checkout unavailable')
  return { Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'), 'Content-Type': 'application/json' }
}
app.post('/v1/products/:id/checkout', async req => {
  const account = await user(req)
  const product = item(req)
  const { platform } = z.object({ platform: z.enum(['razorpay', 'play']) }).parse(req.body)
  return transaction(async tx => {
    await tx.query(pairLock, [account.id, product])
    const { rows } = await tx.query('SELECT * FROM products WHERE id=$1 AND enabled', [product])
    const config = one(rows)
    demand(platform === 'play' ? config.play_product : config.razorpay_plan, 503, 'Checkout unavailable on this platform')
    const { rows: existing } = await tx.query(`SELECT provider,reference,active AND ends>now() AS subscribed FROM purchases
      WHERE user_id=$1 AND product_id=$2 AND (active AND ends>now() OR pending_until>now()) ORDER BY ends DESC NULLS LAST LIMIT 1`, [account.id, product])
    const pending = existing[0]
    demand(!pending?.subscribed, 409, 'This subscription is already active')
    demand(!pending || pending.provider === platform, 409, 'Checkout is already open on another platform')
    const reference = pending?.reference ?? (platform === 'play' ? 'intent-' + randomUUID() : (await providerJson(razor + '/subscriptions', {
      method: 'POST', headers: razorHeaders(), body: JSON.stringify({ plan_id: config.razorpay_plan, total_count: 120, customer_notify: 1, notes: { account: account.id, product } }),
    })).id)
    if (!pending) await tx.query("INSERT INTO purchases(provider,reference,user_id,product_id,pending_until) VALUES($1,$2,$3,$4,now()+interval '15 minutes')", [platform, reference, account.id, product])
    return platform === 'play' ? { productId: config.play_product, accountId: account.id } : { subscriptionId: reference, key: process.env.RAZORPAY_KEY_ID }
  })
})
app.register(async scope => {
  scope.removeContentTypeParser('application/json')
  scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))
  scope.post('/v1/webhooks/razorpay', async req => {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET
    const signature = req.headers['x-razorpay-signature']
    demand(secret && typeof signature === 'string' && equal(mac(secret, req.body as Buffer), signature), 401, 'Invalid webhook signature')
    const body = JSON.parse((req.body as Buffer).toString('utf8'))
    const refund = body.payload?.refund?.entity
    const payment = body.payload?.payment?.entity
    let event = body.payload?.subscription?.entity
    if (!event && refund && ['refund.processed', 'payment.refunded'].includes(body.event)) {
      const charged = payment ?? await providerJson(razor + '/payments/' + encodeURIComponent(refund.payment_id), { headers: razorHeaders() })
      let subscription = charged.subscription_id
      if (!subscription && charged.invoice_id) {
        const invoice = await providerJson(razor + '/invoices/' + encodeURIComponent(charged.invoice_id), { headers: razorHeaders() })
        subscription = invoice.subscription_id
      }
      if (!subscription) return { ok: true }
      event = await providerJson(razor + '/subscriptions/' + encodeURIComponent(subscription), { headers: razorHeaders() })
      if (refund.amount < charged.amount || charged.created_at < event.current_start) return { ok: true }
    }
    if (!event) return { ok: true }
    const eventId = String(req.headers['x-razorpay-event-id'] ?? mac(secret!, req.body as Buffer))
    const start = event.current_start ? new Date(event.current_start * 1000) : null
    const end = event.current_end ? new Date(event.current_end * 1000) : null
    const version = new Date(body.created_at * 1000)
    const active = !refund && !!start && !!end && ['active', 'cancelled', 'completed'].includes(event.status)
    await transaction(async tx => {
      const dedupe = await tx.query("INSERT INTO webhook_events VALUES('razorpay',$1) ON CONFLICT DO NOTHING", [eventId])
      if (!dedupe.rowCount) return
      await tx.query(`UPDATE purchases p SET starts=coalesce($2,p.starts),ends=coalesce($3,p.ends),active=$4,pending_until=NULL,provider_version=$5
        FROM products WHERE p.product_id=products.id AND products.razorpay_plan=$6 AND p.provider='razorpay' AND p.reference=$1
        AND (p.provider_version IS NULL OR p.provider_version<=$5)`, [event.id, start, end, active, version, event.plan_id])
    })
    return { ok: true }
  })
})
async function verifyPlay(token: string, expectedAccount?: string, revoked = false) {
  const client = await google.getClient()
  const endpoint = playBase + '/purchases/subscriptionsv2/tokens/' + encodeURIComponent(token)
  const { data } = await client.request<any>({ url: endpoint })
  const account = uuid.parse(data.externalAccountIdentifiers?.obfuscatedExternalAccountId)
  demand(!expectedAccount || expectedAccount === account, 403, 'Purchase belongs to another account')
  demand(data.lineItems?.length === 1, 400, 'Unsupported Play purchase')
  const line = data.lineItems[0]
  const { rows } = await db.query('SELECT id FROM products WHERE play_product=$1', [line.productId])
  const product = one(rows, 'Purchase product unavailable').id
  const ends = new Date(line.expiryTime)
  const starts = new Date(data.startTime)
  const active = !revoked && ends > new Date() && ['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD', 'SUBSCRIPTION_STATE_CANCELED'].includes(data.subscriptionState)
  if (active && data.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_PENDING') {
    await client.request({ url: playBase + '/purchases/subscriptions/' + encodeURIComponent(line.productId) + '/tokens/' + encodeURIComponent(token) + ':acknowledge', method: 'POST', data: {} })
  }
  await transaction(async tx => {
    await tx.query(pairLock, [account, product])
    await tx.query(`INSERT INTO purchases(provider,reference,user_id,product_id,starts,ends,active,revoked)
      VALUES('play',$1,$2,$3,$4,$5,$6,$7) ON CONFLICT(provider,reference) DO UPDATE
      SET ends=coalesce($5,purchases.ends), active=$6 AND NOT purchases.revoked, revoked=purchases.revoked OR $7,
      starts=CASE WHEN purchases.next_cycle<=now() THEN purchases.next_cycle ELSE coalesce(purchases.starts,$4) END,
      next_cycle=CASE WHEN purchases.ends<$5 THEN purchases.ends WHEN purchases.next_cycle>now() THEN purchases.next_cycle END`,
    [token, account, product, Number.isNaN(starts.getTime()) ? null : starts, Number.isNaN(ends.getTime()) ? null : ends, active, revoked])
    await tx.query("DELETE FROM purchases WHERE provider='play' AND reference LIKE 'intent-%' AND user_id=$1 AND product_id=$2", [account, product])
  })
  return { active }
}
app.post('/v1/play/verify', async req => {
  const { id } = await user(req)
  const { token } = z.object({ token: text(4096) }).parse(req.body)
  return verifyPlay(token, id)
})
app.post('/v1/webhooks/play', async req => {
  const audience = process.env.PLAY_PUSH_AUDIENCE
  const email = process.env.PLAY_PUSH_EMAIL
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
  demand(audience && email && token, 401, 'Invalid push identity')
  const identity = await googleTokens.verifyIdToken({ idToken: token!, audience })
  demand(identity.getPayload()?.email_verified && identity.getPayload()?.email === email, 401, 'Invalid push identity')
  const { message } = z.object({ message: z.object({ messageId: text(200), data: text(12000) }) }).parse(req.body)
  const event = JSON.parse(Buffer.from(message.data, 'base64').toString('utf8'))
  demand(event.packageName === packageId, 400, 'Unexpected application')
  const reference = event.subscriptionNotification?.purchaseToken ?? event.voidedPurchaseNotification?.purchaseToken
  if (!reference) return { ok: true }
  const seen = await db.query("SELECT 1 FROM webhook_events WHERE provider='play' AND event_id=$1", [message.messageId])
  if (!seen.rowCount) {
    await verifyPlay(reference, undefined, event.subscriptionNotification?.notificationType === 12 ||
      event.voidedPurchaseNotification?.refundType === 1)
    await db.query("INSERT INTO webhook_events VALUES('play',$1) ON CONFLICT DO NOTHING", [message.messageId])
  }
  return { ok: true }
})

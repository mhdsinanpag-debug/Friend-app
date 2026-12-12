import { useEffect, useState, type FormEvent } from 'react'
import { type Account, type Api, type Booking, type EventData, type EventRecord, type Media, type Product, type Slot, rupees, when } from './api.ts'
import { Avatar, Empty, Icon, Modal } from './ui.tsx'

type Run = (work: () => Promise<void>) => void
type OpenMedia = (media: Media, title: string) => void
let razorScript: Promise<void> | undefined
async function checkout(api: Api, product: Product, complete: () => void) {
  const { subscriptionId, key } = await api<{ subscriptionId: string; key: string }>('/products/' + product.id + '/checkout', 'POST', { platform: 'razorpay' })
  const gateway = window as Window & { Razorpay?: new (options: Record<string, unknown>) => { open: () => void } }
  if (!gateway.Razorpay) {
    razorScript ??= new Promise<void>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://checkout.razorpay.com/v1/checkout.js'
      script.onload = () => resolve()
      script.onerror = () => { razorScript = undefined; script.remove(); reject(new Error('Could not load checkout')) }
      document.head.append(script)
    })
    await razorScript
  }
  if (!gateway.Razorpay) throw new Error('Checkout unavailable')
  new gateway.Razorpay({ key, subscription_id: subscriptionId, name: 'Friends', description: product.name, handler: complete }).open()
}
export function Celebrities({ api, account, run, openMedia }: { api: Api; account: Account; run: Run; openMedia: OpenMedia }) {
  const [products, setProducts] = useState<Product[]>([])
  const [bookings, setBookings] = useState<Booking[]>([])
  const [profile, setProfile] = useState<Product>()
  const [slots, setSlots] = useState<Slot[]>([])
  const [video, setVideo] = useState(true)
  const [status, setStatus] = useState('')
  const load = async () => {
    const [plans, calls] = await Promise.all([api<Product[]>('/products'), api<Booking[]>('/bookings')])
    setProducts(plans)
    setBookings(calls)
  }
  useEffect(() => { run(load) }, [api])
  return <><div className="section-heading"><h1>Celebrity calls</h1><button onClick={() => run(load)}>Refresh</button></div>
    {status && <p role="status">{status}</p>}
    <div className="cards">{products.filter(product => product.celebrity_id).map(product => <article key={product.id}>
      <Avatar name={product.name} large/><h3>{product.name}</h3><p>{rupees(product.amount_paise)} / month · One 15-minute call</p>
      {product.subscribed ? <button className="primary" onClick={() => run(async () => {
        setSlots(await api<Slot[]>('/celebrities/' + product.celebrity_id + '/slots')); setProfile(product)
      })}>Choose a time</button> : <button className="primary" disabled={!product.web_available} onClick={() => run(() => checkout(api, product, () => {
        setStatus('Payment submitted. Refresh to check your subscription.'); run(load)
      }))}>Subscribe</button>}
    </article>)}</div>
    {!products.some(product => product.celebrity_id) && <Empty icon="star" title="No celebrity profiles available"/>}
    {account.role === 'celebrity' && <form className="panel actions" onSubmit={event => {
      event.preventDefault()
      const starts = String(new FormData(event.currentTarget).get('starts'))
      run(async () => { await api('/slots', 'POST', { starts: new Date(starts).toISOString() }); setStatus('Time published') })
    }}><label>Publish a 15-minute slot<input type="datetime-local" name="starts" step="900" required/></label><button className="primary">Publish</button></form>}
    <h2>My bookings</h2>
    <div className="list">{bookings.map(booking => <article className="row" key={booking.id}>
      <Avatar name={booking.name}/><div className="grow"><strong>{booking.name}</strong><p>{when(booking.starts)} · {booking.cancelled ? 'Cancelled' : booking.video ? 'Video' : 'Audio'}</p></div>
      {!booking.cancelled && new Date(booking.starts).getTime() > Date.now() && <button onClick={() => run(async () => { await api('/bookings/' + booking.id + '/cancel', 'POST'); await load() })}>Cancel</button>}
      {!booking.cancelled && Math.abs(Date.now() - new Date(booking.starts).getTime()) <= 900000 && <button className="primary" onClick={() => run(async () => openMedia(await api<Media>('/bookings/' + booking.id + '/join', 'POST'), booking.name))}>Join</button>}
    </article>)}</div>
    {!bookings.length && <p className="muted">Your booked calls will appear here.</p>}
    {profile && <Modal title={'Book ' + profile.name} close={() => setProfile(undefined)}>
      <label>Call type<select value={String(video)} onChange={event => setVideo(event.target.value === 'true')}><option value="true">Video</option><option value="false">Audio</option></select></label>
      {slots.length ? slots.map(slot => <div className="row" key={slot.id}><span className="grow">{when(slot.starts)}</span><button className="primary" onClick={() => run(async () => {
        await api('/slots/' + slot.id + '/book', 'POST', { video }); setProfile(undefined); await load()
      })}>Book</button></div>) : <p>No available times.</p>}
    </Modal>}
  </>
}

function localInput(value?: string) {
  if (!value) return undefined
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
function EventForm({ editing, submit }: { editing?: EventRecord; submit: (event: EventData) => void }) {
  const [online, setOnline] = useState(editing?.online ?? false)
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const get = (key: string) => String(data.get(key) ?? '')
    submit({
      title: get('title'), description: get('description'), organizer: get('organizer'), online,
      capacity: Number(get('capacity')), starts: new Date(get('starts')).toISOString(), ends: new Date(get('ends')).toISOString(),
      ...(online ? {} : { city: get('city'), venue: get('venue'), lat: Number(get('lat')), lng: Number(get('lng')) }),
    })
  }
  return <form onSubmit={save} className="form-grid">
    <label>Event name<input name="title" defaultValue={editing?.title} maxLength={100} required/></label>
    <label>Organizer<input name="organizer" defaultValue={editing?.organizer} maxLength={100} required/></label>
    <label className="wide">Description<textarea name="description" defaultValue={editing?.description} maxLength={2000} required/></label>
    <label>Format<select value={String(online)} onChange={e => setOnline(e.target.value === 'true')}><option value="false">In person</option><option value="true">Online</option></select></label>
    <label>Capacity<input type="number" name="capacity" min="1" max={online ? 50 : 100000} defaultValue={editing?.capacity ?? 30} required/></label>
    <label>Starts<input type="datetime-local" name="starts" defaultValue={localInput(editing?.starts)} required/></label>
    <label>Ends<input type="datetime-local" name="ends" defaultValue={localInput(editing?.ends)} required/></label>
    {!online && <>
      <label>City<input name="city" defaultValue={editing?.city} required/></label><label>Venue<input name="venue" defaultValue={editing?.venue} required/></label>
      <label>Latitude<input name="lat" type="number" step="any" min="-90" max="90" defaultValue={editing?.lat} required/></label>
      <label>Longitude<input name="lng" type="number" step="any" min="-180" max="180" defaultValue={editing?.lng} required/></label>
    </>}
    <button className="primary wide">{editing ? 'Save changes' : 'Save draft'}</button>
  </form>
}
export function Events({ api, account, run, openMedia }: { api: Api; account: Account; run: Run; openMedia: OpenMedia }) {
  const [mode, setMode] = useState('nearby')
  const [radius, setRadius] = useState('25')
  const [city, setCity] = useState('')
  const [location, setLocation] = useState<GeolocationCoordinates>()
  const [events, setEvents] = useState<EventRecord[]>([])
  const [product, setProduct] = useState<Product>()
  const [form, setForm] = useState<EventRecord | true>()
  const [status, setStatus] = useState('')
  const load = async () => {
    const query = new URLSearchParams({ mode, radius })
    if (mode === 'nearby' && location) { query.set('lat', String(location.latitude)); query.set('lng', String(location.longitude)) }
    if (mode === 'nearby' && !location && city.trim()) query.set('city', city.trim())
    const [records, products] = await Promise.all([api<EventRecord[]>('/events?' + query), api<Product[]>('/products')])
    setEvents(records); setProduct(products.find(entry => entry.id === 'organizer'))
  }
  useEffect(() => { run(load) }, [api, mode, radius, location])
  function locate() {
    if (!navigator.geolocation) { setStatus('Location unavailable. Search by city.'); return }
    navigator.geolocation.getCurrentPosition(result => { setLocation(result.coords); setStatus('') }, () => setStatus('Location unavailable. Search by city.'))
  }
  return <><div className="section-heading"><h1>Events</h1>{product?.subscribed && <button className="primary" onClick={() => setForm(true)}><Icon name="add"/> Create event</button>}</div>
    <div className="tabs">{[['nearby', 'Nearby'], ['online', 'Online'], ['mine', 'My events']].map(([value, label]) => <button className={mode === value ? 'selected' : ''} key={value} onClick={() => setMode(value)}>{label}</button>)}</div>
    {mode === 'nearby' && <form className="filter" onSubmit={event => { event.preventDefault(); if (location) setLocation(undefined); else run(load) }}>
      <label className="grow">City<input placeholder="Search by city" value={city} onChange={event => setCity(event.target.value)}/></label>
      <label>Radius<select value={radius} onChange={event => setRadius(event.target.value)}><option value="5">5 km</option><option value="25">25 km</option><option value="50">50 km</option></select></label>
      <button type="submit">Search</button><button type="button" onClick={locate}><Icon name="pin"/> Use location</button>
    </form>}
    {status && <p role="status">{status}</p>}
    {mode === 'mine' && product && !product.subscribed && <article className="panel row"><div className="grow"><h3>Organizer subscription</h3><p>{rupees(product.amount_paise)} / month</p></div><button className="primary" disabled={!product.web_available} onClick={() => run(() => checkout(api, product, () => { setStatus('Payment submitted. Refresh to check your subscription.'); run(load) }))}>Subscribe</button><button onClick={() => run(load)}>Refresh</button></article>}
    {!events.length && <Empty icon="calendar" title={mode === 'mine' ? 'No events yet' : 'No events found'}/>}
    <div className="cards">{events.map(event => <article key={event.id}>
      <span className="event-type"><Icon name={event.online ? 'video' : 'pin'}/>{event.online ? 'Online' : event.city}{event.distance != null && ' · ' + (event.distance / 1000).toFixed(1) + ' km'}</span>
      <h3>{event.title}</h3><p>{event.description}</p><p>{when(event.starts)} · {event.organizer}</p>
      {event.venue && <p><a href={'https://www.google.com/maps/search/?api=1&query=' + event.lat + ',' + event.lng} target="_blank" rel="noreferrer">{event.venue}</a></p>}
      <div className="actions">
        {event.owner === account.id && <span className="muted">{event.status}</span>}
        {event.owner === account.id && event.status !== 'cancelled' && new Date(event.starts) > new Date() && product?.subscribed && <button onClick={() => setForm(event)}>Edit</button>}
        {event.owner === account.id && event.status === 'draft' && product?.subscribed && <button className="primary" onClick={() => run(async () => { await api('/events/' + event.id + '/publish', 'POST'); await load() })}>Publish</button>}
        {event.owner === account.id && event.status !== 'cancelled' && <button onClick={() => run(async () => { if (confirm('Cancel this event?')) { await api('/events/' + event.id + '/cancel', 'POST'); await load() } })}>Cancel event</button>}
        {event.owner !== account.id && <button className="primary" onClick={() => run(async () => { await api('/events/' + event.id + '/rsvp', event.attending ? 'DELETE' : 'POST'); await load() })}>{event.attending ? 'Cancel RSVP' : 'RSVP for free'}</button>}
        {event.online && event.status === 'published' && (event.attending || event.owner === account.id) && <button onClick={() => run(async () => openMedia(await api<Media>('/events/' + event.id + '/join', 'POST'), event.title))}>Join</button>}
      </div>
    </article>)}</div>
    {form && <Modal title={form === true ? 'Create event' : 'Edit event'} close={() => setForm(undefined)}><EventForm editing={form === true ? undefined : form} submit={data => run(async () => {
      await api(form === true ? '/events' : '/events/' + form.id, form === true ? 'POST' : 'PUT', data)
      setForm(undefined); setMode('mine'); if (mode === 'mine') await load()
    })}/></Modal>}
  </>
}

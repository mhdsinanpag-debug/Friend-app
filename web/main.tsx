import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { io } from 'socket.io-client'
import { apiOrigin, backendMissing, createApi, indiaPhone, when, type Account, type Call, type Chat, type Friend, type Media, type Message } from './api.ts'
import { Avatar, Empty, Icon, MediaRoom, Modal } from './ui.tsx'
import { Celebrities, Events } from './special.tsx'
import './styles.css'

const browser = createApi()
const firebaseEnabled = Boolean(import.meta.env.VITE_FIREBASE_API_KEY)

const nav = [
  ['Chats', 'chat'], ['Friends', 'people'], ['Calls', 'phone'], ['Events', 'calendar'],
  ['Celebrity calls', 'star'], ['Settings', 'settings'],
] as const
type Page = typeof nav[number][0]

function Brand() { return <span className="brand"><span><Icon name="leaf"/></span>Friends</span> }
function Auth({ signedIn }: { signedIn: (token: string) => void }) {
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [requested, setRequested] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const captcha = useRef<HTMLDivElement>(null)
  const confirmation = useRef<import('@firebase/auth').ConfirmationResult>(null)
  async function requestCode() {
    if (firebaseEnabled && captcha.current) {
      const provider = await import('./phoneAuth.ts')
      confirmation.current = await provider.sendCode(indiaPhone(phone), captcha.current)
    } else await browser('/auth/request', 'POST', { phone: indiaPhone(phone) })
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    try {
      if (!requested) { await requestCode(); setRequested(true); return }
      const pending = confirmation.current
      const session = pending
        ? await (await import('./phoneAuth.ts')).verifyCode(pending, code, browser)
        : await browser<{ token: string }>('/auth/verify', 'POST', { phone: indiaPhone(phone), code })
      signedIn(session.token)
    } catch (problem) { setError((problem as Error).message) }
    finally { setBusy(false) }
  }
  return <main className="auth">
    <div className="auth-art"><Brand/><div className="art-orbit one"/><div className="art-orbit two"/><div className="art-orbit three"/>
      <div className="art-icon art-chat"><Icon name="chat"/></div><div className="art-icon art-video"><Icon name="video"/></div><div className="art-icon art-star"><Icon name="star"/></div>
      <div className="auth-copy"><h1>Good things<br/>happen together.</h1><p>Chat with friends, make a call, and find events nearby.</p></div>
    </div>
    <div className="auth-entry"><form onSubmit={submit}>
      <span className="auth-mobile-brand"><Brand/></span>
      <h2>{requested ? 'Check your messages' : 'Welcome to Friends'}</h2>
      <p>{requested ? 'Enter the six-digit code sent to ' + indiaPhone(phone) + '.' : 'Sign in or create an account with your mobile number.'}</p>
      {requested ? <label>Verification code<input value={code} onChange={event => setCode(event.target.value)} autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoFocus/></label> :
        <label>Mobile number<span className="phone-input"><span>IN +91</span><input type="tel" autoComplete="tel-national" inputMode="tel" placeholder="98765 43210" value={phone} onChange={event => setPhone(event.target.value)} required/></span></label>}
      {firebaseEnabled && <div ref={captcha}/>}
      {backendMissing && <p className="error" role="status">Sign-in will be available once the Friends server is connected.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary auth-submit" disabled={busy || backendMissing}>{busy ? 'Please wait…' : requested ? 'Verify and sign in' : 'Send verification code'}<Icon name="arrow"/></button>
      {requested && <div className="actions"><button type="button" disabled={busy} onClick={() => { setRequested(false); setCode(''); setError('') }}>Change number</button><button type="button" disabled={busy} onClick={() => {
        setError(''); setBusy(true); void requestCode().catch(error => setError(error.message)).finally(() => setBusy(false))
      }}>Resend code</button></div>}
    </form></div>
  </main>
}

function Workspace({ token, signOut }: { token: string; signOut: () => void }) {
  const api = useMemo(() => createApi(token), [token])
  const [me, setMe] = useState<Account>()
  const [page, setPage] = useState<Page>('Chats')
  const [friends, setFriends] = useState<Friend[]>([])
  const [chats, setChats] = useState<Chat[]>([])
  const [calls, setCalls] = useState<Call[]>([])
  const [selected, setSelected] = useState<string>()
  const [messages, setMessages] = useState<Message[]>([])
  const [draft, setDraft] = useState('')
  const [number, setNumber] = useState('')
  const [found, setFound] = useState<Pick<Account, 'id' | 'name'> | null>()
  const [blocks, setBlocks] = useState<Array<Pick<Account, 'id' | 'name'>>>([])
  const [group, setGroup] = useState(false)
  const [error, setError] = useState('')
  const [media, setMedia] = useState<{ credentials: Media; title: string; id?: string }>()
  const [incoming, setIncoming] = useState<Call>()
  const [report, setReport] = useState<{ target?: string; message?: string }>()
  const [mobileChat, setMobileChat] = useState(false)
  const [older, setOlder] = useState(false)
  const [notice, setNotice] = useState('')
  const active = chats.find(chat => chat.id === selected)
  const run = useCallback((work: () => Promise<void>) => { setError(''); void work().catch(problem => setError((problem as Error).message)) }, [])
  const refresh = useCallback(async () => {
    const [friends, chats, calls] = await Promise.all([api<Friend[]>('/friends'), api<Chat[]>('/conversations'), api<Call[]>('/calls')])
    setFriends(friends); setChats(chats); setCalls(calls)
    setIncoming(calls.find(call => call.status === 'ringing'))
    setSelected(current => chats.some(chat => chat.id === current) ? current : chats[0]?.id)
  }, [api])
  const loadMessages = useCallback(async (id: string) => {
    const history = await api<Message[]>('/conversations/' + id + '/messages')
    setMessages(current => {
      const joined = new Map([...current, ...history].map(message => [message.id, message]))
      return [...joined.values()].sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id))
    })
    if (history.length < 50) setOlder(false)
  }, [api])
  useEffect(() => {
    void api<Account>('/me').then(setMe).catch(problem => {
      if (problem.message === 'Sign in to continue') signOut(); else setError(problem.message)
    })
    run(refresh)
  }, [api, refresh, run, signOut])
  useEffect(() => {
    let current = true
    setMessages([]); setOlder(false)
    if (selected) run(async () => {
      const rows = await api<Message[]>('/conversations/' + selected + '/messages')
      if (current) { setMessages(rows); setOlder(rows.length === 50) }
    })
    return () => { current = false }
  }, [api, selected, run])
  useEffect(() => {
    const socket = io(apiOrigin || window.location.origin, { auth: { token }, transports: ["websocket", "polling"] })
    socket.on('connect', () => run(refresh))
    socket.on('changed', () => run(refresh))
    socket.on('message', ({ conversation }: { conversation: string }) => {
      run(refresh)
      if (selected === conversation) run(() => loadMessages(conversation))
    })
    socket.on('incoming', (call: Call) => { setIncoming({ ...call, status: 'ringing' }); run(refresh) })
    socket.on('call-ended', ({ id }: { id: string }) => {
      setIncoming(call => call?.id === id ? undefined : call)
      setMedia(call => call?.id === id ? undefined : call)
      run(refresh)
    })
    return () => { socket.disconnect() }
  }, [token, refresh, run, selected, loadMessages])
  useEffect(() => {
    if (!incoming) return
    const timer = setTimeout(() => { setIncoming(undefined); run(refresh) }, Math.max(1, new Date(incoming.expires).getTime() - Date.now()))
    return () => clearTimeout(timer)
  }, [incoming, refresh, run])
  useEffect(() => { if (page === 'Settings') run(async () => setBlocks(await api('/blocks'))) }, [api, page, run])
  function openChat(id: string) { setSelected(id); setPage('Chats'); setMobileChat(true) }
  async function createChat(peers: string[], title?: string) {
    const chat = await api<{ id: string }>('/conversations', 'POST', { peers, title })
    await refresh(); openChat(chat.id); setGroup(false)
  }
  async function join(call: Call, title: string) {
    const credentials = await api<Media>('/calls/' + call.id + '/join', 'POST')
    setIncoming(undefined); setMedia({ credentials, title, id: call.id })
  }
  function leave() {
    const id = media?.id
    setMedia(undefined)
    if (id) run(async () => { await api('/calls/' + id + '/leave', 'POST'); await refresh() })
  }
  function start(video: boolean) {
    if (!active) return
    run(async () => {
      const call = await api<Call>('/conversations/' + active.id + '/calls', 'POST', { video })
      try { await join(call, active.title) }
      catch (problem) { await api('/calls/' + call.id + '/leave', 'POST').catch(() => {}); throw problem }
    })
  }
  if (!me) return <main className="loading"><Brand/><p role={error ? 'alert' : 'status'}>{error || 'Loading your workspace…'}</p>{error && <button onClick={() => window.location.reload()}>Retry</button>}</main>
  return <div className="app-shell">
    <aside className="rail">
      <Brand/>
      <nav aria-label="Main navigation">{nav.map(([name, icon]) => <button key={name} className={page === name ? 'active' : ''} aria-current={page === name ? 'page' : undefined} onClick={() => { setPage(name); setMobileChat(false); setError('') }}><Icon name={icon}/><span>{name}</span></button>)}</nav>
      <div className="rail-profile"><Avatar name={me.name}/><span>{me.name}</span><button aria-label="Sign out" className="icon-button" onClick={() => run(async () => { await api('/logout', 'POST'); signOut() })}><Icon name="logout"/></button></div>
    </aside>
    <main className={'workspace ' + (page === 'Chats' ? 'chat-page' : 'content-page')}>
      {error && <div className="toast error" role="alert"><span>{error}</span><button className="icon-button" aria-label="Dismiss" onClick={() => setError('')}><Icon name="close"/></button></div>}
      {notice && <div className="toast" role="status"><span>{notice}</span><button className="icon-button" aria-label="Dismiss" onClick={() => setNotice('')}><Icon name="close"/></button></div>}
      {page === 'Chats' && <div className={'chat-layout ' + (mobileChat ? 'show-conversation' : '')}>
        <section className="chat-list"><div className="section-heading"><h1>Chats</h1><button aria-label="New group" className="icon-button filled" onClick={() => setGroup(true)}><Icon name="add"/></button></div>
          {chats.map(chat => <button className={'chat-preview ' + (chat.id === selected ? 'selected' : '')} key={chat.id} onClick={() => openChat(chat.id)}>
            <Avatar name={chat.title}/><span><strong>{chat.title}</strong><small>{chat.preview || 'Start a conversation'}</small></span></button>)}
          {!chats.length && <p className="muted">Start a chat from your friends list.</p>}
        </section>
        <section className="conversation">
          {active ? <><header className="conversation-heading">
            <button className="back-button" onClick={() => setMobileChat(false)}>Back</button><Avatar name={active.title}/><div className="grow"><h2>{active.title}</h2><small>{active.direct ? 'Direct conversation' : active.peers.length + 1 + ' members'}</small></div>
            <button className="icon-button" aria-label="Start audio call" onClick={() => start(false)}><Icon name="phone"/></button><button className="icon-button" aria-label="Start video call" onClick={() => start(true)}><Icon name="video"/></button>
          </header><div className="messages">
            {older && <button onClick={() => run(async () => {
              const previous = await api<Message[]>('/conversations/' + active.id + '/messages?before=' + messages[0].id)
              setMessages(current => [...previous.filter(message => !current.some(item => item.id === message.id)), ...current]); setOlder(previous.length === 50)
            })}>Load earlier messages</button>}
            {messages.map(message => <div key={message.id} className={'message ' + (message.author === me.id ? 'mine' : '')}>
              {message.author !== me.id && <small>{message.name}</small>}<p>{message.content}</p><div className="message-meta"><time dateTime={message.created}>{new Date(message.created).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
              {message.author !== me.id && <button onClick={() => setReport({ message: message.id })}>Report</button>}</div>
            </div>)}
            {!messages.length && <Empty icon="chat" title="Start the conversation"/>}
          </div><form className="composer" onSubmit={event => {
            event.preventDefault()
            const content = draft.trim()
            if (content) run(async () => {
              const message = await api<Message>('/conversations/' + active.id + '/messages', 'POST', { content })
              setDraft(current => current === draft ? '' : current)
              setMessages(current => current.some(item => item.id === message.id) ? current : [...current, message])
              await refresh()
            })
          }}><input aria-label="Message" placeholder="Write a message…" value={draft} onChange={event => setDraft(event.target.value)} maxLength={4000}/>
            <button className="primary icon-button" aria-label="Send" disabled={!draft.trim()}><Icon name="send"/></button></form></> :
            <Empty icon="chat" title="Your conversations">{<button className="primary" onClick={() => setPage('Friends')}>Find friends <Icon name="arrow"/></button>}</Empty>}
        </section>
      </div>}
      {page === 'Friends' && <>
        <div className="section-heading"><h1>Friends</h1><button onClick={() => setGroup(true)}><Icon name="add"/> New group</button></div>
        <form className="filter" onSubmit={event => { event.preventDefault(); run(async () => setFound((await api<{ user: typeof found }>('/friends/search?number=' + encodeURIComponent(indiaPhone(number)))).user)) }}>
          <label className="grow">Find by mobile number<input type="tel" placeholder="+91 98765 43210" value={number} onChange={event => { setNumber(event.target.value); setFound(undefined) }} required/></label><button className="primary">Search</button>
        </form>
        {found === null && <p>No discoverable account found for that number.</p>}
        {found && <div className="row panel"><Avatar name={found.name}/><strong className="grow">{found.name}</strong><button className="primary" onClick={() => run(async () => { await api('/friends/' + found.id, 'POST'); setFound(undefined); await refresh() })}>Add friend</button></div>}
        <h2>Your friends</h2>
        <div className="list">{friends.map(friend => <div key={friend.id} className="row"><Avatar name={friend.name}/><div className="grow"><strong>{friend.name}</strong>{!friend.accepted && <p>{friend.sender === me.id ? 'Request sent' : 'Friend request'}</p>}</div>
          {friend.accepted && <button className="primary" onClick={() => run(() => createChat([friend.id]))}>Message</button>}
          {!friend.accepted && friend.sender !== me.id && <button className="primary" onClick={() => run(async () => { await api('/friends/' + friend.id + '/accept', 'POST'); await refresh() })}>Accept</button>}
          {!friend.accepted && <button onClick={() => run(async () => { await api('/friends/' + friend.id, 'DELETE'); await refresh() })}>{friend.sender === me.id ? 'Withdraw' : 'Decline'}</button>}
          <button onClick={() => run(async () => { if (confirm('Block ' + friend.name + '?')) { await api('/blocks/' + friend.id, 'POST'); await refresh() } })}>Block</button>
          <button onClick={() => setReport({ target: friend.id })}>Report</button>
        </div>)}</div>
        {!friends.length && <Empty icon="people" title="No friends yet"/>}
      </>}
      {page === 'Calls' && <><div className="section-heading"><h1>Calls</h1><button onClick={() => run(refresh)}>Refresh</button></div>
        {!calls.length && <Empty icon="phone" title="No recent calls"/>}
        <div className="list">{calls.map(call => <div className="row" key={call.id}><Avatar name={call.name}/><div className="grow"><strong>{call.name}</strong><p>{call.video ? 'Video' : 'Audio'} · {call.status} · {when(call.expires)}</p></div>
          {call.status === 'ringing' && <button className="primary" onClick={() => run(() => join(call, call.name))}>Answer</button>}</div>)}</div></>}
      {page === 'Celebrity calls' && <Celebrities api={api} account={me} run={run} openMedia={(credentials, title) => setMedia({ credentials, title })}/>}
      {page === 'Events' && <Events api={api} account={me} run={run} openMedia={(credentials, title) => setMedia({ credentials, title })}/>}
      {page === 'Settings' && <><div className="section-heading"><h1>Settings</h1><button onClick={() => run(async () => { await api('/logout', 'POST'); signOut() })}><Icon name="logout"/> Sign out</button></div>
        <form className="panel settings" onSubmit={event => {
          event.preventDefault(); const data = new FormData(event.currentTarget)
          run(async () => { setMe(await api<Account>('/me', 'PATCH', { name: data.get('name'), discoverable: data.has('discoverable') })); setNotice('Profile saved') })
        }}><h2>Profile</h2><label>Display name<input name="name" defaultValue={me.name} maxLength={60} required/></label>
          <label className="checkbox"><input name="discoverable" type="checkbox" defaultChecked={me.discoverable}/> Let people find me by my mobile number</label><button className="primary">Save profile</button></form>
        <h2>Blocked accounts</h2>{blocks.length ? blocks.map(block => <div className="panel row" key={block.id}><span className="grow">{block.name}</span><button onClick={() => run(async () => { await api('/blocks/' + block.id, 'DELETE'); setBlocks(await api('/blocks')) })}>Unblock</button></div>) : <p className="muted">No blocked accounts.</p>}
      </>}
    </main>
    {group && <Modal title="New group" close={() => setGroup(false)}>
      <form className="settings" onSubmit={event => {
        event.preventDefault(); const data = new FormData(event.currentTarget)
        const peers = data.getAll('peer').map(String)
        run(async () => { if (peers.length < 2) throw new Error('Select at least two friends'); await createChat(peers, String(data.get('title'))) })
      }}><label>Group name<input name="title" required maxLength={80}/></label>
        {friends.filter(friend => friend.accepted).map(friend => <label className="checkbox" key={friend.id}><input name="peer" value={friend.id} type="checkbox"/>{friend.name}</label>)}
        {friends.filter(friend => friend.accepted).length < 2 && <p>Add two friends to create a group.</p>}
        <button className="primary" disabled={friends.filter(friend => friend.accepted).length < 2}>Create group</button></form>
    </Modal>}
    {report && <Modal title="Send a report" close={() => setReport(undefined)}><form className="settings" onSubmit={event => {
      event.preventDefault(); const reason = new FormData(event.currentTarget).get('reason')
      run(async () => { await api('/reports', 'POST', { ...report, reason }); setReport(undefined); setNotice('Report submitted') })
    }}><label>Reason<textarea name="reason" required maxLength={500}/></label><button className="primary">Send report</button></form></Modal>}
    {incoming && !media && <Modal title={'Incoming ' + (incoming.video ? 'video' : 'audio') + ' call'} close={() => {
      setIncoming(undefined); run(async () => { await api('/calls/' + incoming.id + '/leave', 'POST'); await refresh() })
    }}><div className="row"><Avatar name={incoming.name}/><strong>{incoming.name}</strong></div><div className="actions">
      <button onClick={() => { setIncoming(undefined); run(async () => { await api('/calls/' + incoming.id + '/leave', 'POST'); await refresh() }) }}>Decline</button>
      <button className="primary" onClick={() => run(() => join(incoming, incoming.name))}>Answer</button>
    </div></Modal>}
    {media && <MediaRoom media={media.credentials} title={media.title} onLeave={leave}/>}
  </div>
}
function App() {
  const [token, setToken] = useState(() => localStorage.getItem('friends_session') ?? '')
  const signOut = useCallback(() => { localStorage.removeItem('friends_session'); setToken('') }, [])
  return token ? <Workspace token={token} signOut={signOut}/> : <Auth signedIn={value => { localStorage.setItem('friends_session', value); setToken(value) }}/>
}
createRoot(document.getElementById('root')!).render(<App/>)

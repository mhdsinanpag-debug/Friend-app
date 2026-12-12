import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Room, RoomEvent, Track, type RemoteTrack } from 'livekit-client'
import type { Media } from './api.ts'

const paths: Record<string, string> = {
  leaf: 'M12 21v-8m0 3C5 16 3 11 3 5c5 0 9 3 9 8m0 2c0-6 4-10 9-10 0 6-3 11-9 11',
  chat: 'M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.4-3A7.5 7.5 0 1 1 20 11.5Z',
  people: 'M16 21v-3a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v3m20 0v-3a4 4 0 0 0-3-4M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm4-4a4 4 0 0 1 0 8',
  calendar: 'M5 5h14a2 2 0 0 1 2 2v13H3V7a2 2 0 0 1 2-2Zm2-2v4m10-4v4M3 10h18',
  star: 'm12 3 2.7 5.6 6.3.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.5l6.3-.9L12 3Z',
  phone: 'M4 3h4l2 5-3 2a12 12 0 0 0 7 7l2-3 5 2v4a2 2 0 0 1-2 2C10 21 3 14 2 5a2 2 0 0 1 2-2Z',
  video: 'M3 6h12v12H3zM15 10l6-4v12l-6-4',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2m0-14-2 2M7 17l-2 2',
  add: 'M12 5v14M5 12h14',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  send: 'M3 3l18 9-18 9 3-9-3-9Zm3 9h15',
  pin: 'M19 10c0 5-7 10-7 10S5 15 5 10a7 7 0 0 1 14 0Zm-7-2a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  logout: 'M10 4H4v16h6m4-12 4 4-4 4m-5-4h12',
  close: 'm6 6 12 12M18 6 6 18',
}
export function Icon({ name }: { name: string }) {
  return <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>
}
export function Avatar({ name, large = false }: { name: string; large?: boolean }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase()
  return <span aria-hidden className={'avatar ' + (large ? 'large' : '')}>{initials || '?'}</span>
}
export function Empty({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return <div className="empty"><span className="empty-icon"><Icon name={icon}/></span><h3>{title}</h3>{children}</div>
}
export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); close() }}><div className="modal-heading"><h2>{title}</h2><button className="icon-button" aria-label="Close" onClick={close}><Icon name="close"/></button></div>{children}</dialog>
}
export function MediaRoom({ media, title, onLeave }: { media: Media; title: string; onLeave: () => void }) {
  const [status, setStatus] = useState('Connecting…')
  const [mic, setMic] = useState(false)
  const [camera, setCamera] = useState(false)
  const [audioBlocked, setAudioBlocked] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const local = useRef<HTMLDivElement>(null)
  const connection = useRef<Room | null>(null)
  const leave = useRef(onLeave)
  leave.current = onLeave
  useEffect(() => {
    const room = new Room({ adaptiveStream: true, dynacast: true })
    connection.current = room
    let finished = false
    const attach = (track: RemoteTrack) => {
      const element = track.attach()
      container.current?.append(element)
    }
    room.on(RoomEvent.TrackSubscribed, attach)
      .on(RoomEvent.TrackUnsubscribed, track => track.detach().forEach(element => element.remove()))
      .on(RoomEvent.LocalTrackPublished, publication => {
        if (publication.source === Track.Source.Camera && publication.track) {
          const element = publication.track.attach()
          element.muted = true
          local.current?.append(element)
        }
      })
      .on(RoomEvent.LocalTrackUnpublished, publication => publication.track?.detach().forEach(element => element.remove()))
      .on(RoomEvent.Reconnecting, () => setStatus('Reconnecting…'))
      .on(RoomEvent.Reconnected, () => setStatus('Connected'))
      .on(RoomEvent.Disconnected, () => { if (!finished) setStatus('Disconnected') })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => setAudioBlocked(!room.canPlaybackAudio))
    void room.connect(media.url, media.token).then(async () => {
      if (finished) return
      setStatus('Connected')
      if (media.publish !== false) {
        await room.localParticipant.setMicrophoneEnabled(true).then(() => setMic(true)).catch(() => setStatus('Microphone permission unavailable'))
        if (!finished && media.video) await room.localParticipant.setCameraEnabled(true).then(() => setCamera(true)).catch(() => setStatus('Camera permission unavailable'))
      }
    }).catch(() => { if (!finished) setStatus('Could not connect to the call') })
    const timeout = media.seconds === undefined ? undefined : setTimeout(() => leave.current(), Math.max(1, media.seconds) * 1000)
    return () => { finished = true; clearTimeout(timeout); void room.disconnect(); connection.current = null }
  }, [media])
  return <Modal title={title} close={onLeave}><p role="status">{status}</p><div className="media-grid" ref={container}/><div className="local-video" ref={local}/>
    <div className="actions">
      {audioBlocked && <button onClick={() => void connection.current?.startAudio()}>Enable sound</button>}
      {media.publish !== false && <>
        <button onClick={() => void connection.current?.localParticipant.setMicrophoneEnabled(!mic).then(() => setMic(!mic)).catch(() => setStatus('Microphone permission unavailable'))}>{mic ? 'Mute' : 'Unmute'}</button>
        <button onClick={() => void connection.current?.localParticipant.setCameraEnabled(!camera).then(() => setCamera(!camera)).catch(() => setStatus('Camera permission unavailable'))}>{camera ? 'Turn camera off' : 'Turn camera on'}</button>
      </>}
      <button className="danger" onClick={onLeave}>Leave</button>
    </div></Modal>
}

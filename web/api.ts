export type Account = { id: string; name: string; discoverable: boolean; role: string }
export type Friend = { id: string; name: string; accepted: boolean; sender: string }
export type Chat = { id: string; title: string; peers: string[]; direct: boolean; preview?: string; updated?: string }
export type Message = { id: string; author: string; name: string; content: string; created: string }
export type Call = { id: string; video: boolean; name: string; expires: string; status: string; ended: boolean }
export type Media = { token: string; url: string; video: boolean; publish?: boolean; seconds?: number }
export type Product = { id: string; celebrity_id?: string; amount_paise: number; name: string; web_available: boolean; subscribed: boolean }
export type Slot = { id: string; starts: string }
export type Booking = Slot & { name: string; video: boolean; cancelled: boolean }
export type EventData = {
  title: string; description: string; organizer: string; online: boolean; city?: string; venue?: string
  lat?: number; lng?: number; capacity: number; starts: string; ends: string
}
export type EventRecord = EventData & { id: string; owner: string; status: string; attending: boolean; distance?: number }
export type Api = <T = unknown>(path: string, method?: string, body?: unknown) => Promise<T>
export const apiOrigin = (import.meta.env.VITE_API_ORIGIN ?? '').replace(/\/$/, '')
export const backendMissing = import.meta.env.VITE_VERCEL_FRONTEND === '1' && !apiOrigin
export function createApi(token?: string): Api {
  return async (path, method = 'GET', body) => {
    const response = await fetch(apiOrigin + '/v1' + path, {
      method, headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      }, body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Friends service is unavailable')
    const result = await response.json()
    if (!response.ok) throw new Error(result.error ?? 'Request failed')
    return result
  }
}
export const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
export const rupees = (paise: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(paise / 100)
export const indiaPhone = (input: string) => {
  const normalized = input.replace(/[\s()-]/g, '')
  return normalized.startsWith('+') ? normalized : '+91' + normalized
}

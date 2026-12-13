import { initializeApp } from '@firebase/app'
import { getAuth, inMemoryPersistence, RecaptchaVerifier, setPersistence, signInWithPhoneNumber, signOut, type ConfirmationResult } from '@firebase/auth'
import type { Api } from './api.ts'

const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID ?? 'friends-2d164'
const auth = getAuth(initializeApp({
  projectId,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? projectId + '.firebaseapp.com',
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
}))
const ready = setPersistence(auth, inMemoryPersistence)

export async function sendCode(number: string, container: HTMLElement) {
  if (!/^\+91[6-9]\d{9}$/.test(number)) throw new Error('Enter a valid Indian mobile number')
  await ready
  // Google retains the render state on the widget element after Firebase clears it.
  const widget = container.ownerDocument.createElement('div')
  container.appendChild(widget)
  try {
    const verifier = new RecaptchaVerifier(auth, widget, { size: 'invisible' })
    try {
      return await signInWithPhoneNumber(auth, number, verifier)
    } finally {
      verifier.clear()
    }
  } finally {
    widget.remove()
  }
}

export async function verifyCode(confirmation: ConfirmationResult, code: string, api: Api) {
  const { user } = await confirmation.confirm(code)
  try {
    return await api<{ token: string }>('/auth/firebase', 'POST', { idToken: await user.getIdToken() })
  } finally {
    await signOut(auth).catch(() => {})
  }
}

import { refreshAccessToken } from '@/shared/api/interceptors'
import { onAuthEvent } from '@/shared/lib/auth-channel'
import { storage } from '@/shared/lib/storage'
import { useAuthStore } from './store/auth-store'

/** Pages that work without a session; a sign-out elsewhere does not move the user off them. */
const PUBLIC_PATHS = ['/login', '/invite']

let started = false
let unsubscribe: () => void = () => undefined

/**
 * Start the web session once per page load:
 * 1. delete tokens older builds left in Web Storage;
 * 2. follow other tabs: sign-out signs this tab out, a renewed session lets a signed-out tab sign in;
 * 3. silent refresh from the HttpOnly cookie, so a reload keeps the user signed in.
 * `ready` turns true after step 3 whatever the result; layouts decide only then.
 */
export function startWebSession(): void {
  if (started || typeof window === 'undefined') return
  started = true
  storage.clearLegacyTokens()

  unsubscribe = onAuthEvent((event) => {
    const auth = useAuthStore.getState()
    if (event.type === 'logout') {
      if (!auth.accessToken) return
      auth.logout({ broadcast: false })
      if (!PUBLIC_PATHS.some((p) => window.location.pathname.startsWith(p))) window.location.replace('/login')
    } else if (!auth.accessToken) {
      void refreshAccessToken().catch(() => undefined)
    }
  })

  void refreshAccessToken()
    .catch(() => undefined) // No cookie or expired session: stay signed out.
    .finally(() => useAuthStore.getState().markReady())
}

/** For tests only. */
export function resetWebSessionForTests(): void {
  unsubscribe()
  started = false
}

/**
 * Cross-tab auth events. Carries facts only ("signed out", "session renewed"), never tokens:
 * each tab keeps its own access token in memory and gets it from the shared HttpOnly cookie.
 */
export type AuthEvent = { type: 'logout' } | { type: 'session' }

const CHANNEL = 'wms-auth'
let channel: BroadcastChannel | null | undefined

function getChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel
  channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL)
  return channel
}

export function postAuthEvent(event: AuthEvent): void {
  getChannel()?.postMessage(event)
}

/** BroadcastChannel never delivers a tab's own messages back to it. */
export function onAuthEvent(handler: (event: AuthEvent) => void): () => void {
  const ch = getChannel()
  if (!ch) return () => undefined
  const listener = (e: MessageEvent<AuthEvent>) => {
    if (e.data && (e.data.type === 'logout' || e.data.type === 'session')) handler(e.data)
  }
  ch.addEventListener('message', listener)
  return () => ch.removeEventListener('message', listener)
}

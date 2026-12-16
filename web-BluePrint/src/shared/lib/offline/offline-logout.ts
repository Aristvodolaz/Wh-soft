/** Auth logout calls this. The offline session registers the handler when it starts. */
let onLogout: (() => void) | null = null

export function registerOfflineLogout(handler: () => void): void {
  onLogout = handler
}

export function runOfflineLogout(): void {
  onLogout?.()
}

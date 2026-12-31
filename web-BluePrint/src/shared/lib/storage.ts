/** Keys from before R-02. Read only to delete them once. */
const LEGACY_KEYS = ['wms_access_token', 'wms_refresh_token', 'wms-auth'] as const

let accessToken: string | null = null

/**
 * The access token lives only in page memory; nothing secret is written to localStorage or sessionStorage.
 * The refresh token is an HttpOnly cookie on /api/v1/auth that scripts cannot read (R-02).
 * A reload loses the access token; the session bootstrap gets a new one by a silent refresh.
 */
export const storage = {
  getAccessToken: (): string | null => accessToken,
  setAccessToken: (token: string | null) => {
    accessToken = token
  },
  clearTokens: () => {
    accessToken = null
  },
  /** Remove tokens that older builds stored in Web Storage. Safe to call more than once. */
  clearLegacyTokens: () => {
    if (typeof window === 'undefined') return
    for (const key of LEGACY_KEYS) {
      try {
        window.localStorage.removeItem(key)
        window.sessionStorage.removeItem(key)
      } catch {
        // Storage can be blocked (privacy mode); nothing to clean then.
      }
    }
  },
}

import axios from 'axios'
import { env } from '@/shared/config/env'

/**
 * X-Client: web asks the API for the cookie session (refresh token as an HttpOnly cookie, R-02).
 * withCredentials lets the browser store that cookie on login and send it to /auth/logout.
 * The cookie's Path is /api/v1/auth, so business requests never carry it.
 */
export const apiClient = axios.create({
  baseURL: env.apiUrl,
  headers: {
    'Content-Type': 'application/json',
    'X-Client': 'web',
  },
  withCredentials: true,
  timeout: 15000,
})

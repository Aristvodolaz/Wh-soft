import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Request, Response } from 'express';
import { parseCorsOrigins } from '../../../bootstrap';

/**
 * Web session (R-02): the refresh token lives in an HttpOnly cookie, the access token only in page memory.
 * Android and the mobile PIN flow keep the Bearer scheme: they send no X-Client header and have no cookie jar.
 */
export const REFRESH_COOKIE = 'wms_refresh';
/** Global prefix 'api' + URI version 'v1' + controller 'auth'. The cookie never reaches business routes. */
export const REFRESH_COOKIE_PATH = '/api/v1/auth';
/** Not secret: when the refresh cookie was last replaced. The page reads it to wait for an answer still on its way. */
export const REFRESH_MARK_COOKIE = 'wms_refresh_at';
export const WEB_CLIENT_HEADER = 'x-client';

export function isWebClient(req: Request): boolean {
  return req.headers[WEB_CLIENT_HEADER] === 'web';
}

/** Read one cookie from the raw header; avoids a cookie-parser dependency for a single value. */
export function readRefreshCookie(req: Request): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === REFRESH_COOKIE) {
      const value = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(value) || null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function cookieOptions() {
  const production = process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production';
  // Strict is enough: the web app calls the API from its own page (same site); /invite does not use the cookie.
  return {
    httpOnly: true,
    secure: production,
    sameSite: 'strict' as const,
    path: REFRESH_COOKIE_PATH,
  };
}

/** Cookie lifetime follows the token's own exp claim, so it never outlives the refresh token. */
export function setRefreshCookie(res: Response, refreshToken: string): void {
  let maxAge: number | undefined;
  try {
    const payload = JSON.parse(
      Buffer.from(refreshToken.split('.')[1] ?? '', 'base64url').toString(),
    );
    if (typeof payload.exp === 'number') maxAge = Math.max(0, payload.exp * 1000 - Date.now());
  } catch {
    maxAge = undefined; // session cookie
  }
  const options = maxAge === undefined ? cookieOptions() : { ...cookieOptions(), maxAge };
  res.cookie(REFRESH_COOKIE, refreshToken, options);
  res.cookie(REFRESH_MARK_COOKIE, String(Date.now()), { ...options, httpOnly: false, path: '/' });
}

/** Express turns maxAge 0 into Max-Age=0 plus an Expires in the past. */
export function clearRefreshCookie(res: Response): void {
  res.cookie(REFRESH_COOKIE, '', { ...cookieOptions(), maxAge: 0 });
  res.cookie(REFRESH_MARK_COOKIE, '', { ...cookieOptions(), path: '/', maxAge: 0 });
}

function requestOrigin(req: Request): string | null {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin && origin !== 'null') return origin;
  const referer = req.headers.referer;
  if (typeof referer !== 'string' || !referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

/**
 * CSRF check for routes that authenticate by the refresh cookie (refresh, logout).
 * A request that carries the cookie must also carry X-Client: web (a custom header forces a CORS preflight)
 * and an Origin or Referer from APP_CORS_ORIGIN. Requests without the cookie (Android, Bearer) pass untouched.
 */
@Injectable()
export class WebSessionCsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (!readRefreshCookie(req)) return true;
    if (!isWebClient(req)) throw new ForbiddenException('Missing X-Client header');
    const origin = requestOrigin(req);
    const allowed = parseCorsOrigins(process.env.APP_CORS_ORIGIN);
    if (!origin || (allowed !== true && !allowed.includes(origin))) {
      throw new ForbiddenException('Origin not allowed');
    }
    return true;
  }
}

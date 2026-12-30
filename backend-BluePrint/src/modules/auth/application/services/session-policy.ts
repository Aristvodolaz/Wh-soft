import { createHash } from 'crypto';

/** Parallel refresh of the same token is not reuse inside this window. */
export const REFRESH_RACE_GRACE_MS = 5_000;

export const MAX_FAILED_LOGINS = 5;
export const LOGIN_LOCK_MS = 15 * 60 * 1000;

/** Password, PIN and second-factor failures share one counter and one lock. */
export function isLoginLocked(user: { loginLockedUntil?: Date | null }): boolean {
  return (user.loginLockedUntil?.getTime() ?? 0) > Date.now();
}

export type RefreshDecision = 'accept' | 'race' | 'reuse' | 'closed';

export interface RefreshSessionSnapshot {
  refreshHash: string;
  previousRefreshHash: string | null;
  expiresAt: Date;
  rotatedAt: Date | null;
  revokedAt: Date | null;
}

/**
 * Sessions are per device. A new login does not revoke other sessions.
 * Rotation replaces only that session's refresh hash.
 * A second use of the current token inside REFRESH_RACE_GRACE_MS is a lost race:
 * it is rejected and the session stays. After the grace, or if the hash is older, the session is revoked.
 * Logout and deactivation reject the session on the next access or refresh; they do not wait for JWT expiry.
 * Tokens are SHA-256 of the full refresh string. bcrypt is not used because it ignores bytes after the first 72.
 */
export function decideRefresh(
  session: RefreshSessionSnapshot | null,
  presentedHash: string,
  nowMs: number,
): RefreshDecision {
  if (!session || session.revokedAt || session.expiresAt.getTime() <= nowMs) return 'closed';
  if (session.refreshHash === presentedHash) return 'accept';
  const rotatedAt = session.rotatedAt?.getTime();
  if (
    session.previousRefreshHash === presentedHash &&
    rotatedAt !== undefined &&
    nowMs - rotatedAt <= REFRESH_RACE_GRACE_MS
  ) {
    return 'race';
  }
  return 'reuse';
}

/** Hash the entire refresh token, including the signature. */
export function digestRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

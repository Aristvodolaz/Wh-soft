/** Socket.IO auth handshake, with the old query token still accepted. */
export function readSocketToken(handshake: {
  auth?: { token?: unknown };
  query?: { token?: unknown };
}): string | null {
  const auth = handshake.auth?.token;
  if (typeof auth === 'string' && auth.length > 0) return auth;
  const query = handshake.query?.token;
  if (typeof query === 'string' && query.length > 0) return query;
  return null;
}

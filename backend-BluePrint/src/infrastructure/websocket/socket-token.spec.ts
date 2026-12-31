import { readSocketToken } from './socket-token';

describe('readSocketToken', () => {
  it('reads the auth handshake and still accepts the old query token', () => {
    expect(readSocketToken({ auth: { token: 'new' }, query: { token: 'old' } })).toBe('new');
    expect(readSocketToken({ query: { token: 'old' } })).toBe('old');
    expect(readSocketToken({})).toBeNull();
  });
});

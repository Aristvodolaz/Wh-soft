import * as bcrypt from 'bcryptjs';
import { comparePassword, NO_PASSWORD_HASH, NO_PIN_HASH } from '../password-check';

describe('comparePassword', () => {
  it('answers parallel checks correctly and leaves the event loop free', async () => {
    const hash = bcrypt.hashSync('right', 10);
    await comparePassword('warm-up', hash);
    let longest = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 1);
    const started = performance.now();
    const answers = await Promise.all(
      Array.from({ length: 12 }, (_, i) => comparePassword(i % 3 ? 'wrong' : 'right', hash)),
    );
    const total = performance.now() - started;
    clearInterval(timer);
    expect(answers).toEqual(Array.from({ length: 12 }, (_, i) => i % 3 === 0));
    expect(longest).toBeLessThan(total / 2);
  });

  it('refuses a broken hash, and the stand-in hashes cost as much as the real ones', async () => {
    await expect(comparePassword('x', 'not-a-hash')).resolves.toBe(false);
    expect([bcrypt.getRounds(NO_PASSWORD_HASH), bcrypt.getRounds(NO_PIN_HASH)]).toEqual([12, 10]);
    await expect(comparePassword('x', NO_PIN_HASH)).resolves.toBe(false);
  });
});

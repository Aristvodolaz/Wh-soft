import { exchange, ExchangeRequest } from '../../../test/integration/exchange-client';
import { toRequests } from '../../../test/integration/test-1c-adapter';

const request: ExchangeRequest = { method: 'POST', path: 'orders', body: { number: 'N-1' } };
const answer = (status: number, body: object = {}) =>
  new Response(JSON.stringify(body), { status });

describe('exchange client of the test adapters', () => {
  const run = (...answers: (Response | Error)[]) => {
    const call = jest.fn(async () => {
      const next = answers.shift() as Response | Error;
      if (next instanceof Error) throw next;
      return next;
    });
    return exchange([request], {
      url: 'http://x',
      key: 'k',
      pauseMs: 0,
      fetch: call as unknown as typeof fetch,
    }).then((result) => ({ ...result, calls: call.mock.calls.length }));
  };

  it('repeats a lost connection, 429 and 5xx', async () => {
    expect(await run(new Error('reset'), answer(429), answer(503), answer(201))).toEqual({
      sent: 1,
      failed: [],
      calls: 4,
    });
  });

  it('repeats a clash with another change, but not a real conflict', async () => {
    const clash = (code: string) => new Response(JSON.stringify({ code }), { status: 409 });
    expect((await run(clash('CONCURRENT_CHANGE'), answer(200))).failed).toEqual([]);
    expect((await run(clash('CONFLICT'), answer(200))).failed).toMatchObject([
      { code: 'CONFLICT' },
    ]);
  });

  it('waits as long as a 429 asks: a shorter pause would use up the attempts within the same minute', async () => {
    const busy = new Response('{}', { status: 429, headers: { 'Retry-After': '1' } });
    const started = Date.now();
    expect(await run(busy, answer(201))).toMatchObject({ sent: 1, calls: 2 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
  });

  it('does not repeat a refusal and gives up after four attempts', async () => {
    expect(await run(answer(409, { code: 'CONFLICT', message: 'занят' }))).toEqual({
      sent: 0,
      failed: [{ request, status: 409, code: 'CONFLICT', message: 'занят' }],
      calls: 1,
    });
    expect(await run(answer(500), answer(500), answer(500), answer(500))).toMatchObject({
      failed: [{ status: 500 }],
      calls: 4,
    });
  });

  it('an unknown unit stops the file instead of being guessed', () => {
    const goods = { Артикул: 'A', Наименование: 'A', ЕдиницаИзмерения: 'бочка' };
    expect(() => toRequests({ Номенклатура: [goods] })).toThrow('бочка');
  });
});

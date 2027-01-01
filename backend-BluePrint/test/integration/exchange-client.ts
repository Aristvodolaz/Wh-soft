/** Sends requests to the exchange API in order. Shared by the adapters; an adapter only maps its own format. */
export interface ExchangeRequest {
  method: 'PUT' | 'POST';
  path: 'products' | 'orders';
  body: Record<string, unknown>;
}
export interface ExchangeFailure {
  request: ExchangeRequest;
  /** 0: no answer at all. */
  status: number;
  code: string;
  message: string;
}
export interface ExchangeOptions {
  /** https://<server>/api/v1/integration */
  url: string;
  key: string;
  attempts?: number;
  pauseMs?: number;
  fetch?: typeof fetch;
}

/**
 * 429, 5xx and a lost connection are repeated with a growing pause, or the one the server asks for in `Retry-After`
 * (a 429 names the end of its minute): the API is idempotent. Any other refusal
 * needs a correction, so the request goes to `failed` and the rest continues. Send `failed` again after it.
 */
export async function exchange(requests: ExchangeRequest[], options: ExchangeOptions) {
  const failed: ExchangeFailure[] = [];
  let sent = 0;
  for (const request of requests) {
    const failure = await send(request, options);
    if (failure) failed.push({ request, ...failure });
    else sent += 1;
  }
  return { sent, failed };
}

async function send(
  { method, path, body }: ExchangeRequest,
  { url, key, attempts = 4, pauseMs = 1000, fetch: call = fetch }: ExchangeOptions,
): Promise<Omit<ExchangeFailure, 'request'> | null> {
  let failure = { status: 0, code: 'NO_ANSWER', message: 'Сервер не ответил' };
  let asked = 0;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt)
      await new Promise((done) => setTimeout(done, Math.max(asked, pauseMs * 2 ** (attempt - 1))));
    asked = 0;
    try {
      const res = await call(`${url}/${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) return null;
      const answer = (await res.json().catch(() => ({}))) as { code?: string; message?: unknown };
      failure = {
        status: res.status,
        code: answer.code ?? 'HTTP_ERROR',
        message: String(answer.message ?? res.statusText),
      };
      const temporary = res.status === 429 || failure.code === 'CONCURRENT_CHANGE';
      if (!temporary && res.status < 500) return failure;
      asked = Math.min(Number(res.headers.get('Retry-After')) || 0, 120) * 1000;
    } catch {
      failure = { status: 0, code: 'NO_ANSWER', message: 'Сервер не ответил' };
    }
  }
  return failure;
}

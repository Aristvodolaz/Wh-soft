import { Worker } from 'worker_threads';

/**
 * bcryptjs is plain JavaScript: ten sign-ins at once stopped the event loop, and so every other request,
 * for about a second. The comparison runs in one background thread instead.
 * shortcut: one thread checks one password at a time; add a pool if a shift start still queues.
 */
const CODE = `
  const { parentPort, workerData } = require('worker_threads');
  const bcrypt = require(workerData);
  parentPort.on('message', ({ id, plain, hash }) => {
    let ok = false;
    try { ok = bcrypt.compareSync(plain, hash); } catch {}
    parentPort.postMessage({ id, ok });
  });`;

/** Hashes of random values, for accounts that do not exist: the answer must take the usual time. */
export const NO_PASSWORD_HASH = '$2a$12$uc5wIBJkwy2p7NgRx9w87.Xrp3dEslzj9ek4cHBsIOXBN7ejyRP/u';
export const NO_PIN_HASH = '$2a$10$AMpSN72.p0u2XYvjUrj/TuTN2IUxZ.il79FYkOSX1KJvlBVGvyaDC';

interface Waiting {
  resolve: (ok: boolean) => void;
  reject: (error: Error) => void;
}
let worker: Worker | null = null;
let lastId = 0;
const waiting = new Map<number, Waiting>();

function start(): Worker {
  const started = new Worker(CODE, { eval: true, workerData: require.resolve('bcryptjs') });
  started.on('message', ({ id, ok }: { id: number; ok: boolean }) => {
    waiting.get(id)?.resolve(ok);
    waiting.delete(id);
  });
  const stopped = (reason: unknown) => {
    if (worker !== started) return;
    worker = null; // the next check starts a new thread
    for (const { reject } of waiting.values())
      reject(new Error(`password check stopped: ${reason}`));
    waiting.clear();
  };
  started.on('error', stopped);
  started.on('exit', stopped);
  started.unref();
  return started;
}

export function comparePassword(plain: string, hash: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    worker ??= start();
    lastId += 1;
    waiting.set(lastId, { resolve, reject });
    worker.postMessage({ id: lastId, plain, hash });
  });
}

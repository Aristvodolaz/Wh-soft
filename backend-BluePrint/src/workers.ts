import * as nodeCluster from 'node:cluster';

// The typings describe a default export that the CommonJS module does not have.
export const cluster = nodeCluster as unknown as nodeCluster.Cluster;

/** A worker that dies sooner than this never started properly: a restart would only loop. */
const MIN_LIFE_MS = 10_000;

export function workerCount(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.APP_WORKERS ?? 1);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/**
 * Several API processes behind one port: one Node.js process uses one CPU core only.
 * They are equal replicas, as in Kubernetes: background jobs take advisory locks in PostgreSQL and
 * every process relays outbox events to its own sockets.
 */
export function runWorkers(count: number): void {
  let stopping = false;
  cluster.schedulingPolicy = cluster.SCHED_RR; // Windows would otherwise overload one worker
  const start = () => {
    const born = Date.now();
    cluster.fork().once('exit', (code, signal) => {
      if (stopping) return;
      console.error(`[WMS] API worker stopped (${signal ?? code})`);
      if (Date.now() - born < MIN_LIFE_MS) {
        stop();
        process.exitCode = 1;
      } else start();
    });
  };
  const stop = () => {
    stopping = true;
    for (const worker of Object.values(cluster.workers ?? {})) worker?.process.kill('SIGTERM');
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  for (let i = 0; i < count; i += 1) start();
}

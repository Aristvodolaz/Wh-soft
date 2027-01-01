import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';

export interface RowChange {
  table: 'inventory_items' | 'tasks' | 'orders';
  tenantId: string;
  warehouseId: string;
}

interface PgListener {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(sql: string): Promise<unknown>;
  on(event: 'notification', cb: (message: { channel: string; payload?: string }) => void): void;
  on(event: 'error' | 'end', cb: (error?: Error) => void): void;
}

/** A burst of scans becomes one message per table and warehouse in this time. */
const COALESCE_MS = 500;
const RETRY_MS = 5_000;

/**
 * Keeps one connection per process on LISTEN rows_changed and access_changed (see migrations RowChangeNotify and
 * AccessChangeNotify). A message lost while the connection is down is covered by the slow poll in the browser and by
 * the access recheck of the gateway.
 */
@Injectable()
export class RowChangeListener implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RowChangeListener.name);
  private client: PgListener | null = null;
  private stopped = false;
  private retry: NodeJS.Timeout | null = null;
  private flush: NodeJS.Timeout | null = null;
  private readonly pending = new Map<string, RowChange>();
  private deliver: (change: RowChange) => void = () => undefined;
  private accessChanged: (userId: string) => void = () => undefined;

  constructor(private readonly dataSource: DataSource) {}

  onChange(deliver: (change: RowChange) => void): void {
    this.deliver = deliver;
  }

  onAccessChange(changed: (userId: string) => void): void {
    this.accessChanged = changed;
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV !== 'test') await this.listen();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    if (this.flush) clearTimeout(this.flush);
    await this.client?.end().catch(() => undefined);
  }

  /** Public for tests. */
  async listen(): Promise<void> {
    if (this.stopped) return;
    this.retry = null;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { Client } = require('pg') as {
      Client: new (config: Record<string, unknown>) => PgListener;
    };
    const o = this.dataSource.options as unknown as Record<string, unknown>;
    const client = new Client({
      host: o.host,
      port: o.port,
      user: o.username,
      password: o.password,
      database: o.database,
      ssl: o.ssl,
      keepAlive: true,
      connectionTimeoutMillis: 10_000,
    });
    this.client = client;
    const again = (error?: Error) => {
      if (this.stopped || this.client !== client) return;
      this.client = null;
      this.logger.warn(
        `change listener is down, retry in ${RETRY_MS} ms: ${error?.message ?? 'connection closed'}`,
      );
      void client.end().catch(() => undefined);
      this.retry = setTimeout(() => void this.listen(), RETRY_MS);
      this.retry.unref?.();
    };
    client.on('error', again);
    client.on('end', again);
    client.on('notification', ({ channel, payload }) =>
      channel === 'access_changed' ? this.accessChanged(payload ?? '') : this.take(payload),
    );
    try {
      await client.connect();
      await client.query('LISTEN rows_changed; LISTEN access_changed');
    } catch (error) {
      again(error as Error);
    }
  }

  private take(payload?: string): void {
    if (!payload) return;
    this.pending.set(payload, JSON.parse(payload) as RowChange);
    this.flush ??= setTimeout(() => {
      this.flush = null;
      const changes = [...this.pending.values()];
      this.pending.clear();
      changes.forEach((change) => this.deliver(change));
    }, COALESCE_MS);
  }
}

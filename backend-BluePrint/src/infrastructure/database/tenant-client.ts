import { databaseSettings } from '../../shared/database/tenant-context';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Client } = require('pg') as { Client: new (...args: any[]) => any };

const BEGIN = /^\s*(begin|start\s+transaction)\b/i;
const END = /^\s*(commit|end|rollback|abort)\b/i;

/**
 * A statement that starts with this comment keeps its plan on the connection (a prepared statement): for the short
 * queries of every page, parsing and planning took longer than running them. Opt-in, because a kept plan does not
 * see the values: mark a statement only when its plan does not depend on them, and never one with `SELECT *`.
 * In a query builder: `.comment('prepared')`.
 */
const PREPARED = /^\/\* prepared \*\//;
/** The server holds each plan in memory (about 100 KB), and filters make many variants of a list. */
const MAX_PREPARED = 64;

/**
 * A pooled connection that always runs a statement in the context of its caller. The check is made for
 * every statement, not when the pool hands the connection out: a connection may serve two contexts
 * inside one transaction. When the context is already right, there is no extra round trip.
 */
export class TenantClient extends Client {
  /** Settings the server session has now. Null: unknown, for a new session or after a rollback. */
  private applied: string | null = null;
  private changedInTransaction = false;
  /** Names of the prepared statements by their text. */
  private readonly prepared = new Map<string, string>();

  query(config: any, values?: any, callback?: any): any {
    const settings = databaseSettings();
    const wanted = settings.join(',');
    if (this.applied !== wanted) {
      this.applied = wanted;
      this.changedInTransaction = true;
      super.query(
        `SELECT set_config('app.tenant_id', $1, false), set_config('app.system', $2, false)`,
        settings,
        (error: { code?: string } | null) => {
          // The caller's statement is already queued and must not run in the old context. In an aborted
          // transaction (25P02) it fails by itself.
          if (error && error.code !== '25P02') this.connection.stream.destroy();
        },
      );
    }
    const text: string = typeof config === 'string' ? config : (config?.text ?? '');
    if (BEGIN.test(text)) this.changedInTransaction = false;
    else if (this.changedInTransaction && END.test(text)) this.applied = null; // a rollback also reverts set_config
    if (typeof config === 'string' && PREPARED.test(config)) {
      let name = this.prepared.get(config);
      if (!name && this.prepared.size < MAX_PREPARED) {
        name = `s${this.prepared.size}`;
        this.prepared.set(config, name);
      }
      // The policies read app.tenant_id when a statement runs, so one plan serves every organisation safely.
      if (name) return super.query({ name, text: config }, values, callback);
    }
    return super.query(config, values, callback);
  }
}

import { AsyncLocalStorage } from 'async_hooks';

/**
 * Whose rows the current asynchronous work may see. TenantClient copies it to the PostgreSQL session,
 * where row-level security applies it. Without a context the database shows no tenant rows at all.
 */
const SYSTEM = Symbol('system');
type Scope = string | typeof SYSTEM | null;
const storage = new AsyncLocalStorage<{ scope: Scope }>();

/** Every HTTP request starts here with no organisation. */
export function runRequest<T>(fn: () => T): T {
  return storage.run({ scope: null }, fn);
}

/** Binds the request to the organisation of a verified credential. Never call it with client input. */
export function bindTenant(tenantId: string): void {
  const store = storage.getStore();
  if (store && store.scope !== SYSTEM) store.scope = tenantId;
}

export function runAsTenant<T>(tenantId: string, fn: () => T): T {
  return storage.run({ scope: tenantId }, fn);
}

/** All organisations. The allowed callers are listed in tenant-context.contract.spec.ts. */
export function runAsSystem<T>(fn: () => T): T {
  return storage.run({ scope: SYSTEM }, fn);
}

/** Values of the PostgreSQL settings app.tenant_id and app.system. */
export function databaseSettings(): [tenantId: string, system: string] {
  const scope = storage.getStore()?.scope ?? null;
  return scope === SYSTEM ? ['', 'on'] : [(scope as string | null) ?? '', ''];
}

import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DefaultStorageIds, defaultStorageIds } from '../domain/system-storage';

export interface DefaultStorage {
  warehouseId: string;
  zoneId: string;
  cellId: string;
}

export const DEFAULT_STORAGE_STORE = Symbol('DEFAULT_STORAGE_STORE');

/**
 * Persistence port. The implementation must be idempotent: insert on the tenant-aware unique key
 * (ON CONFLICT DO NOTHING), then read back the row that exists. The stored id wins over the seed id.
 */
export interface DefaultStorageStore {
  /** With a manager, the write joins the caller's transaction and commits or rolls back with it. */
  ensure(
    tenantId: string,
    ids: DefaultStorageIds,
    manager?: EntityManager,
  ): Promise<DefaultStorage>;
}

@Injectable()
export class DefaultStorageService {
  constructor(@Inject(DEFAULT_STORAGE_STORE) private readonly store: DefaultStorageStore) {}

  /** Repeated calls return the same identifiers and create nothing new. */
  ensureForTenant(tenantId: string, manager?: EntityManager): Promise<DefaultStorage> {
    return this.store.ensure(tenantId, defaultStorageIds(tenantId), manager);
  }
}

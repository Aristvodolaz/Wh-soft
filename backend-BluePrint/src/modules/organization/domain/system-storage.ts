import { createHash } from 'crypto';

/** Code shared by the system-managed default warehouse, zone and cell. Reserved for provisioning. */
export const SYSTEM_DEFAULT_CODE = 'SYS-DEFAULT';

export interface DefaultStorageIds {
  warehouse: { id: string; code: string; name: string };
  zone: { id: string; code: string; name: string };
  cell: { id: string; code: string };
}

/**
 * Deterministic UUID-shaped id from a seed (SHA-1, version/variant bits set). It is stable per
 * tenant and purpose, not an RFC 4122 namespace UUID.
 */
export function stableUuid(seed: string): string {
  const h = createHash('sha1').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function defaultStorageIds(tenantId: string): DefaultStorageIds {
  return {
    warehouse: {
      id: stableUuid(`${tenantId}|warehouse|${SYSTEM_DEFAULT_CODE}`),
      code: SYSTEM_DEFAULT_CODE,
      name: 'Default warehouse',
    },
    zone: {
      id: stableUuid(`${tenantId}|zone|${SYSTEM_DEFAULT_CODE}`),
      code: SYSTEM_DEFAULT_CODE,
      name: 'Default zone',
    },
    cell: { id: stableUuid(`${tenantId}|cell|${SYSTEM_DEFAULT_CODE}`), code: SYSTEM_DEFAULT_CODE },
  };
}

/**
 * Deletion guard for warehouse, zone and cell. Callers in those modules must check it before delete.
 * Only the code is checked: it is the one marker all three tables share.
 */
export function isSystemDefaultCode(code: string | null | undefined): boolean {
  return code === SYSTEM_DEFAULT_CODE;
}

export function assertDeletable(code: string | null | undefined): void {
  if (isSystemDefaultCode(code)) {
    throw new Error(`System default storage (${SYSTEM_DEFAULT_CODE}) cannot be deleted`);
  }
}

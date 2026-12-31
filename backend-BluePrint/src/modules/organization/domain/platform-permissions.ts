/**
 * Platform administration scopes. These are separate from tenant roles: a tenant SUPER_ADMIN has no
 * platform permission unless a platform_admins grant exists.
 */
export const PLATFORM_ROLES = ['PLATFORM_SUPER_ADMIN', 'PLATFORM_ADMIN'] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export const PlatformPermission = {
  ORGANIZATIONS_VIEW: 'ORGANIZATIONS_VIEW',
  ORGANIZATIONS_CREATE: 'ORGANIZATIONS_CREATE',
  ORGANIZATIONS_EDIT: 'ORGANIZATIONS_EDIT',
  ORGANIZATIONS_ACTIVATE: 'ORGANIZATIONS_ACTIVATE',
  ORGANIZATIONS_SUSPEND: 'ORGANIZATIONS_SUSPEND',
  ORGANIZATIONS_REACTIVATE: 'ORGANIZATIONS_REACTIVATE',
  INVITATIONS_CREATE: 'INVITATIONS_CREATE',
  INVITATIONS_REVOKE: 'INVITATIONS_REVOKE',
  SUBSCRIPTIONS_VIEW: 'SUBSCRIPTIONS_VIEW',
  SUBSCRIPTIONS_MANAGE: 'SUBSCRIPTIONS_MANAGE',
  TRIALS_MANAGE: 'TRIALS_MANAGE',
  CAPABILITIES_MANAGE: 'CAPABILITIES_MANAGE',
  PLATFORM_ANALYTICS_VIEW: 'PLATFORM_ANALYTICS_VIEW',
  PLATFORM_AUDIT_VIEW: 'PLATFORM_AUDIT_VIEW',
  /** Only the super administrator grants or revokes platform roles. */
  PLATFORM_ADMINS_MANAGE: 'PLATFORM_ADMINS_MANAGE',
} as const;
export type PlatformPermission = (typeof PlatformPermission)[keyof typeof PlatformPermission];

/** PLATFORM_ADMIN holds exactly these. Anything else is refused, including PLATFORM_ADMINS_MANAGE. */
const ADMIN_PERMISSIONS: readonly PlatformPermission[] = [
  PlatformPermission.ORGANIZATIONS_VIEW,
  PlatformPermission.ORGANIZATIONS_CREATE,
  PlatformPermission.ORGANIZATIONS_EDIT,
  PlatformPermission.ORGANIZATIONS_ACTIVATE,
  PlatformPermission.ORGANIZATIONS_SUSPEND,
  PlatformPermission.ORGANIZATIONS_REACTIVATE,
  PlatformPermission.INVITATIONS_CREATE,
  PlatformPermission.INVITATIONS_REVOKE,
  PlatformPermission.SUBSCRIPTIONS_VIEW,
  PlatformPermission.SUBSCRIPTIONS_MANAGE,
  PlatformPermission.TRIALS_MANAGE,
  PlatformPermission.CAPABILITIES_MANAGE,
  PlatformPermission.PLATFORM_ANALYTICS_VIEW,
  PlatformPermission.PLATFORM_AUDIT_VIEW,
];

export const ALL_PLATFORM_PERMISSIONS = Object.values(PlatformPermission) as PlatformPermission[];

export function hasPlatformPermission(role: string, permission: PlatformPermission): boolean {
  if (role === 'PLATFORM_SUPER_ADMIN') return ALL_PLATFORM_PERMISSIONS.includes(permission);
  if (role === 'PLATFORM_ADMIN') return ADMIN_PERMISSIONS.includes(permission);
  return false;
}

/**
 * bcrypt reads only the first 72 bytes, so a longer password would silently match on its prefix.
 * Refuse those instead of truncating.
 */
export const BCRYPT_MAX_BYTES = 72;

export function passwordFitsBcrypt(password: string): boolean {
  return Buffer.byteLength(password, 'utf8') <= BCRYPT_MAX_BYTES;
}

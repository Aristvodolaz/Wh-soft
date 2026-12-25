import { createHash, randomBytes } from 'crypto';
import { Capability, isCapability, OperationalProfile, PROFILE_PRESETS } from './capability.model';
import { passwordFitsBcrypt } from './platform-permissions';

/**
 * Administrator-controlled provisioning rules. Pure functions, no I/O.
 * Organisations are created by platform administrators only; there is no public registration.
 */

/** The operator organisation holding platform administrators. It is not a customer and is hidden from lists. */
export const PLATFORM_OPERATOR_SLUG = 'inventum-platform';

export const INDUSTRY_PROFILES = [
  'GENERAL',
  'RETAIL',
  'AUTOMOTIVE_SERVICES',
  'REPAIR_SERVICES',
  'ECOMMERCE',
  'MANUFACTURING',
  'WHOLESALE',
  'WAREHOUSE_LOGISTICS',
] as const;
export type IndustryProfile = (typeof INDUSTRY_PROFILES)[number];

/** Single-use invitation lifetime. Expired or consumed tokens are refused. */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Minimum length for a password set by an invited administrator. */
export const MIN_PASSWORD_LENGTH = 12;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+){0,62}$/;
const PROVISIONING_KEY = /^[A-Za-z0-9_-]{8,64}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

export class ProvisioningValidationError extends Error {}

export interface OrganizationDraft {
  name: string;
  slug: string;
  operationalProfile: string;
  industryProfile: string;
  capabilities?: string[];
  provisioningKey: string;
}

export interface ValidatedOrganization {
  name: string;
  slug: string;
  operationalProfile: OperationalProfile;
  industryProfile: IndustryProfile;
  capabilities: Capability[];
  provisioningKey: string;
}

/** Validates an administrator's draft. Unknown values are refused, never silently mapped. */
export function validateOrganizationDraft(draft: OrganizationDraft): ValidatedOrganization {
  const name = draft.name?.trim() ?? '';
  if (name.length < 2 || name.length > 255)
    throw new ProvisioningValidationError('name must be 2-255 characters');
  if (!SLUG.test(draft.slug ?? ''))
    throw new ProvisioningValidationError('slug must be lowercase letters, digits and hyphens');
  if (!PROVISIONING_KEY.test(draft.provisioningKey ?? '')) {
    throw new ProvisioningValidationError(
      'provisioningKey must be 8-64 letters, digits, "-" or "_"',
    );
  }
  const profile = draft.operationalProfile as OperationalProfile;
  if (!Object.values(OperationalProfile).includes(profile)) {
    throw new ProvisioningValidationError('operationalProfile must be MICRO, BUSINESS or WMS');
  }
  if (!(INDUSTRY_PROFILES as readonly string[]).includes(draft.industryProfile)) {
    throw new ProvisioningValidationError('industryProfile is not a supported industry');
  }
  const requested = draft.capabilities ?? [];
  const invalid = requested.filter((c) => !isCapability(c));
  if (invalid.length) throw new ProvisioningValidationError(`unknown capability: ${invalid[0]}`);
  const capabilities = requested.length
    ? (Array.from(new Set(requested)) as Capability[])
    : [...PROFILE_PRESETS[profile]];
  return {
    name,
    slug: draft.slug,
    operationalProfile: profile,
    industryProfile: draft.industryProfile as IndustryProfile,
    capabilities,
    provisioningKey: draft.provisioningKey,
  };
}

/** Returns a 256-bit random token for an invitation. Only its hash is stored. */
export function newInvitationToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashInvitationToken(token) };
}

export function hashInvitationToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function validateInvitationEmail(email: string): string {
  const normalised = (email ?? '').trim().toLowerCase();
  if (!EMAIL.test(normalised)) throw new ProvisioningValidationError('email is not valid');
  return normalised;
}

export function validatePassword(password: string): void {
  if (
    typeof password !== 'string' ||
    password.length < MIN_PASSWORD_LENGTH ||
    password.length > 128
  ) {
    throw new ProvisioningValidationError(`password must be ${MIN_PASSWORD_LENGTH}-128 characters`);
  }
  if (!passwordFitsBcrypt(password)) {
    throw new ProvisioningValidationError('password must be at most 72 bytes in UTF-8');
  }
}

/** Whether an invitation can still be accepted at the given instant. */
export function invitationIsOpen(
  row: { expiresAt: Date; consumedAt: Date | null; revokedAt: Date | null },
  now: Date,
): boolean {
  return !row.consumedAt && !row.revokedAt && row.expiresAt.getTime() > now.getTime();
}

/**
 * Canonical fingerprint of the material provisioning request. Capability order and duplicates do not
 * matter; every other field does. An existing key with a different fingerprint is a conflict.
 */
export function provisioningFingerprint(v: ValidatedOrganization): string {
  const canonical = JSON.stringify({
    name: v.name,
    slug: v.slug,
    operationalProfile: v.operationalProfile,
    industryProfile: v.industryProfile,
    capabilities: [...v.capabilities].sort(),
    initialSubscriptionStatus: 'PENDING',
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

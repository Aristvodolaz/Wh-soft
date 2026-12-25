import { Capability } from './capability.model';
import {
  hashInvitationToken,
  invitationIsOpen,
  newInvitationToken,
  ProvisioningValidationError,
  validateInvitationEmail,
  validateOrganizationDraft,
  validatePassword,
} from './provisioning';

const draft = {
  name: 'Synthetic Shop',
  slug: 'synthetic-shop',
  operationalProfile: 'MICRO',
  industryProfile: 'RETAIL',
  provisioningKey: 'prov-0001-abc',
};

describe('validateOrganizationDraft', () => {
  it('applies the MICRO preset when no capabilities are given', () => {
    const v = validateOrganizationDraft(draft);
    expect(v.capabilities).toContain(Capability.INVENTORY_VIEW);
    expect(v.operationalProfile).toBe('MICRO');
  });

  it('refuses an unknown operational profile instead of mapping it', () => {
    expect(() => validateOrganizationDraft({ ...draft, operationalProfile: 'ENTERPRISE' })).toThrow(
      ProvisioningValidationError,
    );
  });

  it('refuses an unsupported industry', () => {
    expect(() => validateOrganizationDraft({ ...draft, industryProfile: 'MINING' })).toThrow(
      ProvisioningValidationError,
    );
  });

  it('refuses an unknown capability rather than granting it', () => {
    expect(() =>
      validateOrganizationDraft({ ...draft, capabilities: ['FREE_EVERYTHING'] }),
    ).toThrow(/unknown capability/);
  });

  it('refuses a slug that is not lowercase kebab-case', () => {
    expect(() => validateOrganizationDraft({ ...draft, slug: 'Bad Slug' })).toThrow(
      ProvisioningValidationError,
    );
  });
});

describe('invitation tokens', () => {
  it('produces a 256-bit token whose stored form is a 64-character hash', () => {
    const { token, tokenHash } = newInvitationToken();
    expect(Buffer.from(token, 'base64url').length).toBe(32);
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashInvitationToken(token)).toBe(tokenHash);
    expect(tokenHash).not.toContain(token);
  });

  it('issues a different token each time', () => {
    expect(newInvitationToken().token).not.toBe(newInvitationToken().token);
  });
});

describe('invitationIsOpen', () => {
  const now = new Date('2027-06-10T00:00:00Z');
  const future = new Date('2027-06-17T00:00:00Z');
  const past = new Date('2027-06-01T00:00:00Z');

  it('accepts an unused, unrevoked, unexpired invitation', () => {
    expect(invitationIsOpen({ expiresAt: future, consumedAt: null, revokedAt: null }, now)).toBe(
      true,
    );
  });
  it('rejects an expired invitation', () => {
    expect(invitationIsOpen({ expiresAt: past, consumedAt: null, revokedAt: null }, now)).toBe(
      false,
    );
  });
  it('rejects a consumed invitation (single use)', () => {
    expect(invitationIsOpen({ expiresAt: future, consumedAt: now, revokedAt: null }, now)).toBe(
      false,
    );
  });
  it('rejects a revoked invitation', () => {
    expect(invitationIsOpen({ expiresAt: future, consumedAt: null, revokedAt: now }, now)).toBe(
      false,
    );
  });
});

describe('input validation', () => {
  it('normalises the invitation email and refuses malformed addresses', () => {
    expect(validateInvitationEmail('  Admin@Example.Invalid ')).toBe('admin@example.invalid');
    expect(() => validateInvitationEmail('not-an-email')).toThrow(ProvisioningValidationError);
  });
  it('requires a password of at least 12 characters', () => {
    expect(() => validatePassword('short-pass')).toThrow(ProvisioningValidationError);
    expect(() => validatePassword('long-enough-pass')).not.toThrow();
  });
});

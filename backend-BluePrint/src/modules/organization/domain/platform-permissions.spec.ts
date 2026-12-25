import {
  hasPlatformPermission,
  PlatformPermission,
  passwordFitsBcrypt,
} from './platform-permissions';
import { validatePassword, ProvisioningValidationError } from './provisioning';

describe('platform permissions', () => {
  it('gives the super administrator every permission, including managing administrators', () => {
    for (const p of Object.values(PlatformPermission)) {
      expect(hasPlatformPermission('PLATFORM_SUPER_ADMIN', p)).toBe(true);
    }
  });

  it('gives a platform administrator the listed operations and not platform-administrator management', () => {
    expect(hasPlatformPermission('PLATFORM_ADMIN', PlatformPermission.ORGANIZATIONS_SUSPEND)).toBe(
      true,
    );
    expect(hasPlatformPermission('PLATFORM_ADMIN', PlatformPermission.PLATFORM_AUDIT_VIEW)).toBe(
      true,
    );
    expect(hasPlatformPermission('PLATFORM_ADMIN', PlatformPermission.PLATFORM_ADMINS_MANAGE)).toBe(
      false,
    );
  });

  it('gives an unknown or tenant role nothing', () => {
    expect(hasPlatformPermission('SUPER_ADMIN', PlatformPermission.ORGANIZATIONS_VIEW)).toBe(false);
    expect(hasPlatformPermission('', PlatformPermission.ORGANIZATIONS_VIEW)).toBe(false);
  });
});

describe('bcrypt 72-byte limit', () => {
  it('accepts a password of exactly 72 bytes', () => {
    expect(passwordFitsBcrypt('a'.repeat(72))).toBe(true);
  });

  it('refuses a password longer than 72 bytes even when its character count is within range', () => {
    // 40 Cyrillic letters: 40 characters, 80 bytes in UTF-8.
    const cyrillic = 'п'.repeat(40);
    expect(cyrillic.length).toBe(40);
    expect(passwordFitsBcrypt(cyrillic)).toBe(false);
    expect(() => validatePassword(cyrillic)).toThrow(ProvisioningValidationError);
  });
});

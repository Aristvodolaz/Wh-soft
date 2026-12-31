import { createPublicKey, KeyLike, sign, verify } from 'crypto';
import { ASSIGNABLE_PLANS, AssignablePlan, PLAN_MODULES, PLAN_TERMS, PlanModule } from './plan';

/** What the seller signs. Read by the server without the internet. */
export interface License {
  id: string;
  /** `tenants.id` of the installation: a random UUID, so the licence does not open another one. */
  organizationId: string;
  organizationName: string;
  plan: AssignablePlan;
  /** null = every module. */
  modules: PlanModule[] | null;
  /** null = unlimited. */
  maxUsers: number | null;
  maxWarehouses: number | null;
  issuedAt: string;
  /** Exclusive end. null = no end date. */
  expiresAt: string | null;
}

export class LicenseError extends Error {}

const PREFIX = 'INVLIC1';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Terms of the price list; only «Корпоративный» may carry individual counts. */
export function licenseTerms(
  plan: AssignablePlan,
  input: { modules?: PlanModule[]; maxUsers?: number | null; maxWarehouses?: number | null },
): Pick<License, 'plan' | 'modules' | 'maxUsers' | 'maxWarehouses'> {
  const terms = PLAN_TERMS[plan];
  const restricted = terms.maxModules < PLAN_MODULES.length;
  const modules = restricted ? [...new Set(input.modules ?? [])].sort() : null;
  if (modules ? modules.length > terms.maxModules : input.modules)
    throw new LicenseError(
      restricted ? `не больше ${terms.maxModules} модулей` : 'в тариф входят все модули',
    );
  if (plan !== 'ENTERPRISE' && (input.maxUsers != null || input.maxWarehouses != null))
    throw new LicenseError('свои пределы бывают только в тарифе ENTERPRISE');
  return {
    plan,
    modules,
    maxUsers: terms.maxUsers ?? input.maxUsers ?? null,
    maxWarehouses: terms.maxWarehouses ?? input.maxWarehouses ?? null,
  };
}

export function signLicense(license: License, privateKey: KeyLike): string {
  assertLicense(license);
  const body = `${PREFIX}.${Buffer.from(JSON.stringify(license)).toString('base64url')}`;
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
}

/** Verifies the signature first; nothing inside is trusted before that. Line breaks of a pasted file are ignored. */
export function readLicense(text: string, publicKeys: readonly string[]): License {
  const [prefix, payload, signature, ...rest] = text.replace(/\s+/g, '').split('.');
  if (prefix !== PREFIX || !payload || !signature || rest.length)
    throw new LicenseError('это не лицензия «Инвентум» или файл скопирован не полностью');
  const body = Buffer.from(`${prefix}.${payload}`);
  const signed = publicKeys.some((pem) => {
    const key = createPublicKey(pem);
    return (
      key.asymmetricKeyType === 'ed25519' &&
      verify(null, body, key, Buffer.from(signature, 'base64url'))
    );
  });
  if (!signed) throw new LicenseError('подпись лицензии не подтверждена');
  const license = JSON.parse(Buffer.from(payload, 'base64url').toString()) as License;
  assertLicense(license);
  return license;
}

function assertLicense(l: License): void {
  const count = (n: unknown) => n === null || (Number.isInteger(n) && (n as number) > 0);
  const date = (s: unknown) => typeof s === 'string' && !Number.isNaN(Date.parse(s));
  const valid =
    UUID.test(l.id) &&
    UUID.test(l.organizationId) &&
    typeof l.organizationName === 'string' &&
    ASSIGNABLE_PLANS.includes(l.plan) &&
    (l.modules === null ||
      (Array.isArray(l.modules) && l.modules.every((m) => PLAN_MODULES.includes(m)))) &&
    count(l.maxUsers) &&
    count(l.maxWarehouses) &&
    date(l.issuedAt) &&
    (l.expiresAt === null || (date(l.expiresAt) && l.expiresAt > l.issuedAt));
  if (!valid) throw new LicenseError('содержимое лицензии неверно');
}

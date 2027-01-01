import 'reflect-metadata';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { generateKeyPairSync, randomUUID } from 'crypto';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { assertDeliveryReady, run } from '../../../../scripts/license';
import { PLAN_MODULE_KEY } from '../../../shared/subscription/subscription.decorators';
import { OptimizationController } from '../../optimization/interface/controllers/optimization.controller';
import { License, licenseTerms, readLicense, signLicense } from './license';
import { LICENSE_PUBLIC_KEYS } from './license-keys';
import { PLAN_TERMS, PlanModule } from './plan';
import { TRIAL_MONTHS } from './trial-calendar';

const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { privateKey, pem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
};
const license = (over: Partial<License> = {}): License => ({
  id: randomUUID(),
  organizationId: randomUUID(),
  organizationName: 'ООО «Пример»',
  ...licenseTerms('STARTER', { modules: [PlanModule.SLOTTING] }),
  issuedAt: '2027-01-01T00:00:00.000Z',
  expiresAt: '2028-01-01T00:00:00.000Z',
  ...over,
});

describe('commercial terms', () => {
  it("match the business plan, except the trial: three months by the owner's decision", () => {
    expect(TRIAL_MONTHS).toBe(3);
    expect(PLAN_TERMS).toEqual({
      STARTER: { maxUsers: 10, maxWarehouses: 1, maxModules: 2 },
      BUSINESS: { maxUsers: 50, maxWarehouses: 1, maxModules: 4 },
      ENTERPRISE: { maxUsers: null, maxWarehouses: null, maxModules: 4 },
    });
  });

  it('every route of the optimisation modules names the module the plan must include', () => {
    const routes = OptimizationController.prototype as unknown as Record<string, object>;
    const open = Object.getOwnPropertyNames(routes).filter(
      (name) =>
        Reflect.hasMetadata(METHOD_METADATA, routes[name]) &&
        !Reflect.hasMetadata(PLAN_MODULE_KEY, routes[name]),
    );
    expect(open).toEqual([]);
  });

  it('a licence cannot be issued outside the price list', () => {
    expect(licenseTerms('BUSINESS', {})).toEqual({
      plan: 'BUSINESS',
      modules: null,
      maxUsers: 50,
      maxWarehouses: 1,
    });
    expect(licenseTerms('ENTERPRISE', { maxWarehouses: 3 })).toMatchObject({
      maxUsers: null,
      maxWarehouses: 3,
    });
    expect(() => licenseTerms('STARTER', { maxUsers: 100 })).toThrow('ENTERPRISE');
    expect(() =>
      licenseTerms('STARTER', {
        modules: [PlanModule.SLOTTING, PlanModule.LOADING, PlanModule.WORKFORCE],
      }),
    ).toThrow('не больше 2');
  });
});

describe('signed licence', () => {
  const seller = pair();

  it('is read back, also after a line-wrapping paste and with a second key in the delivery', () => {
    const l = license();
    const text = signLicense(l, seller.privateKey);
    expect(readLicense(text, [seller.pem])).toEqual(l);
    const wrapped = `\r\n ${text.replace(/(.{64})/g, '$1\r\n')}\n`;
    expect(readLicense(wrapped, [pair().pem, seller.pem])).toEqual(l);
  });

  it('is refused when changed, signed by somebody else or incomplete', () => {
    const l = license();
    const text = signLicense(l, seller.privateKey);
    const [prefix, , signature] = text.split('.');
    const forged = Buffer.from(JSON.stringify({ ...l, maxUsers: 999 })).toString('base64url');
    expect(() => readLicense(`${prefix}.${forged}.${signature}`, [seller.pem])).toThrow('подпись');
    expect(() => readLicense(text, [pair().pem])).toThrow('подпись');
    expect(() => readLicense(text, [])).toThrow('подпись');
    expect(() => readLicense(text.slice(0, -10), [seller.pem])).toThrow('подпись');
    expect(() => readLicense('hello', [seller.pem])).toThrow('не лицензия');
  });

  it('nonsense is not signed', () => {
    for (const over of [
      { maxUsers: 0 },
      { expiresAt: '2026-01-01T00:00:00.000Z' },
      { organizationId: 'demo' },
    ])
      expect(() => signLicense(license(over), seller.privateKey)).toThrow('неверно');
  });

  it('the delivery holds public keys only', () => {
    for (const pem of LICENSE_PUBLIC_KEYS) expect(pem).toMatch(/^-----BEGIN PUBLIC KEY-----/);
  });
});

describe('seller tool', () => {
  const dir = mkdtempSync(join(tmpdir(), 'license-'));
  const key = join(dir, 'seller.pem');
  const out = join(dir, 'client.lic');
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('makes a key outside the repository, issues a licence and keeps a register', () => {
    const lines: string[] = [];
    run(['keygen', '--key', key], (line) => lines.push(line));
    const pem = lines.find((line) => line.startsWith('-----BEGIN PUBLIC KEY-----')) as string;
    expect(lines.join()).not.toContain('PRIVATE');
    expect(() => run(['keygen', '--key', key], () => undefined)).toThrow('EEXIST');

    const organizationId = randomUUID();
    const issue = ['issue', '--key', key, '--organization-id', organizationId];
    run(
      [
        ...[...issue, '--organization', 'ООО Клиент', '--plan', 'STARTER'],
        ...['--modules', 'SLOTTING,LOADING', '--expires', '2099-01-31', '--out', out],
      ],
      () => undefined,
    );
    const issued = readLicense(readFileSync(out, 'utf8'), [pem]);
    expect(issued).toMatchObject({
      organizationId,
      plan: 'STARTER',
      modules: ['LOADING', 'SLOTTING'],
      maxUsers: 10,
      maxWarehouses: 1,
      expiresAt: '2099-02-01T00:00:00.000Z',
    });
    expect(JSON.parse(readFileSync(`${key}.issued.jsonl`, 'utf8'))).toEqual(issued);
  });

  it('a delivery without the working key of the seller is not ready', () => {
    const [seller, other] = [join(dir, 'ready.pem'), join(dir, 'other.pem')];
    const make = (file: string) => {
      const lines: string[] = [];
      run(['keygen', '--key', file], (line) => lines.push(line));
      return lines[2];
    };
    const pem = make(seller);
    make(other);
    expect(() => assertDeliveryReady([], seller)).toThrow('рабочего ключа нет');
    expect(() => assertDeliveryReady([pem], other)).toThrow('рабочего ключа нет');
    expect(() => assertDeliveryReady([readFileSync(seller, 'utf8')], seller)).toThrow(
      'не открытый ключ',
    );
    expect(() => assertDeliveryReady([pem.replace(/[A-Z]{4}/g, 'AAAA')], seller)).toThrow('ключ');
    expect(() => assertDeliveryReady([pem], seller)).not.toThrow();
    const check = (...args: string[]) => run(['check', ...args], () => undefined, [pem]);
    expect(() => check()).toThrow('укажите --key');
    expect(() => check('--key', '')).toThrow('укажите --key');
    expect(() => check('--key', seller)).toThrow('временного каталога');
    expect(() => run(['check'], () => undefined, [])).toThrow('рабочего ключа нет');
  });

  it('refuses a private key inside the repository', () => {
    expect(() => run(['keygen', '--key', join(__dirname, 'seller.pem')])).toThrow('поставку');
  });
});

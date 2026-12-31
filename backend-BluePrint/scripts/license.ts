/**
 * The seller's tool: makes the key pair and signs licences. It works offline and touches no database.
 *   npm run license -- keygen --key D:/secure/inventum-license.pem
 *   npm run license -- issue --key D:/secure/inventum-license.pem --organization-id <uuid> --organization "ООО Клиент"
 *       --plan STARTER --modules SLOTTING,LOADING --expires 2028-01-31 --out client.lic
 *   npm run license -- check --key D:/secure/inventum-license.pem   before a delivery: fails without a working key
 * The key file must be outside the repository. Instructions: docs/business-plan/LICENSING.md
 */
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  KeyObject,
  randomUUID,
} from 'crypto';
import { appendFileSync, readFileSync, realpathSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'path';
import { parseArgs } from 'util';
import {
  License,
  licenseTerms,
  readLicense,
  signLicense,
} from '../src/modules/organization/domain/license';
import { LICENSE_PUBLIC_KEYS } from '../src/modules/organization/domain/license-keys';
import {
  ASSIGNABLE_PLANS,
  AssignablePlan,
  PLAN_MODULES,
  PlanModule,
} from '../src/modules/organization/domain/plan';

const REPOSITORY = realpathSync(resolve(__dirname, '../..'));

function keyPath(value: string | undefined): string {
  if (!value) throw new Error('укажите --key <путь к закрытому ключу>');
  const path = resolve(value);
  const real = join(realpathSync(dirname(path)), basename(path));
  const inside = relative(REPOSITORY, real);
  if (!inside.startsWith('..') && !isAbsolute(inside))
    throw new Error('закрытый ключ нельзя хранить в каталоге проекта: он попадёт в поставку');
  return real;
}

const count = (value: string | undefined, name: string) => {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d{0,6}$/.test(value)) throw new Error(`${name}: нужно целое число больше нуля`);
  return Number(value);
};

/** The last day is included, in UTC. */
function endOf(day: string | undefined): string | null {
  if (day === 'never') return null;
  const date = new Date(`${day}T00:00:00Z`);
  if (!day || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day)
    throw new Error('--expires: дата ГГГГ-ММ-ДД или never');
  return new Date(date.getTime() + 86_400_000).toISOString();
}

const publicPem = (key: KeyObject) => key.export({ type: 'spki', format: 'pem' }).toString();

/** Whether this delivery accepts the licences signed with the seller's key. */
export function assertDeliveryReady(pems: readonly string[], keyFile: string): void {
  if (!pems.length)
    throw new Error(
      'рабочего ключа нет: LICENSE_PUBLIC_KEYS пуст, эта поставка не примет ни одной лицензии. Порядок выпуска: docs/business-plan/LICENSING.md, раздел 3',
    );
  const keys = pems.map((pem, i) => {
    // createPublicKey also takes a private key and derives the public one from it.
    if (!pem.trim().startsWith('-----BEGIN PUBLIC KEY-----'))
      throw new Error(`ключ ${i + 1} в license-keys.ts: это не открытый ключ`);
    try {
      const key = createPublicKey(pem);
      if (key.asymmetricKeyType === 'ed25519') return publicPem(key);
    } catch {
      // Not a key at all: the same answer.
    }
    throw new Error(`ключ ${i + 1} в license-keys.ts повреждён или не Ed25519`);
  });
  if (!keys.includes(publicPem(createPublicKey(createPrivateKey(readFileSync(keyFile))))))
    throw new Error(
      'рабочего ключа нет: открытая часть вашего закрытого ключа не добавлена в license-keys.ts',
    );
}

export function run(
  argv: string[],
  print: (line: string) => void = console.log,
  publicKeys: readonly string[] = LICENSE_PUBLIC_KEYS,
): void {
  const [command, ...rest] = argv;
  const option = { type: 'string' } as const;
  const { values: o } = parseArgs({
    args: rest,
    options: {
      key: option,
      'organization-id': option,
      organization: option,
      plan: option,
      modules: option,
      'max-users': option,
      'max-warehouses': option,
      expires: option,
      out: option,
    },
  });
  if (command === 'keygen') {
    const path = keyPath(o.key);
    const pair = generateKeyPairSync('ed25519');
    // wx: an existing key is never overwritten, licences already issued depend on it.
    writeFileSync(path, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      flag: 'wx',
      mode: 0o600,
    });
    print(`Закрытый ключ записан: ${path}. Сделайте две копии на отдельных носителях.`);
    print('Открытый ключ, добавьте его в src/modules/organization/domain/license-keys.ts:');
    print(publicPem(pair.publicKey));
    return;
  }
  if (command === 'check') {
    if (!publicKeys.length) assertDeliveryReady(publicKeys, '');
    // Without the private key nobody can tell the seller's key from a leftover of a test.
    const path = keyPath(o.key);
    const inTemp = relative(realpathSync(tmpdir()), path);
    if (!inTemp.startsWith('..') && !isAbsolute(inTemp))
      throw new Error('рабочего ключа нет: ключ из временного каталога рабочим не считается');
    assertDeliveryReady(publicKeys, path);
    print('Ключ проверки на месте и подходит к вашему закрытому ключу.');
    return;
  }
  if (command !== 'issue') throw new Error('команды: keygen, issue, check');

  const path = keyPath(o.key);
  if (!ASSIGNABLE_PLANS.includes(o.plan as AssignablePlan))
    throw new Error(`--plan: ${ASSIGNABLE_PLANS.join(', ')}`);
  const modules = o.modules?.split(',').map((m) => m.trim() as PlanModule);
  const unknown = modules?.find((m) => !PLAN_MODULES.includes(m));
  if (unknown !== undefined)
    throw new Error(`неизвестный модуль «${unknown}»; есть ${PLAN_MODULES.join(', ')}`);
  if (!o.organization?.trim()) throw new Error('укажите --organization "Название"');
  if (!o.out) throw new Error('укажите --out <файл лицензии>');
  const now = new Date();
  const license: License = {
    id: randomUUID(),
    organizationId: (o['organization-id'] ?? '').trim().toLowerCase(),
    organizationName: o.organization.trim(),
    ...licenseTerms(o.plan as AssignablePlan, {
      modules,
      maxUsers: count(o['max-users'], '--max-users'),
      maxWarehouses: count(o['max-warehouses'], '--max-warehouses'),
    }),
    issuedAt: now.toISOString(),
    expiresAt: endOf(o.expires),
  };
  const key = createPrivateKey(readFileSync(path));
  const text = signLicense(license, key);
  readLicense(text, [publicPem(createPublicKey(key))]);
  writeFileSync(resolve(o.out), `${text}\n`, { flag: 'wx' });
  // The seller's register of issued licences stays next to the key.
  appendFileSync(`${path}.issued.jsonl`, `${JSON.stringify(license)}\n`);
  print(`Лицензия ${license.id} записана: ${resolve(o.out)}`);
  print(JSON.stringify(license, null, 2));
}

if (require.main === module) {
  try {
    run(process.argv.slice(2));
  } catch (err) {
    console.error(`[license] ${(err as Error).message}`);
    process.exit(1);
  }
}

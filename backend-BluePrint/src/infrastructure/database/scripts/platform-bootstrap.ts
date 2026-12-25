/**
 * Creates the first PLATFORM_SUPER_ADMIN. Operator tool for the server console: there is no public endpoint.
 *
 * Local:      PLATFORM_BOOTSTRAP_EMAIL=admin@example.invalid npm run platform:bootstrap
 * Production: refused without --production. Command: docs/development/ONPREM_INSTALL.md
 *
 * The password is never a command-line argument or environment variable. It is entered at a hidden
 * prompt, or piped on stdin as one line. The tool refuses to run a second time once an active
 * PLATFORM_SUPER_ADMIN exists, and it never prints the password.
 *
 * Exit codes: 0 created, 2 already bootstrapped, 3 email already used in the operator organisation, 1 error.
 */
import { config } from 'dotenv';
import { existsSync } from 'fs';
import { randomUUID } from 'crypto';
import { resolve } from 'path';
import * as readline from 'readline';
import * as bcrypt from 'bcryptjs';
import {
  PLATFORM_OPERATOR_SLUG as OPERATOR_SLUG,
  validateInvitationEmail,
  validatePassword,
} from '../../../modules/organization/domain/provisioning';
import { writePlatformAudit } from '../../../modules/organization/application/platform-audit';

const OPERATOR_KEY = 'inventum-platform-operator';
const LOCK_KEY = 'inventum:platform-bootstrap';

/** Reads a password from the terminal without echo. Refuses when there is no terminal (handled by caller). */
function promptHidden(question: string): Promise<string> {
  return new Promise((done) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    // Suppress echo of the typed characters. readline has no public switch for this.
    const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput.bind(
      rl,
    );
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
      if (s.includes(question)) write(s);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      done(answer);
    });
  });
}

/** Reads one line piped on stdin. Used when stdin is not a terminal, for scripted local runs. */
function readPipedLine(): Promise<string> {
  return new Promise((done) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (data += chunk));
    process.stdin.on('end', () => done(data.split(/\r?\n/)[0] ?? ''));
  });
}

async function readPassword(): Promise<string> {
  if (process.stdin.isTTY) {
    const first = await promptHidden('Password (12-72 bytes): ');
    const second = await promptHidden('Repeat password: ');
    if (first !== second) throw new Error('passwords do not match');
    return first;
  }
  return readPipedLine();
}

async function bootstrap(): Promise<void> {
  const envFile = process.env.ENV_FILE ?? '.env';
  const envPath = resolve(process.cwd(), envFile);
  const productionAllowed = process.argv.includes('--production');
  if (existsSync(envPath)) config({ path: envPath, override: Boolean(process.env.ENV_FILE) });
  // A container has no .env file: docker compose passes the settings as variables.
  else if (!productionAllowed)
    throw new Error(`${envFile} not found; create it for this local environment first`);
  // Do not set ENV_FILE here: data-source.ts would then reload .env with override and replace the
  // DB_* values the caller (e.g. run-with-env.cjs) already set. It applies the same rule as above.

  const production = process.env.APP_ENV === 'production' || process.env.NODE_ENV === 'production';
  if (production && !productionAllowed) {
    throw new Error('refused in a production environment; add --production to confirm');
  }

  const email = validateInvitationEmail(process.env.PLATFORM_BOOTSTRAP_EMAIL ?? '');
  const password = await readPassword();
  validatePassword(password);

  // Imported after the environment is loaded, so the data source sees the chosen DB_* settings.
  const { AppDataSource } = await import('../data-source');
  await AppDataSource.initialize();
  try {
    const outcome = await AppDataSource.transaction(async (m) => {
      // Serialises concurrent bootstrap runs: the second waits, then sees the first one's grant.
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [LOCK_KEY]);

      const [existing] = await m.query(
        `SELECT 1 FROM platform_admins WHERE role = 'PLATFORM_SUPER_ADMIN' AND revoked_at IS NULL`,
      );
      if (existing) return { code: 2 as const };

      let [operator] = await m.query(`SELECT id FROM tenants WHERE slug = $1`, [OPERATOR_SLUG]);
      if (!operator) {
        [operator] = await m.query(
          `INSERT INTO tenants (id, name, slug, provisioning_key) VALUES ($1, 'INVENTUM Platform', $2, $3) RETURNING id`,
          [randomUUID(), OPERATOR_SLUG, OPERATOR_KEY],
        );
      }
      const tenantId = operator.id as string;

      const [taken] = await m.query(
        `SELECT 1 FROM users WHERE tenant_id = $1 AND lower(email) = $2`,
        [tenantId, email],
      );
      if (taken) return { code: 3 as const };

      const userId = randomUUID();
      const passwordHash = await bcrypt.hash(password, 12);
      await m.query(
        `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
         VALUES ($1, $2, $3, $4, 'Platform', 'Super Administrator', 'SUPER_ADMIN', true)`,
        [userId, tenantId, email, passwordHash],
      );
      await m.query(
        `INSERT INTO platform_admins (user_id, role) VALUES ($1, 'PLATFORM_SUPER_ADMIN')`,
        [userId],
      );
      await writePlatformAudit(
        m,
        userId,
        tenantId,
        'PLATFORM_BOOTSTRAPPED',
        null,
        { userId, role: 'PLATFORM_SUPER_ADMIN' },
        'initial platform super administrator',
      );
      return { code: 0 as const, userId };
    });

    if (outcome.code === 0) {
      console.log(
        `Platform super administrator created: ${email} (user ${outcome.userId}). The password was not printed.`,
      );
    } else if (outcome.code === 2) {
      console.error(
        'Refused: a platform super administrator already exists. Use the platform administrators screen.',
      );
    } else {
      console.error('Refused: that email already has an account in the platform organisation.');
    }
    process.exitCode = outcome.code;
  } finally {
    await AppDataSource.destroy();
  }
}

bootstrap().catch((error: unknown) => {
  // Messages here never contain the password: validation messages name rules, not values.
  console.error(
    '[platform:bootstrap]',
    error instanceof Error ? error.message : 'unexpected error',
  );
  process.exit(1);
});

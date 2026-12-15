import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = path.resolve(root, '..', 'backend', 'supabase', 'migrations');
const psql = process.env.DUE_TEST_PSQL || 'psql';
const adminUrl = process.env.DUE_TEST_DATABASE_URL;

if (!adminUrl) {
  if (process.env.CI && process.env.CI !== 'false') {
    console.error('DUE_TEST_DB_RESULT=FAILED reason=missing_DUE_TEST_DATABASE_URL');
    process.exit(1);
  }
  console.log('DUE_TEST_DB_RESULT=SKIPPED reason=missing_DUE_TEST_DATABASE_URL');
  process.exit(0);
}

const dbName = `juntapp_due_test_${Date.now()}`;
const parsedUrl = new URL(adminUrl);
parsedUrl.pathname = `/${dbName}`;
const databaseUrl = parsedUrl.toString();

function run(args, input = undefined, url = adminUrl) {
  const result = spawnSync(psql, ['--no-psqlrc', '--quiet', '--dbname', url, ...args], {
    cwd: root,
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${result.stderr}\n${result.stdout}`);
  return result.stdout;
}

try {
  run(['-v', 'ON_ERROR_STOP=1', '-c', `CREATE DATABASE "${dbName}"`]);
  run(['-v', 'ON_ERROR_STOP=1', '-f', path.join(root, 'scripts', 'test-due-payment-batches-setup.sql')], undefined, databaseUrl);
  const migrations = fs.readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => path.join(migrationsDir, file));
  for (const migration of migrations) {
    if (path.basename(migration) === '20261014000000_due_amount_effective_periods.sql') {
      run(['-v', 'ON_ERROR_STOP=1', '-f', path.join(root, 'scripts', 'test-due-rates-upgrade.sql')], undefined, databaseUrl);
    }
    run(['-v', 'ON_ERROR_STOP=1', '-1', '-f', migration], undefined, databaseUrl);
  }
  const output = run(['-v', 'ON_ERROR_STOP=1', '-f', path.join(root, 'scripts', 'test-due-payment-batches.sql')], undefined, databaseUrl);
  assert.match(output, /due payment PostgreSQL integration checks passed/);
  assert.match(output, /roster and due history role isolation checks passed/);
  assert.match(output, /dashboard aggregate PostgreSQL integration checks passed/);
  const rateOutput = run(['-v', 'ON_ERROR_STOP=1', '-f', path.join(root, 'scripts', 'test-due-rates.sql')], undefined, databaseUrl);
  assert.match(rateOutput, /due rate effective-period regression checks passed/);
  const securityOutput = run(['-v', 'ON_ERROR_STOP=1', '-f', path.join(root, 'scripts', 'test-audit-access.sql')], undefined, databaseUrl);
  assert.match(securityOutput, /database access and superadmin challenge checks passed/);
  const consolidationOutput = run(['-v', 'ON_ERROR_STOP=1', '-f', path.join(root, 'scripts', 'test-juntapp-consolidation.sql')], undefined, databaseUrl);
  assert.match(consolidationOutput, /guest dues reservations, privacy, retries and accounting passed/);
  assert.match(consolidationOutput, /effective mandates and live revocation passed/);
  console.log('Guest dues and effective mandate integration checks passed.');
  const operational = run(['-v','ON_ERROR_STOP=1','-f',path.join(root,'scripts','test-operational-pilot.sql')],undefined,databaseUrl);
  assert.match(operational,/Operational directory, sandbox provider and office checks passed/);
  console.log('Operational directory, sandbox provider and office checks passed.');
  const release = run(['-v','ON_ERROR_STOP=1','-f',path.join(root,'scripts','test-guest-rc1.sql')],undefined,databaseUrl);
  assert.match(release,/RC1 lease and retry, financial exceptions, scoped receipt and provider isolation checks passed/);
  console.log('RC1 lease and retry, financial exceptions, scoped receipt and provider isolation checks passed.');
  console.log('DUE_TEST_DB_RESULT=PASSED isolated_database=true');
} finally {
  run(['-v', 'ON_ERROR_STOP=1', '-c', `DROP DATABASE IF EXISTS "${dbName}"`]);
}

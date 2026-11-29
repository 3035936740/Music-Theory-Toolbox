import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const unitDir = new URL('../tests/unit/', import.meta.url);
const tests = readdirSync(unitDir)
  .filter((file) => file.endsWith('.test.mjs'))
  .map((file) => fileURLToPath(new URL(file, unitDir)));

const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...tests], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

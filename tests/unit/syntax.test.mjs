import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 界面模块不在逻辑测试里加载，语法错误会让整个面板打不开：每个 .js 都先过一遍 node --check
test('every module parses', () => {
  const failed = [];
  const sourceDir = new URL('../../src/', import.meta.url);
  const sources = readdirSync(sourceDir).filter((file) => file.endsWith('.js')).map((file) => new URL(file, sourceDir));
  const scripts = [...sources, new URL('../../sw.js', import.meta.url)];
  for (const file of scripts.map(fileURLToPath)) {
    try {
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    } catch (error) {
      failed.push(`${file}: ${String(error.stderr).split('\n').slice(0, 5).join(' ')}`);
    }
  }
  assert.deepEqual(failed, []);
});

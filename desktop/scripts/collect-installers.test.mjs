import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { collectInstallers } from './collect-installers.mjs';

test('collect only this version and preserve portable releases and checksums', t => {
  const root = mkdtempSync(join(tmpdir(), 'spk-collect-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bundle = join(root, 'bundle'), release = join(root, 'release'), deb = join(bundle, 'deb');
  mkdirSync(deb, { recursive: true });
  mkdirSync(release);
  const names = ['old.zip', 'SHA256SUMS.txt', 'SpektraLab_1.0.0_amd64.deb'];
  for (const name of names) writeFileSync(join(release, name), name);
  writeFileSync(join(deb, names[2]), 'stale build');
  assert.throws(() => collectInstallers(bundle, release, ['deb'], '1.0.1'), /No installers/);
  const current = 'SpektraLab_1.0.1_amd64.deb';
  writeFileSync(join(deb, current), 'revision 1');
  assert.deepEqual(collectInstallers(bundle, release, ['deb'], '1.0.1'), [current]);
  writeFileSync(join(deb, current), 'revision 2');
  collectInstallers(bundle, release, ['deb'], '1.0.1');
  assert.equal(readFileSync(join(release, current), 'utf8'), 'revision 2');
  for (const name of names) assert.equal(readFileSync(join(release, name), 'utf8'), name);
  assert.deepEqual(readdirSync(release).sort(), [...names, current].sort());
});

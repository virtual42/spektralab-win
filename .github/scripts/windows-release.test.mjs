import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkExistingRelease, findRelease, portableAssets, releaseInfo } from './windows-release.mjs';

test('only a manual dispatch on spektralab-win reaches release validation', () => {
  const publisher = fileURLToPath(new URL('./windows-release.mjs', import.meta.url));
  const cases = [
    ['workflow_dispatch', 'spektralab-win', /Missing source identity/],
    ['workflow_dispatch', 'Windows_Linux', /explicit dispatch/],
    ['workflow_dispatch', 'main', /explicit dispatch/],
    ['push', 'spektralab-win', /explicit dispatch/],
  ];
  for (const [event, branch, expected] of cases) {
    const env = { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_REF: 'refs/heads/' + branch, GITHUB_REPOSITORY: '', GITHUB_SHA: '' };
    const result = spawnSync(process.execPath, [publisher], { env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
  }
});

test('independent Windows tag and short title require all application versions to agree', () => {
  const root = mkdtempSync(join(tmpdir(), 'spk-release-'));
  try {
    mkdirSync(join(root, 'desktop/src-tauri'), { recursive: true });
    const version = '1.3.4-beta.3';
    writeFileSync(join(root, 'desktop/package.json'), JSON.stringify({ version }));
    writeFileSync(join(root, 'desktop/package-lock.json'), JSON.stringify({ version, packages: { '': { version } } }));
    writeFileSync(join(root, 'desktop/src-tauri/tauri.conf.json'), JSON.stringify({ version }));
    for (const path of ['Cargo.toml', 'Cargo.lock']) writeFileSync(join(root, 'desktop/src-tauri', path), 'name = "spektralab"\nversion = "' + version + '"\n');
    assert.deepEqual(releaseInfo(root), { version, tag: 'spektralab-windows-v1.3.4-beta.3', title: 'beta.3' });
    writeFileSync(join(root, 'desktop/src-tauri/tauri.conf.json'), '{"version":"1.3.4"}');
    assert.throws(() => releaseInfo(root), /versions disagree/);
    writeFileSync(join(root, 'desktop/package.json'), '{"version":"1.3.4"}');
    assert.throws(() => releaseInfo(root), /explicit Windows prerelease/);
  } finally {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'spk-release-'));
    rmSync(root, { recursive: true });
  }
});

const commit = 'a'.repeat(40), hash = 'b'.repeat(64);
const hashes = new Map([['app.zip', hash]]);
test('draft releases are located in the authenticated list and retained by ID', () => {
  const draft = { id: 443271016, tag_name: 'spektralab-windows-v1.3.4-beta.3', draft: true };
  assert.equal(findRelease([draft], draft.tag_name)?.id, 443271016);
  assert.equal(findRelease([draft], 'missing'), null);
  assert.throws(() => findRelease([draft, { ...draft, id: 2 }], draft.tag_name), /Multiple releases/);
});
test('published versions cannot be overwritten', () => {
  assert.throws(() => checkExistingRelease({ draft: false, target_commitish: commit, assets: [] }, commit, hashes), /already public/);
});
test('a draft from another commit cannot be reused', () => {
  assert.throws(() => checkExistingRelease({ draft: true, target_commitish: 'c'.repeat(40), assets: [] }, commit, hashes), /another source commit/);
});
test('resume accepts matching uploads and rejects changed or unexpected files', () => {
  const draft = { draft: true, target_commitish: commit, assets: [{ name: 'app.zip', digest: 'sha256:' + hash }] };
  assert.doesNotThrow(() => checkExistingRelease(draft, commit, hashes));
  assert.throws(() => checkExistingRelease({ ...draft, assets: [{ name: 'app.zip', digest: 'sha256:other' }] }, commit, hashes), /different assets/);
  assert.throws(() => checkExistingRelease({ ...draft, assets: [{ name: 'other.zip', digest: 'sha256:' + hash }] }, commit, hashes), /different assets/);
});


test('Windows release input is exactly the standard and full ZIP for the release version', () => {
  const version = '1.3.4-beta.4';
  const stem = 'SpektraLab-' + version + '-windows-x64-classic';
  const standard = stem + '-portable.zip', full = stem + '-offline-portable.zip';
  assert.deepEqual(portableAssets(version, [full, standard]), [standard, full]);
  for (const files of [[standard], [full, full], [standard, full, 'SpektraLab-setup.exe'],
    [standard, 'SpektraLab.msi'], [standard, full.replace(version, '1.3.4-beta.3')]]) {
    assert.throws(() => portableAssets(version, files), /both portable ZIPs/);
  }
});

test('the Windows Tauri build leaves application packaging to the portable packer', () => {
  const config = new URL('../../desktop/src-tauri/tauri.windows.conf.json', import.meta.url);
  const { bundle } = JSON.parse(readFileSync(config, 'utf8'));
  assert.equal(bundle.active, false);
  assert.deepEqual(bundle.targets, []);
});

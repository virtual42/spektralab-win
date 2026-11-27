// Build the Linux packages or both Windows x64 portable ZIPs.
// The Windows build consumes the staged engine host and the six verified model weights.
// See desktop/docs/WINDOWS-RELEASES.md for the build inputs and archive checks.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { collectInstallers } from './collect-installers.mjs';
import { windowsRustFlags } from './windows-rust-flags.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, '..');
const tauriDir = join(desktop, 'src-tauri');
const repo = resolve(desktop, '..');

function die(msg) {
  console.error(`package: ${msg}`);
  process.exit(1);
}

const args = process.argv.slice(2);
let which = args.shift();
if (which === 'win') which = 'windows';
const { values } = parseArgs({ args, options: {
  'host-dir': { type: 'string' }, models: { type: 'string' }, output: { type: 'string' },
} });
const buildDir = process.env.SPEKTRALAB_HOST_BUILD ?? join(repo, 'build');
const onWindows = process.platform === 'win32';
// A native Windows build is MSVC in CI, but this checkout has no MSVC tools.
// SPEKTRALAB_WIN_TOOLCHAIN=gnu selects the WinLibs GCC/MinGW path instead,
// with the same -gnu triple and staging a Linux/macOS cross build uses.
const winToolchain = process.env.SPEKTRALAB_WIN_TOOLCHAIN === 'gnu'
  ? 'gnu'
  : onWindows ? 'native' : process.env.SPEKTRALAB_WIN_TOOLCHAIN === 'msvc' ? 'msvc' : 'gnu';

const TARGETS = {
  linux: {
    hostDir: join(buildDir, 'host-linux-x64'),
    exe: 'spektralab-host',
    triple: 'x86_64-unknown-linux-gnu',
    bundles: 'deb,appimage',
    out: 'linux',
    extra: [],
  },
  windows: {
    hostDir: join(buildDir, 'host-win-x64'),
    exe: 'spektralab-host.exe',
    triple: winToolchain === 'gnu' ? 'x86_64-pc-windows-gnu' : 'x86_64-pc-windows-msvc',
    extra: winToolchain === 'msvc'
      ? ['--runner', 'cargo-xwin', '--target', 'x86_64-pc-windows-msvc']
      : ['--target', winToolchain === 'gnu' ? 'x86_64-pc-windows-gnu' : 'x86_64-pc-windows-msvc'],
  },
};

const t = TARGETS[which];
if (!t) die('usage: node scripts/package.mjs linux | windows [--host-dir DIR] [--models DIR --output DIR]');
if (which === 'linux' && (values.models || values.output)) die('--models and --output apply to Windows ZIPs');
t.hostDir = resolve(values['host-dir'] ?? process.env.SPEKTRALAB_HOST_DIR ?? t.hostDir);

const env = { ...process.env };
const version = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')).version;
const targetDir = env.CARGO_TARGET_DIR ? resolve(env.CARGO_TARGET_DIR) : join(tauriDir, 'target');
const tauriCli = fileURLToPath(import.meta.resolve('@tauri-apps/cli/tauri.js'));
const run = (script, args) => execFileSync(process.execPath, [script, ...args],
  { cwd: desktop, stdio: 'inherit', env, windowsHide: true });

/** Run a command quietly; null when it is missing or fails. */
function probe(cmd, cmdArgs) {
  try {
    return execFileSync(cmd, cmdArgs, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  } catch {
    return null;
  }
}

/** Cross-building Windows: put the right Rust first and check every tool before Tauri starts. */
function prepareWindowsCross() {
  const home = process.env.HOME ?? '';
  // rustup's proxies: ~/.cargo/bin (rustup-init), Homebrew's keg-only rustup.
  const rustupBins = [join(home, '.cargo', 'bin'), '/opt/homebrew/opt/rustup/bin', '/usr/local/opt/rustup/bin']
    .filter((d) => existsSync(join(d, 'rustup')));
  const extra = [...rustupBins];
  if (winToolchain === 'msvc') extra.push('/opt/homebrew/opt/llvm/bin', '/usr/local/opt/llvm/bin', '/usr/lib/llvm-18/bin');
  env.PATH = [...extra, env.PATH].join(delimiter);
  if (!probe('rustup', ['--version'])) die('rustup is not on PATH. Install it (brew install rustup, then rustup-init or `rustup default stable`).');
  const installed = (probe('rustup', ['target', 'list', '--installed']) ?? '').split(/\s+/);
  if (!installed.includes(t.triple)) die(`the Rust target ${t.triple} is not installed. Run: rustup target add ${t.triple}`);
  const rustc = probe('rustc', ['--print', 'sysroot']) ?? '';
  if (!rustc.includes('.rustup')) die(`rustc on PATH is not rustup's (${rustc || 'none'}); it would not have ${t.triple}.`);
  const tools = winToolchain === 'gnu' ? ['x86_64-w64-mingw32-gcc', 'x86_64-w64-mingw32-windres']
    : ['cargo-xwin', 'clang-cl', 'lld-link', 'llvm-rc'];
  for (const tool of tools) {
    if (!probe(tool, ['--version'])) die(`${tool} is not on PATH for ${t.triple}`);
  }
  if (winToolchain === 'gnu') {
    // Pin the linker and archiver so a Homebrew gcc/ld cannot be picked by accident.
    env.CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = env.CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER ?? 'x86_64-w64-mingw32-gcc';
    env.CC_x86_64_pc_windows_gnu = env.CC_x86_64_pc_windows_gnu ?? 'x86_64-w64-mingw32-gcc';
    env.AR_x86_64_pc_windows_gnu = env.AR_x86_64_pc_windows_gnu ?? 'x86_64-w64-mingw32-ar';
    env.WINDRES_x86_64_pc_windows_gnu = env.WINDRES_x86_64_pc_windows_gnu ?? 'x86_64-w64-mingw32-windres';
  }
}

function stageLinux() {
  const exe = join(t.hostDir, t.exe);
  const bin = join(tauriDir, 'binaries');
  const staging = join(tauriDir, 'host-staging');
  rmSync(bin, { recursive: true, force: true });
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });
  cpSync(exe, join(bin, `spektralab-host-${t.triple}`));
  cpSync(join(t.hostDir, 'engine'), join(staging, 'engine'), { recursive: true });
  if (existsSync(join(t.hostDir, 'licenses'))) cpSync(join(t.hostDir, 'licenses'), join(staging, 'licenses'), { recursive: true });
  else mkdirSync(join(staging, 'licenses'), { recursive: true });
  run(join(here, 'build-agent.mjs'), [staging, '--runtime']);
  const resources = { 'host-staging/engine': 'host/engine', 'host-staging/licenses': 'host/licenses', 'host-staging/agents': 'agents' };
  const conf = { bundle: { externalBin: ['binaries/spektralab-host'], resources } };
  const confPath = join(tauriDir, 'tauri.bundle.json');
  writeFileSync(confPath, JSON.stringify(conf, null, 2));
  return confPath;
}

/** Node v24.19.0's win-x64 node.exe for the bundled CLI, cached in desktop/.cache/ and checked
 * against the SHA-256 nodejs.org publishes (build-agent.mjs checks it again). */
function windowsNode() {
  const url = 'https://nodejs.org/dist/v24.19.0/win-x64/node.exe';
  const sha256 = '3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237';
  const file = join(desktop, '.cache', 'node-v24.19.0-win-x64', 'node.exe');
  const ok = () => existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex') === sha256;
  if (!ok()) {
    mkdirSync(dirname(file), { recursive: true });
    console.log(`package: fetching ${url}`);
    execFileSync('curl', ['-fsSL', '--retry', '3', '-o', file, url], { stdio: 'inherit' });
    if (!ok()) { rmSync(file, { force: true }); die(`${url} did not match its published SHA-256`); }
  }
  return file;
}

// The pinned crate provides the same x64 loader for native and cross builds.
function windowsLoader() {
  const registry = join(env.CARGO_HOME || join(homedir(), '.cargo'), 'registry', 'src');
  for (const index of readdirSync(registry)) {
    const file = join(registry, index, 'webview2-com-sys-0.39.1', 'x64', 'WebView2Loader.dll');
    if (existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex')
        === '86545b66cdb0603bc26b626fb9ad610cb6e71f28d468f5ea66df23b03dda96d5') return file;
  }
  throw Error('The pinned x64 WebView2Loader.dll is missing from the Cargo registry');
}

function packageWindows() {
  const models = resolve(values.models ?? env.SPEKTRALAB_MODELS_DIR ?? join(buildDir, 'windows-models'));
  if (!existsSync(models)) die(`no model directory at ${models}. Stage the six weights or pass --models`);
  if (!onWindows) prepareWindowsCross();
  env.CARGO_TARGET_DIR = targetDir;
  env.CARGO_ENCODED_RUSTFLAGS = windowsRustFlags(repo, env, t.triple);
  run(tauriCli, ['build', '--no-bundle', ...t.extra]);
  const stage = mkdtempSync(join(targetDir, 'portable-'));
  try {
    cpSync(join(targetDir, t.triple, 'release', 'spektralab.exe'), join(stage, 'spektralab.exe'));
    cpSync(join(t.hostDir, t.exe), join(stage, t.exe));
    cpSync(join(t.hostDir, 'engine'), join(stage, 'host', 'engine'), { recursive: true });
    if (existsSync(join(t.hostDir, 'licenses'))) {
      cpSync(join(t.hostDir, 'licenses'), join(stage, 'host', 'licenses'), { recursive: true });
    }
    cpSync(windowsLoader(), join(stage, 'WebView2Loader.dll'));
    if (!onWindows) env.SPEKTRALAB_NODE_RUNTIME ??= windowsNode();
    run(join(here, 'build-agent.mjs'), [stage, '--runtime', '--target=win32']);
    run(join(repo, '.github/scripts/windows-portable.mjs'), ['--stage', stage, '--models', models,
      ...(values.output ? ['--output', resolve(values.output)] : [])]);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (!existsSync(join(t.hostDir, t.exe)) || !existsSync(join(t.hostDir, 'engine'))) {
  die(`missing ${t.exe} or engine/ in ${t.hostDir}. Build the engine host first or pass --host-dir`);
}
if (which === 'windows') {
  packageWindows();
} else {
  env.NO_STRIP ??= 'true'; // linuxdeploy's strip cannot read newer ELF notes
  const conf = stageLinux();
  run(tauriCli, ['build', '--config', conf, '--bundles', t.bundles, ...t.extra]);
  const found = collectInstallers(join(targetDir, 'release', 'bundle'), join(desktop, 'release', t.out), t.bundles.split(','), version);
  console.log('package: wrote\n  ' + found.join('\n  '));
}

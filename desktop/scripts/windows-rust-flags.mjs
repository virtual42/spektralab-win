import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Cargo accepts unit separators here, so a builder's name may contain spaces.
export function windowsRustFlags(repo, env = process.env, triple = '') {
  const previous = env.CARGO_ENCODED_RUSTFLAGS ?? (env.RUSTFLAGS || '').trim().split(/\s+/).filter(Boolean).join('\x1f');
  const flags = previous ? previous.split('\x1f') : [];
  for (const [dir, mapped] of [[homedir(), '/build/user'], [repo, '/build/source'], [env.CARGO_HOME || resolve(homedir(),'.cargo'), '/build/cargo'], [env.RUSTUP_HOME || resolve(homedir(),'.rustup'), '/build/rust']]) {
    if (!dir) continue;
    for (const spelling of new Set([resolve(dir), resolve(dir).replaceAll('\\', '/')])) {
      flags.push('--remap-path-prefix=' + spelling + '=' + mapped);
    }
  }
  if (triple.endsWith('-msvc')) flags.push('-C', 'link-arg=/PDBALTPATH:%_PDB%');
  return flags.join('\x1f');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.stdout.write(windowsRustFlags(resolve(process.argv[2] || '.')));


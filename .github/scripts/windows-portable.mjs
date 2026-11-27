// Shared entrypoint for CI and local portable build staging.
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
if (!args.includes('--models') && process.env.SPEKTRALAB_MODELS_DIR) args.push('--models',process.env.SPEKTRALAB_MODELS_DIR);
if (process.env.GITHUB_SHA) args.push('--commit',process.env.GITHUB_SHA,'--require-clean');
execFileSync(process.platform==='win32'?'python':'python3', [join(root,'.github/scripts/windows_portable.py'),'build',...args], {stdio:'inherit',windowsHide:true});

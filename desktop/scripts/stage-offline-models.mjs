// Explicit build-time provisioning; the desktop app never invokes this script.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, copyFile, mkdtemp } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const [cache, destination, flag] = process.argv.slice(2);
if (!cache || !destination || (flag && flag !== '--fetch')) throw Error('Usage: stage-offline-models.mjs CACHE OUTPUT [--fetch]');
const manifest = join(repo, 'engine/host/models/windows-smart-masks.json');
const { models } = JSON.parse(await readFile(manifest, 'utf8'));
async function valid(path, model) {
  if (!(await stat(path).catch(() => null))?.isFile() || (await stat(path)).size !== model.bytes) return false;
  const hash=createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex') === model.sha256;
}
await mkdir(destination,{recursive:true});
execFileSync(process.platform==='win32'?'python':'python3',[join(repo,'.github/scripts/windows_portable.py'),'model-notices','--output',destination],{windowsHide:true,stdio:'inherit'});
const temp = await mkdtemp(join(destination,'.weights-'));
try {
  for (const m of models) {
    const out = join(destination,m.path);
    if (await valid(out,m)) continue;
    const staged = join(temp,m.file);
    const candidates = [join(cache,m.path),join(cache,m.file),join(cache,'Models',m.file)];
    let local;
    for (const p of candidates) if (await valid(p,m)) { local=p; break; }
    if (local) await copyFile(local,staged);
    else {
      if (flag !== '--fetch') throw Error('Verified model is missing: '+m.file);
      const r=await fetch(m.source,{signal:AbortSignal.timeout(1800000)});
      if (!r.ok || !r.body || new URL(r.url).protocol!=='https:') throw Error('Download failed: '+m.file);
      let size=0;
      const limit=new Transform({transform(chunk,_encoding,cb){
        size+=chunk.length; cb(size>m.bytes?Error('Unexpected model size'):null,chunk);
      }});
      await pipeline(Readable.fromWeb(r.body),limit,createWriteStream(staged,{flags:'wx'}));
    }
    if (!await valid(staged,m)) throw Error('Wrong checksum: '+m.file);
    await mkdir(dirname(out),{recursive:true});
    await rename(staged,out);
  }
} finally { await rm(temp,{recursive:true,force:true}); }

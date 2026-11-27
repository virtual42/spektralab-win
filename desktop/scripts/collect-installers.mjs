import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Tauri's build cache can contain installers for older versions and targets.
export function collectInstallers(bundle, release, kinds, version) {
  const files = new Map();
  for (const kind of kinds) {
    const folder = join(bundle, kind);
    if (!existsSync(folder)) continue;
    for (const entry of readdirSync(folder, {withFileTypes: true})) {
      const name = entry.name;
      if (!entry.isFile() || !name.includes('_' + version + '_') ||
          !/\.(deb|AppImage)$/i.test(name)) continue;
      const source = join(folder, name);
      if (!statSync(source).size || files.has(name)) throw Error('Invalid installer: ' + name);
      files.set(name, source);
    }
  }
  if (!files.size) throw Error('No installers for version ' + version + ' in ' + bundle);
  mkdirSync(release, {recursive: true});
  const staging = mkdtempSync(join(release, '.collect-'));
  const published = [];
  const backups = join(staging, 'backups');
  try {
    mkdirSync(backups);
    for (const [name, source] of files) {
      copyFileSync(source, join(staging, name));
      if (existsSync(join(release, name))) copyFileSync(join(release, name), join(backups, name));
    }
    for (const name of files.keys()) {
      renameSync(join(staging, name), join(release, name));
      published.push(name);
    }
  } catch (error) {
    for (const name of published.reverse()) {
      if (existsSync(join(backups, name))) renameSync(join(backups, name), join(release, name));
      else rmSync(join(release, name));
    }
    throw error;
  } finally {
    rmSync(staging, {recursive: true, force: true});
  }
  return [...files.keys()];
}

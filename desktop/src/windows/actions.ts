import type { RecentItem } from '../state/recent';
// actions.ts — commands shared by the menu, the keys and the buttons.

import { tz } from '../i18n';
import { platform } from '../platform';
import { PHOTO_PICKER_EXTENSIONS } from '../shared/fileTypes';
import { host } from '../host/client';
import { flushSave, openFolder, openPaths, pairComplete, sessionStore, setPages } from '../state/session';

export async function openRecent(item: RecentItem) {
  if (sessionStore.getState().batchExporting) return;
  if (item.kind === 'project') { await openPaths([item.path]); return; }
  const {libraryView} = await import('../state/library');
  libraryView('develop');
  if (item.kind === 'folder') await openFolder(item.path, { rawOnly:item.rawOnly });
  else await openPaths(item.paths, { restore:item });
}

export async function openDialog() {
  if (sessionStore.getState().batchExporting) return;
  const dir = await platform().pickFolder(tz('Open a folder of photographs', '打开照片文件夹'));
  if (dir) await openFolder(dir, { prompt: true });
}

export async function openFilesDialog() {
  if (sessionStore.getState().batchExporting) return;
  const files = await platform().pickFiles(tz('Open photographs', '打开照片'));
  if (files.length) await openPaths(files);
}

let pendingImport: Promise<void> = Promise.resolve();

export async function importPhotos() {
  if (sessionStore.getState().batchExporting) return;
  const files = await platform().pickFiles(tz('Add photographs to this queue', '向当前队列追加照片'));
  const photos = files.filter(path => PHOTO_PICKER_EXTENSIONS.includes(path.split('.').pop()?.toLowerCase() ?? ''));
  if (!photos.length) return;
  const append = pendingImport.then(() => openPaths(photos, { appendFiles: true, keepSelection: true }));
  pendingImport = append.catch(() => {});
  await append;
}

export async function revealSettings() {
  const sel = sessionStore.getState().selection;
  if (!sel) return;
  await flushSave();
  try {
    await platform().reveal(await platform().sidecarPath(sel));
  } catch {
    const p = await platform().appPaths();
    await platform().reveal(p.sidecars);
  }
}

export async function restartHost() {
  await host().restart();
}

export function openExport() {
  if (sessionStore.getState().selection && pairComplete()) setPages({ exportOpen: true });
}

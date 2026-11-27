import { platform } from '../platform';
import { decodeHistory, encodeHistory, type EditSnapshot } from '@shared/history';

const blocked = new Set<string>();
export function clearedHistory() { blocked.clear(); }
export async function historyName(path: string): Promise<string> {
  const normalized = /^[a-z]:[\\/]/i.test(path) ? path.replaceAll('\\', '/').toLowerCase() : path;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('') + '.json';
}
export async function loadHistory(path: string, current: EditSnapshot) {
  if (!platform().storeRead) return { undo: [], redo: [] };
  try {
    const history = decodeHistory(await platform().storeRead('History', await historyName(path)), current);
    blocked.delete(path); return history;
  } catch (e) { blocked.add(path); throw e; }
}
export async function saveHistory(path: string, current: EditSnapshot, undo: EditSnapshot[], redo: EditSnapshot[]) {
  if (blocked.has(path) || !platform().storeWrite) return;
  await platform().storeWrite('History', await historyName(path), encodeHistory(current, undo, redo));
}

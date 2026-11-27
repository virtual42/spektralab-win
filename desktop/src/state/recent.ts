import { tf } from '../i18n';

export type RecentItem =
  | { kind: 'folder'; path: string; rawOnly: boolean }
  | { kind: 'project'; path: string }
  | { kind: 'photos'; paths: string[]; active: string };

export function pathKey(path: string) {
  const normalized = path.replaceAll('\\', '/').replace(/^\/\/\?\/UNC\//i, '//').replace(/^\/\/\?\//, '').replace(/\/+$/, '');
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function recentKey(item: RecentItem): string {
  return item.kind + JSON.stringify(item.kind === 'photos' ? item.paths.map(pathKey).sort() : pathKey(item.path));
}

export function recentLabel(item: RecentItem, full = false) {
  const label = (path: string) => full ? path : path.replace(/^.*[\\/]/, '') || path;
  if (item.kind !== 'photos') return label(item.path);
  const first = label(item.paths[0]!);
  return item.paths.length === 1 ? first : tf('{{first}} · {{count}} photos', '{{first}} 等 {{count}} 张照片', { first, count: item.paths.length });
}

export function validRecent(value: unknown): value is RecentItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<RecentItem>;
  if (item.kind === 'folder' || item.kind === 'project') return typeof item.path === 'string' && !!item.path && (item.kind !== 'folder' || typeof item.rawOnly === 'boolean');
  return item.kind === 'photos' && Array.isArray(item.paths) && item.paths.length > 0 &&
    item.paths.every(p => typeof p === 'string' && !!p) && typeof item.active === 'string' && item.paths.includes(item.active);
}

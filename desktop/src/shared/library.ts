import type { FileMetadata } from './protocol';
import type { FileEntry } from '../platform';

export const LABEL_COLORS = ['none', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink'] as const;
export type LabelColor = typeof LABEL_COLORS[number];
export const LABEL_NAMES = ['无色标', '红', '橙', '黄', '绿', '蓝', '紫', '粉'];
export interface LibraryAsset extends FileEntry {
  id: string; source: string; variantOf?: string; rating: number; color: LabelColor; keywords: string[];
  favorite: boolean; metadata: FileMetadata; importId: string; importedAt: string; offline?: boolean; folderId?: string;
}
export interface LibraryNode { id: string; name: string; kind: 'project' | 'group' | 'album'; parent: string | null; assets: string[]; favorite: boolean }
export interface LibraryFolder { id: string; name: string; path: string; managed?: boolean }
export interface TablePlacement { id: string; asset: string; x: number; y: number; width: number; height: number; angle: number }
export interface LightTable { id: string; name: string; width: number; height: number; background: string; placements: TablePlacement[] }
export interface LibraryDocument {
  schemaVersion: 1; id: string; name: string; kind: 'catalog' | 'session'; revision: number;
  assets: LibraryAsset[]; nodes: LibraryNode[]; folders: LibraryFolder[];
  imports: { id: string; time: string; mode: string; count: number }[]; tables: LightTable[];
  captureOneSources?: { uuid: string; source: string; mode: 'reference' | 'copy'; kind?: 'session' }[];
}
export interface LibraryReply { path: string; document: LibraryDocument }
export interface LibraryFilter {
  search: string; rating: number; color: LabelColor | ''; camera: string; lens: string; type: string;
  after: string; before: string; favorite: boolean; offline: boolean; node: string; folder: string; importId: string;
  sort: 'name' | 'rating' | 'date' | 'import'; descending: boolean;
}
export const LIBRARY_FILTER: LibraryFilter = { search: '', rating: 0, color: '', camera: '', lens: '', type: '', after: '', before: '', favorite: false, offline: false, node: '', folder: '', importId: '', sort: 'name', descending: false };
export const imageExtension = (a: LibraryAsset) => (a.source.split('.').pop() ?? '').toLowerCase();
export const captureDate = (a: LibraryAsset) => a.metadata.datetime_original?.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3').slice(0, 10) ?? new Date(a.mtime_ms).toISOString().slice(0, 10);
export function libraryAssets(doc: LibraryDocument, f: LibraryFilter): LibraryAsset[] {
  const names = f.search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const descendants = new Set([f.node]);
  if (f.node) {
    for (let i = 0; i < doc.nodes.length; i++) for (const n of doc.nodes) if (n.parent && descendants.has(n.parent)) descendants.add(n.id);
  }
  const members = new Set(doc.nodes.filter(n => descendants.has(n.id)).flatMap(n => n.assets));
  return doc.assets.filter(a => {
    const haystack = [a.name, ...a.keywords, a.metadata.make, a.metadata.model, a.metadata.lens].join(' ').toLocaleLowerCase();
    return names.every(s => haystack.includes(s)) && a.rating >= f.rating && (!f.color || a.color === f.color)
      && (!f.camera || a.metadata.model === f.camera) && (!f.lens || a.metadata.lens === f.lens) && (!f.type || imageExtension(a) === f.type)
      && (!f.after || captureDate(a) >= f.after) && (!f.before || captureDate(a) <= f.before)
      && (!f.favorite || a.favorite) && (!f.offline || a.offline) && (!f.node || members.has(a.id))
      && (!f.folder || a.folderId === f.folder) && (!f.importId || a.importId === f.importId);
  }).sort((a, b) => {
    const result = f.sort === 'rating' ? a.rating - b.rating : f.sort === 'date' ? captureDate(a).localeCompare(captureDate(b))
      : f.sort === 'import' ? a.importedAt.localeCompare(b.importedAt) : a.name.localeCompare(b.name, undefined, { numeric: true });
    return (result || a.id.localeCompare(b.id)) * (f.descending ? -1 : 1);
  });
}

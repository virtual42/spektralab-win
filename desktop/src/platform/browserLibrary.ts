// Browser harness only. Native storage, import and relinking are tested in library.rs.
import type { LibraryReply, LibraryAsset, LibraryDocument, LibraryNode } from '@shared/library';
import type { FileEntry } from './index';

export async function browserLibrary(request: Record<string, unknown>, expand: (paths: string[]) => Promise<FileEntry[]>): Promise<unknown> {
  const op = String(request.op), path = String(request.path);
  const read = (key: string) => JSON.parse(localStorage.getItem(key) ?? 'null');
  const recent = (read('library:recent') ?? []) as string[];
  if (op === 'recent') return recent;
  let document = read('library:' + path) as LibraryDocument | null;
  if (op === 'create') {
    if (document) throw new Error('Destination already exists');
    document = { schemaVersion: 1, id: crypto.randomUUID(), name: path.split('/').pop()!, kind: path.endsWith('.spksession') ? 'session' : 'catalog', revision: 1, assets: [], nodes: [], folders: [], imports: [], tables: [] };
  }
  if (!document) throw new Error('Catalogue not found');
  if (op === 'import') {
    const importId = crypto.randomUUID(), entries = await expand(request.files as string[]);
    let count = 0;
    for (const e of entries) {
      if (document.assets.some(a => a.source === e.path)) continue;
      document.assets.push({ ...e, id: crypto.randomUUID(), source: e.path, metadata: {}, keywords: [], rating: 0, color: 'none', favorite: false, importedAt: String(Date.now()), importId }); count++;
    }
    document.imports.push({ id: importId, time: String(Date.now()), mode: String(request.mode), count });
  } else if (op === 'table_save') {
    const table = request.table as LibraryDocument['tables'][number];
    const index = document.tables.findIndex(t => t.id === table.id);
    if (index >= 0) document.tables[index] = structuredClone(table); else document.tables.push(structuredClone(table));
  } else if (op === 'asset_update') {
    const a = document.assets.find(a => a.id === request.id); if (!a) throw new Error('Unknown asset');
    Object.assign(a, request.patch);
  } else if (op === 'variant') {
    const a = document.assets.find(a => a.id === request.id); if (!a) throw new Error('Unknown asset');
    const id = crypto.randomUUID(), variant = `${path}/Variants/${id}-${a.source.split('/').pop()}.spkvariant`;
    const sidecar = localStorage.getItem('sidecar:' + a.path); if (sidecar) localStorage.setItem('sidecar:' + variant, sidecar);
    document.assets.push({ ...a, id, path: variant, variantOf: a.variantOf ?? a.id, name: String(request.name) } as LibraryAsset);
  } else if (op === 'node_add') {
    document.nodes.push({ id: crypto.randomUUID(), name: String(request.name), kind: request.kind as LibraryNode['kind'], parent: request.parent as string | null, assets: [], favorite: false });
  } else if (op === 'node_update') {
    const n = document.nodes.find(n => n.id === request.id); if (!n) throw new Error('Unknown collection');
    for (const k of ['name', 'assets', 'favorite'] as const) if (request[k] !== undefined) Object.assign(n, { [k]: request[k] });
  } else if (op === 'asset_remove') {
    document.assets = document.assets.filter(a => a.id !== request.id);
  } else if (!['get', 'open', 'create', 'sync'].includes(op)) throw new Error('This operation requires the native application');
  document.revision++;
  localStorage.setItem('library:' + path, JSON.stringify(document));
  if (op === 'create' || op === 'open') localStorage.setItem('library:recent', JSON.stringify([path, ...recent.filter(p => p !== path)].slice(0, 12)));
  return { path, document } satisfies LibraryReply;
}

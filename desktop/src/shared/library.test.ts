import { describe, expect, it } from 'vitest';
import { libraryAssets, LIBRARY_FILTER, type LibraryAsset, type LibraryDocument, type LightTable } from './library';
import { contactSheet, scattered } from './lightTable';
const a = (id: string, rating: number, extra: Partial<LibraryAsset> = {}): LibraryAsset => ({ id, name: `Image ${id}`, path: `/${id}.png`, source: `/${id}.png`, size: 1, mtime_ms: 0, metadata: {}, keywords: [], rating, color: 'none', favorite: false, importId: 'first', importedAt: '1', ...extra });
const doc: LibraryDocument = { id: 'library', name: 'Fixture', schemaVersion: 1, kind: 'catalog', revision: 1, folders: [], imports: [], tables: [], assets: [a('1', 5, { metadata: { model: 'Camera A', datetime_original: '2026:11:01 12:00:00' }, keywords: ['portrait'], color: 'red' }), a('2', 1, { offline: true }), a('3', 4, { favorite: true })], nodes: [{ id: 'p', name: 'Project', kind: 'project', parent: null, assets: [], favorite: false }, { id: 'album', name: 'Album', kind: 'album', parent: 'p', assets: ['1'], favorite: false }] };
describe('library queries and physical layouts', () => {
  it('combines searchable metadata, rating, date and collection descendants', () => {
    expect(libraryAssets(doc, { ...LIBRARY_FILTER, node: 'p', search: 'portrait camera', rating: 4, color: 'red', after: '2026-11-01', before: '2026-11-02' }).map(a => a.id)).toEqual(['1']);
    expect(libraryAssets(doc, { ...LIBRARY_FILTER, offline: true }).map(a => a.id)).toEqual(['2']);
    expect(libraryAssets(doc, { ...LIBRARY_FILTER, sort: 'rating', descending: true }).map(a => a.id)).toEqual(['1', '3', '2']);
  });
  it('fits contact sheets inside margins while preserving each image aspect and leaves the saved original intact', () => {
    const table: LightTable = { id: 'table', name: 'Test', width: 297, height: 210, background: '#fff', placements: Array.from({ length: 17 }, (_, i) => ({ id: String(i), asset: String(i), x: 0, y: 0, width: i % 2 ? 24 : 36, height: i % 2 ? 36 : 24, angle: 9 })) };
    const arranged = contactSheet(table);
    arranged.placements.forEach((p, i) => {
      expect(p.x - p.width / 2).toBeGreaterThanOrEqual(10 - 1e-8); expect(p.y - p.height / 2).toBeGreaterThanOrEqual(10 - 1e-8);
      expect(p.x + p.width / 2).toBeLessThanOrEqual(287 + 1e-8); expect(p.y + p.height / 2).toBeLessThanOrEqual(200 + 1e-8);
      expect(p.width / p.height).toBeCloseTo(table.placements[i]!.width / table.placements[i]!.height); expect(p.angle).toBe(0);
    });
    expect(table.placements[0]!.angle).toBe(9); expect(scattered(table)).toEqual(scattered(table));
  });
});

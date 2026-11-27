import { pickRange } from '../shared/selection';
import { tl } from '../i18n';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { platform } from '../platform';
import { LIBRARY_FILTER, type LibraryFilter, type LibraryReply } from '@shared/library';
import { rememberItem, settingsStore } from './settings';
import { recentKey, type RecentItem } from './recent';
import { host } from '../host/client';

interface LibraryState { tableFrom: 'develop' | 'library'; view: 'develop' | 'library' | 'table'; library: LibraryReply | null; recent: string[]; filter: LibraryFilter; busy: boolean; error: string | null; selected: string[]; pickAnchor: string | null }
export const libraryStore = createStore<LibraryState>(() => ({ tableFrom:'develop', view: 'develop', library: null, recent: [], filter: { ...LIBRARY_FILTER }, busy: false, error: null, selected: [], pickAnchor: null }));
export const useLibrary = <T,>(selector: (s: LibraryState) => T) => useStore(libraryStore, selector);
export function libraryView(view: LibraryState['view']) { libraryStore.setState(s => ({ view, tableFrom:view === 'table' && s.view !== 'table' ? s.view : s.tableFrom })); }
export function libraryFilter(patch: Partial<LibraryFilter>) { libraryStore.setState(s => ({ filter: { ...s.filter, ...patch } })); }
let queue = Promise.resolve();
export function libraryCall(op: string, args: Record<string, unknown> = {}): Promise<LibraryReply | null> {
  const path = args.path ?? libraryStore.getState().library?.path;
  let result: LibraryReply | null = null;
  const work = queue.then(async () => {
    libraryStore.setState({ busy: true, error: null });
    try {
      const value = await platform().libraryCall({ op, path, ...args });
      if (op === 'recent') {
        const recent = value as string[];
        libraryStore.setState({recent});
        const prefs = settingsStore.getState();
        if (!prefs.migratedRecentProjects) {
          const known = new Set(prefs.recentItems.map(recentKey));
          const projects = recent.map((path): RecentItem => ({kind:'project', path})).filter(item => !known.has(recentKey(item)));
          prefs.set('recentItems', [...prefs.recentItems, ...projects].slice(0,12));
          prefs.set('migratedRecentProjects', true);
        }
        return;
      }
      result = value as LibraryReply;
      if (!result || result.document?.schemaVersion !== 1) throw new Error(tl("不支持的图库格式"));
      if (op === 'open' || op === 'create') rememberItem({kind:'project', path:result.path});
      const moved = libraryStore.getState().library?.path !== result.path;
      libraryStore.setState({ library: result, ...(moved ? { filter: { ...LIBRARY_FILTER }, selected: [], pickAnchor: null } : {}) });
    } catch (e) { libraryStore.setState({ error: String(e) }); throw e; }
    finally { libraryStore.setState({ busy: false }); }
  });
  queue = work.catch(() => {});
  return work.then(() => result);
}
let metadataGeneration = 0;
export function cancelMetadataRead() { metadataGeneration++; }
export async function readLibraryMetadata() {
  const generation = ++metadataGeneration, lib = libraryStore.getState().library;
  if (!lib) return;
  for (const asset of lib.document.assets) {
    if (generation !== metadataGeneration || libraryStore.getState().library?.path !== lib.path) return;
    if (asset.offline || (asset.metadata as unknown as { _read?: boolean })._read) continue;
    try {
      const probe = await host().probe(asset.path);
      if (generation !== metadataGeneration || libraryStore.getState().library?.path !== lib.path) return;
      await libraryCall('asset_update', { path: lib.path, id: asset.id, patch: { metadata: { ...probe.metadata, _read: true } } });
    } catch { /* An unreadable source remains in the catalogue for relinking. */ }
  }
}

export function libraryPick(order: string[], target: string, additive: boolean, extend: boolean) {
  const s=libraryStore.getState();
  const next=pickRange(order,s.selected,s.pickAnchor,target,additive,extend);
  libraryStore.setState({selected:next.picked,pickAnchor:next.anchor});
}

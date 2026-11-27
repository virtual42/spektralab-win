import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { platform } from '../platform';
import type { WatermarkAsset } from '../shared/watermarks';
interface State { assets: WatermarkAsset[]; loaded: boolean; error: string | null; readonly: boolean }
const store = createStore<State>(() => ({ assets: [], loaded: false, error: null, readonly: false }));
let loading: Promise<void> | null = null;
let pending = Promise.resolve();
export const useWatermarkLibrary = () => useStore(store);
export function loadWatermarkLibrary(): Promise<void> {
  if (store.getState().loaded) return Promise.resolve();
  return loading ??= (async () => {
    try {
      const value = await platform().storeRead('Watermarks', 'library.json');
      if (value !== null) {
        const raw = value as { version: unknown; assets: unknown };
        if (raw.version !== 1 || !Array.isArray(raw.assets) || raw.assets.some(a => !a || typeof a.id !== 'string' || typeof a.name !== 'string' || typeof a.path !== 'string')) throw new Error('Unsupported or damaged watermark library');
        store.setState({ assets: raw.assets as WatermarkAsset[] });
      }
      store.setState({ loaded: true });
    } catch (error) { store.setState({ loaded: true, readonly: true, error: String(error) }); }
  })();
}
function write(change: (assets: WatermarkAsset[]) => WatermarkAsset[]): Promise<void> {
  const operation = pending.then(async () => {
    await loadWatermarkLibrary();
    if (store.getState().readonly) throw new Error(store.getState().error ?? 'Watermark library is read-only');
    const assets = change(store.getState().assets);
    await platform().storeWrite('Watermarks', 'library.json', { version: 1, assets });
    store.setState({ assets, error: null });
  });
  pending = operation.catch(() => {});
  return operation;
}
export async function importWatermark(file: File): Promise<WatermarkAsset> {
  if (file.size > 32 * 1024 * 1024) throw new Error('PNG must be under 32 MB');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const path = await platform().watermarkImport([...bytes]);
  const asset = { id: crypto.randomUUID(), name: file.name.replace(/\.png$/i, ''), path };
  await write(assets => [...assets, asset]);
  return asset;
}
export const renameWatermark = (id: string, name: string) => write(assets => {
  const title = name.trim(); if (!title) throw new Error('Enter a watermark name');
  return assets.map(a => a.id === id ? { ...a, name: title } : a);
});
// Keep managed PNGs: another photo/variant may still reference them.
export const removeWatermark = (id: string) => write(assets => assets.filter(a => a.id !== id));

// Local look presets, following Mac 2.4.1 PresetStore.swift. Export recipes
// are a separate store. Inject storage so tests never touch the user's data.
import { createStore } from 'zustand/vanilla';
import { CLIPBOARD_GROUPS, encodeSettingsClip, type SettingsClip, type ClipboardGroup } from '@shared/clipboard';
import { decodeSidecar } from '@shared/sidecar';
import { platform } from '../platform';

export type PresetError = 'read' | 'write' | 'name' | 'duplicate' | 'groups' | null;
export interface LookPreset { id: string; name: string; clip: SettingsClip; raw: Record<string, unknown> }
interface Storage { read(): Promise<unknown>; write(value: unknown): Promise<void> }
interface Deleted { preset: LookPreset; index: number }
export interface LookPresetState {
  presets: LookPreset[]; ready: boolean; writable: boolean; busy: boolean; error: PresetError;
  deleted: Deleted | null;
  load(): Promise<void>;
  save(name: string, clip: SettingsClip): Promise<string | null>;
  rename(id: string, name: string): Promise<boolean>;
  remove(id: string): Promise<boolean>;
  restore(): Promise<boolean>;
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const validName = (v: string) => Array.from(v.trim()).slice(0, 80).join('');
const sameName = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

export function createLookPresetStore(storage: Storage) {
  let raw: Record<string, unknown> = {};
  return createStore<LookPresetState>((set, get) => {
    const commit = async (next: LookPreset[], deleted = get().deleted): Promise<boolean> => {
      if (!get().writable || get().busy) return false;
      set({ busy: true });
      const value = { ...raw, version: 1, presets: next.map(p => ({ ...p.raw, id: p.id, name: p.name,
        // A rename changes no settings. Preserve unknown fields and the
        // original clip verbatim instead of re-encoding a newer schema.
        clip: p.raw.clip ?? encodeSettingsClip(p.clip),
      })) };
      try {
        await storage.write(value);
        raw = value; set({ presets: next, deleted, busy: false, error: null }); return true;
      } catch { set({ busy: false, error: 'write' }); return false; }
    };
    const nameFor = (draft: string, except?: string) => {
      const name = validName(draft);
      if (!name) { set({ error: 'name' }); return null; }
      if (get().presets.some(p => p.id !== except && sameName(p.name, name))) { set({ error: 'duplicate' }); return null; }
      return name;
    };
    return {
      presets: [], ready: false, writable: false, busy: false, error: null, deleted: null,
      async load() {
        if (get().ready || get().busy) return;
        set({ busy: true });
        try {
          const data = await storage.read();
          if (data == null) { set({ ready: true, writable: true, busy: false }); return; }
          if (!object(data) || data.version !== 1 || !Array.isArray(data.presets)) throw new Error('Unsupported presets');
          const ids = new Set<string>();
          const presets = data.presets.map((p: unknown): LookPreset => {
            if (!object(p) || typeof p.id !== 'string' || !p.id || ids.has(p.id) || typeof p.name !== 'string' || !p.name.trim()
              || !object(p.clip) || !Array.isArray(p.clip.groups) || !p.clip.groups.length || !object(p.clip.settings)
              || p.clip.settings.schemaVersion !== 3
              || p.clip.groups.some(g => !CLIPBOARD_GROUPS.includes(g as ClipboardGroup))) throw new Error('Invalid preset');
            ids.add(p.id);
            return { id: p.id, name: p.name, raw: p, clip: { groups: [...new Set(p.clip.groups)] as ClipboardGroup[],
              settings: decodeSidecar(p.clip.settings), sourceName: p.name } };
          });
          raw = data; set({ presets, ready: true, writable: true, busy: false, error: null });
        } catch { set({ ready: true, writable: false, busy: false, error: 'read' }); }
      },
      async save(draft, clip) {
        if (!get().writable || get().busy) return null;
        const name = nameFor(draft); if (!name) return null;
        if (!clip.groups.length) { set({ error: 'groups' }); return null; }
        const encoded = encodeSettingsClip(clip);
        const preset: LookPreset = { id: crypto.randomUUID(), name, raw: { clip: encoded },
          clip: { groups: encoded.groups, settings: decodeSidecar(encoded.settings), sourceName: name } };
        return await commit([...get().presets, preset]) ? preset.id : null;
      },
      async rename(id, draft) {
        if (!get().presets.some(p => p.id === id)) return false;
        const name = nameFor(draft, id); if (!name) return false;
        return commit(get().presets.map(p => p.id === id ? { ...p, name, clip: { ...p.clip, sourceName: name } } : p));
      },
      async remove(id) {
        const index = get().presets.findIndex(p => p.id === id); if (index < 0) return false;
        const preset = get().presets[index]!;
        return commit(get().presets.filter(p => p.id !== id), { preset, index });
      },
      async restore() {
        const deleted = get().deleted; if (!deleted) return false;
        if (!nameFor(deleted.preset.name)) return false;
        const next = [...get().presets]; next.splice(deleted.index, 0, deleted.preset);
        return commit(next, null);
      },
    };
  });
}

export const lookPresets = createLookPresetStore({
  read: () => platform().storeRead('Looks', 'look-presets.json'),
  write: value => platform().storeWrite('Looks', 'look-presets.json', value),
});

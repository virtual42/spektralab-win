import { describe, expect, it, vi } from 'vitest';
import { createLookPresetStore } from './lookPresets';
import { newSidecar } from '@shared/sidecar';
import type { SettingsClip } from '@shared/clipboard';

const clip = (): SettingsClip => {
  const settings = structuredClone(newSidecar()); settings.adjustments.vibrance = 35;
  return { groups: ['colour'], settings, sourceName: 'private-photo' };
};
function memory(initial: unknown = null) {
  let value = initial;
  const storage = { read: vi.fn(async () => structuredClone(value)), write: vi.fn(async (v: unknown) => { value = structuredClone(v); }) };
  return { storage, value: () => value, store: createLookPresetStore(storage) };
}

describe('look presets', () => {
  it('saves selected groups without photo information and reloads the grade', async () => {
    const m = memory(); await m.store.getState().load();
    const id = await m.store.getState().save('  旅行色彩  ', clip()); expect(id).toBeTruthy();
    expect(JSON.stringify(m.value())).not.toContain('private-photo');
    const reopened = createLookPresetStore(m.storage); await reopened.getState().load();
    expect(reopened.getState().presets[0]).toMatchObject({ id, name: '旅行色彩', clip: { groups: ['colour'], settings: { adjustments: { vibrance: 35 } } } });
  });
  it('renames, deletes and restores the last deletion in place', async () => {
    const m = memory(); await m.store.getState().load();
    const a = await m.store.getState().save('a', clip()), b = await m.store.getState().save('b', clip());
    expect(await m.store.getState().rename(a!, 'new a')).toBe(true);
    expect(await m.store.getState().remove(a!)).toBe(true);
    expect(m.store.getState().presets.map(p => p.id)).toEqual([b]);
    expect(await m.store.getState().restore()).toBe(true);
    expect(m.store.getState().presets.map(p => p.name)).toEqual(['new a', 'b']);
  });
  it('refuses duplicate and empty names and unselected groups', async () => {
    const m = memory(); await m.store.getState().load(); await m.store.getState().save('Warm', clip());
    expect(await m.store.getState().save(' warm ', clip())).toBeNull();
    expect(m.store.getState().error).toBe('duplicate');
    expect(await m.store.getState().save(' ', clip())).toBeNull();
    expect(await m.store.getState().save('Empty', { ...clip(), groups: [] })).toBeNull();
    expect(m.storage.write).toHaveBeenCalledTimes(1);
  });
  it.each([{ version: 2, presets: [] }, { version: 1, presets: [{}] }, 'damaged'])('keeps unsupported/corrupt data read-only', async raw => {
    const m = memory(raw); await m.store.getState().load();
    expect(m.store.getState().writable).toBe(false);
    expect(await m.store.getState().save('new', clip())).toBeNull(); expect(m.storage.write).not.toHaveBeenCalled();
  });
  it('keeps the last good list after write failure and blocks unreadable storage', async () => {
    const m = memory(); await m.store.getState().load(); const id = await m.store.getState().save('a', clip());
    m.storage.write.mockRejectedValueOnce(new Error('disk full'));
    expect(await m.store.getState().remove(id!)).toBe(false);
    expect(m.store.getState().presets).toHaveLength(1); expect(m.store.getState().deleted).toBeNull();
    const unreadable = createLookPresetStore({ read: async () => { throw new Error('bad JSON'); }, write: m.storage.write });
    await unreadable.getState().load(); expect(unreadable.getState().error).toBe('read'); expect(unreadable.getState().writable).toBe(false);
  });
  it('retains unknown root, preset and clip fields through rename and delete/restore', async () => {
    const raw = { version: 1, futureRoot: 1, presets: [{ id: 'one', name: 'first', futurePreset: 2,
      clip: { groups: ['colour'], futureClip: 3, settings: { schemaVersion: 3, adjustments: { vibrance: 27, futureGrade: 4 } } } }] };
    const m = memory(raw); await m.store.getState().load(); await m.store.getState().rename('one', 'second');
    await m.store.getState().remove('one'); await m.store.getState().restore();
    expect(m.value()).toEqual({ ...raw, presets: [{ ...raw.presets[0], name: 'second' }] });
  });
});

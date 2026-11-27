import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeSidecar, encodeSidecar, newSidecar } from '@shared/sidecar';
import type { SettingsClip } from '@shared/clipboard';
import { newMask } from '@shared/localMasks';
import type * as SessionModule from './session';

const fake = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), invalidate: vi.fn() }));
vi.mock('../platform', () => ({ platform: () => ({ sidecarLoad: fake.load, sidecarSave: fake.save,
  log: vi.fn(), setTitle: vi.fn() }), baseName: (p: string) => p.split('/').pop(), dirName: () => '/owned' }));
vi.mock('./thumbs', () => ({ thumbs: { invalidate: fake.invalidate, setPrint: vi.fn() } }));
vi.mock('../host/client', () => ({ HostCallError: class extends Error {}, host: () => ({}) }));
let session: typeof SessionModule;
const path = '/owned/selected.tif', other = '/owned/target.tif';
const saved = () => {
  const s = structuredClone(newSidecar()); s.params.filmEdge.seeded = true; s.state = 'processed'; return s;
};
const clip = (): SettingsClip => {
  const settings = saved();
  settings.adjustments.vibrance = 45;
  settings.adjustments.hsl.red.hue = 25;
  settings.adjustments.channelMixer.blue.red = 30;
  settings.adjustments.curves.parametric!.luma.shadows = 40;
  return { groups: ['colour', 'curve'], settings, sourceName: 'preset' };
};
const state = () => session.sessionStore.getState();
beforeEach(async () => {
  vi.useFakeTimers(); vi.resetModules(); vi.clearAllMocks();
  fake.save.mockResolvedValue('/owned/settings.json'); fake.load.mockResolvedValue(encodeSidecar(saved()));
  session = await import('./session');
  session.sessionStore.setState({ selection: path, picked: [path], sidecar: saved(), engineSession: null,
    frames: [path, other].map(p => ({ path: p, name: p, size: 1, mtime_ms: 0 })) });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('post-development settings through the editor', () => {
  it('applies a preset as one undo step, saves and reloads every new setting', async () => {
    const before = state().sidecar;
    await session.applySettingsClip(clip(), [path]);
    expect(state().undo).toHaveLength(1);
    expect(state().sidecar.state).toBe('processed');
    expect(state().sidecar.adjustments).toEqual(clip().settings.adjustments);
    session.undo(); expect(state().sidecar.adjustments).toEqual(before.adjustments);
    session.redo(); expect(state().sidecar.adjustments).toEqual(clip().settings.adjustments);
    await session.flushSave();
    const [target, raw] = fake.save.mock.calls[0]!;
    expect(target).toBe(path);
    expect(decodeSidecar(raw).adjustments).toEqual(clip().settings.adjustments);
  });
  it('syncs selected colour/curve groups and preserves each target photo and crop', async () => {
    const target = saved(); target.adjustments.exposure = 1.5;
    target.geometry.crop = { x: .1, y: .2, width: .7, height: .6 };
    target.raw = { source: { path: other }, futureField: 42 };
    fake.load.mockResolvedValue(encodeSidecar(target));
    session.sessionStore.setState({ picked: [path, other], sidecar: clip().settings, clipboardGroups: ['colour', 'curve'] });
    await session.syncSettings();
    const [destination, raw] = fake.save.mock.calls[0]!;
    expect(destination).toBe(other);
    const decoded = decodeSidecar(raw);
    expect(decoded.adjustments.vibrance).toBe(45);
    expect(decoded.adjustments.curves.parametric!.luma.shadows).toBe(40);
    expect(decoded.adjustments.exposure).toBe(1.5);
    expect(decoded.geometry).toEqual(target.geometry);
    expect(decoded.params).toEqual(target.params);
    expect(raw.source).toEqual({ path: other }); expect(raw.futureField).toBe(42);
    expect(decoded.state).toBe('processed');
    expect(fake.invalidate).toHaveBeenCalledWith(other);
  });
  it('does not replace unreadable target settings or apply to a later selection', async () => {
    let finish!: (v: unknown) => void;
    fake.load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = session.applySettingsClip(clip(), [path, other]);
    expect(state().sidecar.adjustments.vibrance).toBe(45);
    session.sessionStore.setState({ selection: '/owned/later.tif', sidecar: saved() });
    finish(encodeSidecar(saved())); await pending;
    expect(state().sidecar.adjustments.vibrance).toBe(0);
    fake.save.mockClear(); fake.load.mockRejectedValueOnce(new Error('unreadable'));
    await expect(session.applySettingsClip(clip(), [other])).rejects.toThrow('unreadable');
    expect(fake.save).not.toHaveBeenCalled();
  });
  it('keeps both target mask stacks when settings are copied with the initial checkboxes', async () => {
    const source = saved(), target = saved();
    source.adjustments.exposure = 1.25;
    source.params.sceneMasks = [newMask('source scene', false)];
    source.adjustments.masks = [newMask('source print', false)];
    target.params.sceneMasks = [newMask('target scene', false)];
    target.adjustments.masks = [newMask('target print', false)];
    session.sessionStore.setState({sidecar:source});
    session.copySettings();
    session.sessionStore.setState({selection:other,picked:[other],sidecar:target});
    await session.pasteSettings();
    expect(state().sidecar.adjustments.exposure).toBe(1.25);
    expect(state().sidecar.params.sceneMasks).toEqual(target.params.sceneMasks);
    expect(state().sidecar.adjustments.masks).toEqual(target.adjustments.masks);
  });

  it('freezes post edits, presets and sync while a batch owns the workspace', async () => {
    session.sessionStore.setState({ batchExporting: true, picked: [path, other] });
    const before = state().sidecar;
    session.setAdjustments(a => ({ ...a, vibrance: 100 }));
    await session.applySettingsClip(clip()); await session.syncSettings();
    expect(state().sidecar).toBe(before); expect(state().undo).toHaveLength(0);
    expect(fake.load).not.toHaveBeenCalled(); expect(fake.save).not.toHaveBeenCalled();
  });
  it('reports copy/sync read failures and leaves the target file untouched', async () => {
    session.sessionStore.setState({ clipboard: clip(), picked: [other] });
    fake.load.mockRejectedValue(new Error('unreadable target'));
    await session.pasteSettings();
    expect(state().lastError).toContain('unreadable target');
    session.sessionStore.setState({ lastError: null });
    await session.syncSettings();
    expect(state().lastError).toContain('unreadable target');
    expect(fake.save).not.toHaveBeenCalled();
  });
});

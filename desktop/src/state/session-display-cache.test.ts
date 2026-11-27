import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newSidecar, encodeSidecar } from '@shared/sidecar';
import { GEOMETRY_DEFAULT } from '@shared/geometry';
import type { HelloResult } from '@shared/protocol';
import type { RgbaImage } from '../host/client';
import type * as SessionModule from './session';
import type * as FramesModule from './frames';
import type { DisplayCacheDescriptor } from './displayCache';
const fake = vi.hoisted(() => ({ key: vi.fn(), read: vi.fn(), peek: vi.fn(), forget: vi.fn(),
  write: vi.fn(async (_key: string, _image: RgbaImage, _options: { retain: boolean }) => true),
  open: vi.fn(), close: vi.fn(), cancel: vi.fn(async (_sid: string, _id: string) => {}), render: vi.fn(), source: vi.fn(), load: vi.fn(), solve: vi.fn(), latitude: vi.fn() }));
vi.mock('./displayCache', () => ({ displayCacheKey: fake.key, readDisplayCache: fake.read, writeDisplayCache: fake.write,
  forgetDisplayMemoryCache: fake.forget, peekDisplayCache: fake.peek }));
vi.mock('../host/client', () => ({ HostCallError: class extends Error {}, host: () => ({ open: fake.open, renderView: fake.render, renderSource: fake.source,
  solve: fake.solve, sceneLatitude: fake.latitude, setParams: async () => ({}), close: fake.close, cancel: fake.cancel, thumbnail: async () => { throw new Error('No embedded fixture'); } }) }));
vi.mock('../platform', () => ({ platform: () => ({ log: vi.fn(), sidecarLoad: fake.load, sidecarSave: async () => '', setTitle: async () => {} }),
  baseName: (p: string) => p.split('/').pop()!, dirName: (p: string) => p.slice(0, p.lastIndexOf('/')) }));
let session: typeof SessionModule, frames: typeof FramesModule;
const state = () => session.sessionStore.getState();
const hello = { methods: ['render_view', 'render_source'], view_formats: ['rgba8', 'rgba16'] } as HelloResult;
const picture = (colorSpace: string): RgbaImage => ({ width: 6, height: 4, nativeSize: { width: 6000, height: 4000 }, data: new Uint8Array(96),
  processedGeometry: GEOMETRY_DEFAULT, format: 'rgba8', colorSpace });
const native = () => ({ session: 's1', width: 6000, height: 4000, kind: 'raw', metadata: { as_shot: { temperature_k: 5409, tint: 16.1 } } });
const settle = () => vi.advanceTimersByTimeAsync(1);
beforeEach(async () => {
  vi.useFakeTimers(); vi.resetModules(); vi.clearAllMocks();
  fake.key.mockImplementation(async (d: DisplayCacheDescriptor) => JSON.stringify(d));
  fake.read.mockResolvedValue(null);
  fake.write.mockResolvedValue(true);
  fake.peek.mockReturnValue(null);
  fake.open.mockImplementation(async () => native());
  fake.close.mockResolvedValue(undefined);
  fake.render.mockImplementation(async (_sid: string, tier: string) => ({ ...picture('native'), tier, reprinted: true, ms: 1 }));
  fake.source.mockImplementation(async () => picture('source'));
  const saved = newSidecar(); saved.params.filmEdge.seeded = true;
  fake.load.mockResolvedValue(encodeSidecar(saved));
  session = await import('./session'); frames = await import('./frames');
  session.sessionStore.setState({ hello, hostState: { phase: 'ready', hello } });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('persistent display warmup', () => {
  it('cancels the obsolete native live job before the next RAW needs the host', async () => {
    let rejectOld!: (e: Error) => void;
    fake.open.mockImplementation(async path => ({ ...native(), session:path }));
    fake.render.mockImplementationOnce(() => new Promise((_,reject)=>{rejectOld=reject;}));
    fake.cancel.mockImplementationOnce(async () => rejectOld(new Error('render cancelled')));
    const old=session.select('/owned/a.ARW');await settle();
    const id=fake.render.mock.calls[0]![2].progress_id;
    expect(id).toBeTruthy();
    const next=session.select('/owned/b.ARW');await Promise.all([old,next]);await settle();
    expect(fake.cancel).toHaveBeenCalledWith('/owned/a.ARW',id);
    expect(state().selection).toBe('/owned/b.ARW');
    expect(state().renderIssue).toBeNull();
  });
  it('promotes a late full disk hit past a live picture and retains it after a pending render', async () => {
    let cached!: (v: RgbaImage) => void, render!: (v: RgbaImage) => void;
    const slowDisk = new Promise<RgbaImage>(resolve => { cached = resolve; });
    fake.read.mockImplementation(async key => {
      const d=JSON.parse(key);
      return d.kind==='print' && d.configuration.tier==='full' ? slowDisk : null;
    });
    fake.render.mockImplementationOnce(() => new Promise(resolve => { render = resolve; }));
    const opening = session.select('/owned/slow-disk.ARW');
    await vi.advanceTimersByTimeAsync(1100);
    expect(fake.render).toHaveBeenCalledTimes(1);
    cached(picture('late-full')); await settle();
    expect(state().badge).toBe('full');
    render({ ...picture('native-live'), tier:'live' } as RgbaImage);
    await opening;await vi.advanceTimersByTimeAsync(800);
    expect(frames.frameImages.print?.colorSpace).toBe('late-full');
    expect(fake.render.mock.calls.filter(([,tier]) => tier==='full')).toHaveLength(0);
  });
  it('shares an open already in progress for the selected RAW', async () => {
    let release!: () => void;
    fake.open.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(native()); }));
    const first=session.select('/owned/a.ARW'); await settle();
    expect(fake.open).toHaveBeenCalledTimes(1);
    const again=session.select('/owned/a.ARW'); await settle(); release();
    await Promise.all([first,again]);
    expect(fake.open).toHaveBeenCalledTimes(1);
  });
  it('honours a return to the current photo while reading the next sidecar', async () => {
    await session.select('/owned/a.ARW');
    let finish!: (doc: unknown) => void;
    fake.load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const next = session.select('/owned/b.ARW');
    await settle();
    await session.select('/owned/a.ARW');
    finish(encodeSidecar(newSidecar())); await next;
    expect(state().selection).toBe('/owned/a.ARW');
    expect(fake.open.mock.calls.map(([path]) => path)).toEqual(['/owned/a.ARW']);
  });
  it('shows the new cached photo before the old engine close completes', async () => {
    await session.select('/owned/a.ARW');
    let release!: () => void;
    fake.close.mockImplementationOnce(() => new Promise<void>((r) => { release = r; }));
    fake.read.mockImplementation(async () => picture('new-cached-photo'));
    const next = session.select('/owned/b.ARW'); await settle();
    expect(fake.close).toHaveBeenCalledWith('s1', true);
    expect(state().selection).toBe('/owned/b.ARW');
    expect(frames.frameImages.print?.colorSpace).toBe('new-cached-photo');
    expect(fake.open).toHaveBeenCalledTimes(1);
    release(); await next;
  });
  it('coalesces quick clicks and closes a superseded open before opening the last photo', async () => {
    let release!: (v: ReturnType<typeof native>) => void;
    fake.open.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const first = session.select('/owned/a.ARW'); await settle();
    session.click('/owned/b.ARW'); await settle();
    session.click('/owned/c.ARW'); await vi.advanceTimersByTimeAsync(200);
    expect(fake.open).toHaveBeenCalledTimes(1);
    release(native()); await first; await vi.advanceTimersByTimeAsync(200);
    expect(fake.close).toHaveBeenCalledWith('s1');
    expect(fake.open.mock.calls.map(([path]) => path)).toEqual(['/owned/a.ARW', '/owned/c.ARW']);
    expect(state().selection).toBe('/owned/c.ARW');
  });
  it('keeps a finished cached print visible and skips both native display readbacks after the RAW opens', async () => {
    let finish!: (v: ReturnType<typeof native>) => void;
    fake.open.mockImplementationOnce(() => new Promise((r) => { finish = r; }));
    fake.read.mockImplementation(async (key: string) => picture(JSON.parse(key).kind === 'print' ? 'cached-print' : 'cached-original'));
    const pending = session.select('/owned/a.ARW'); await settle();
    expect(fake.open).toHaveBeenCalledTimes(1);
    expect(state().engineSession).toBeNull();
    expect(frames.frameImages.print?.colorSpace).toBe('cached-print');
    expect(frames.frameImages.original?.colorSpace).toBe('cached-original');
    expect(state().nativeSize).toEqual({ width: 6000, height: 4000 });
    expect(state().badge).toBe('full');
    finish(native()); await pending; await vi.advanceTimersByTimeAsync(1200);
    expect(state().badge).toBe('full');
    expect(frames.frameImages.print?.colorSpace).toBe('cached-print');
    expect(frames.frameImages.original?.colorSpace).toBe('cached-original');
    expect(fake.render).not.toHaveBeenCalled();
    expect(fake.source).not.toHaveBeenCalled();
  });
  it('refines a live-only cache hit once and reads the decoded source on switching to Original', async () => {
    fake.read.mockImplementation(async (key: string) => {
      const { kind, configuration } = JSON.parse(key);
      if (kind === 'print' && configuration.tier === 'live') return picture('cached-live');
      return configuration.embeddedCameraPreview ? picture('embedded') : null;
    });
    await session.select('/owned/a.ARW'); await settle();
    expect(frames.frameImages.print?.colorSpace).toBe('cached-live');
    expect(state().badge).toBe('preview');
    expect(fake.source).not.toHaveBeenCalled();
    expect(fake.render).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600);
    expect(state().badge).toBe('full');
    expect(fake.render.mock.calls.filter(([, , args]) => args.long_edge !== 320).map(([, tier]) => tier)).toEqual(['full']);
    session.setCanvasMode('original'); await settle();
    expect(fake.source).toHaveBeenCalledTimes(1);
  });
  it('restores each finished photo’s own exposure and latitude measurements on a return visit', async () => {
    const entries = new Map<string, RgbaImage>();
    fake.write.mockImplementation(async (key, image) => { entries.set(key, image); return true; });
    fake.read.mockImplementation(async (key: string) => entries.get(key) ?? null);
    fake.open.mockImplementation(async (path: string) => ({ ...native(), session: path + fake.open.mock.calls.length }));
    fake.solve.mockImplementation(async () => ({ solved_params: { exposure_compensation_ev: fake.solve.mock.calls.length } }));
    fake.latitude.mockImplementation(async () => ({ medium: {}, scene: { histogram: { fractions: [fake.latitude.mock.calls.length] } },
      fit: { highlight: { scene_extreme_ev: 7, medium_boundary_ev: 4 }, shadow: { scene_extreme_ev: -7, medium_boundary_ev: -4 } } }));
    session.sessionStore.setState({ hello: { ...hello, methods: [...(hello.methods ?? []), 'solve', 'scene_latitude'] } });
    for (const path of ['/owned/a.ARW', '/owned/b.ARW', '/owned/a.ARW']) {
      await session.select(path); await vi.advanceTimersByTimeAsync(1000);
    }
    expect(fake.solve).toHaveBeenCalledTimes(2);
    expect(fake.latitude).toHaveBeenCalledTimes(2);
    expect(session.cameraExposureBaseline()).toBe(1);
    expect(state().latitude.reply?.scene.histogram.fractions).toEqual([1]);
  });
  it('never lets a late cache read overwrite current native pixels or a changed photograph', async () => {
    const releases: ((v: RgbaImage) => void)[] = [];
    fake.read.mockImplementation(() => new Promise((r) => releases.push(r)));
    const openingA = session.select('/owned/a.ARW');
    await vi.advanceTimersByTimeAsync(2200); await openingA;
    const current = frames.frameImages.print;
    for (const r of releases.splice(0)) r(picture('old-cache')); await settle();
    expect(frames.frameImages.print).toBe(current);
    const oldRead = fake.read.mock.calls.length;
    const openingB = session.select('/owned/b.ARW');
    await vi.advanceTimersByTimeAsync(2200); await openingB;
    expect(fake.read.mock.calls.length).toBeGreaterThan(oldRead);
    session.sessionStore.setState({ selection: '/owned/c.ARW' });
    for (const r of releases) r(picture('wrong-photo')); await settle();
    expect(frames.frameImages.print?.colorSpace).toBe('native');
  });
  it('uses canonical As Shot values and complete immutable source, geometry, display and precision descriptors', async () => {
    await session.select('/owned/a.ARW'); await settle();
    session.setCanvasMode('original'); await settle();
    const descriptors = fake.key.mock.calls.map(([d]) => d as DisplayCacheDescriptor);
    const decoded = descriptors.filter((d) => d.kind === 'original' && d.configuration !== null &&
      typeof d.configuration === 'object' && 'decode' in d.configuration);
    expect(decoded.length).toBeGreaterThanOrEqual(2);
    const before = decoded[0]!, after = decoded.at(-1)!;
    expect(before).toEqual(after);
    expect(before.configuration).toMatchObject({ decode: { whiteBalance: 'As Shot', temperature: 0, tint: 0 }, display: 'srgb', longEdge: 2560 });
    expect(descriptors.find((d) => d.kind === 'print')).toMatchObject({ sources: ['/owned/a.ARW'], configuration: { format: 'rgba16', tier: 'full',
      adjustments: expect.any(Object), params: expect.any(Object), sourceGeometry: GEOMETRY_DEFAULT, geometry: GEOMETRY_DEFAULT } });
  });
  it('writes a completed fit view and lazily requested native detail under their immutable snapshots', async () => {
    await session.select('/owned/a.ARW'); await settle(); fake.write.mockClear();
    const events: string[] = [];
    fake.key.mockImplementation(async (d: DisplayCacheDescriptor) => { events.push(`key:${d.kind}`); return `snapshot:${d.kind}`; });
    fake.render.mockImplementation(async (_sid: string, tier: string) => { events.push(`render:${tier}`); return { ...picture('full'), tier, ms: 1 }; });
    await vi.advanceTimersByTimeAsync(450);
    expect(events.indexOf('key:print')).toBeLessThan(events.indexOf('render:full'));
    expect(fake.write).toHaveBeenCalledWith('snapshot:print', expect.objectContaining({ colorSpace: 'full' }), { retain: true, finishedFit: true });
    fake.write.mockClear(); session.setView({ fit: false, zoom: 1 }); await vi.advanceTimersByTimeAsync(450);
    expect(fake.write).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({colorSpace:'full'}),{retain:false});
  });

  it('reuses the exact full snapshot in RAM and renders a new exposure under its own key', async () => {
    await session.select('/owned/a.ARW'); await vi.advanceTimersByTimeAsync(450);
    const fullKey = fake.write.mock.calls.find(([key]) => {
      const d = JSON.parse(key) as DisplayCacheDescriptor;
      return d.kind === 'print' && (d.configuration as { tier?: string }).tier === 'full';
    })![0];
    fake.peek.mockImplementation((key: string) => key === fullKey ? picture('resident-full') : null);
    const visiblePrint = () => frames.frameImages.print;
    frames.frameImages.print = null; // Its exact pixels are in the recent-picture cache only.
    fake.write.mockClear(); fake.render.mockClear(); await session.requestPrint();
    expect(visiblePrint()?.colorSpace).toBe('resident-full');
    expect(fake.render).not.toHaveBeenCalled();
    expect(fake.write).not.toHaveBeenCalled();

    // The screen may still show a full image, but an exposure edit needs its
    // own exact-key live preview until that new full snapshot exists.
    session.sessionStore.setState({ sidecar: { ...state().sidecar,
      adjustments: { ...state().sidecar.adjustments, exposure: 0.75 } } });
    fake.write.mockClear(); await session.requestPrint();
    expect(fake.write.mock.calls.find(([, image]) => 'tier' in image && image.tier === 'live')?.[2]).toEqual({ retain: true, finishedFit: false });
  });

  it('restores disk-only finished pixels for undo, redo and a previously rendered grade', async () => {
    const disk = new Map<string, RgbaImage>();
    fake.write.mockImplementation(async (key, image) => { disk.set(key, image); return true; });
    fake.read.mockImplementation(async key => disk.get(key) ?? null);
    fake.render.mockImplementation(async (_sid, tier, args) => ({ ...picture('sRGB'), tier,
      data:new Uint8Array(96).fill(10 + args.adjustments.exposure), ms:1 }));
    await session.select('/owned/history.ARW'); await vi.advanceTimersByTimeAsync(800);
    session.setAdjustments(a => ({ ...a, exposure:1 })); await vi.advanceTimersByTimeAsync(800);
    expect(frames.frameImages.print?.data[0]).toBe(11);
    fake.render.mockClear();
    session.undo(); await vi.advanceTimersByTimeAsync(800);
    expect(frames.frameImages.print?.data[0]).toBe(10);
    session.redo(); await vi.advanceTimersByTimeAsync(800);
    expect(frames.frameImages.print?.data[0]).toBe(11);
    session.setAdjustments(a => ({...a,exposure:0})); await vi.advanceTimersByTimeAsync(800);
    expect(frames.frameImages.print?.data[0]).toBe(10);
    expect(state().badge).toBe('full');
    expect(fake.render).not.toHaveBeenCalled();
  });

  it('compares a grade group using its actual pixels and keeps the saved grade and history', async () => {
    const disk = new Map<string, RgbaImage>();
    fake.write.mockImplementation(async (key, image) => { disk.set(key, image); return true; });
    fake.read.mockImplementation(async key => disk.get(key) ?? null);
    fake.render.mockImplementation(async (_sid, tier, args) => ({ ...picture('sRGB'), tier,
      data:new Uint8Array(96).fill(20 + args.adjustments.exposure), ms:1 }));
    await session.select('/owned/compare.ARW'); await vi.advanceTimersByTimeAsync(800);
    fake.render.mockClear();
    const eye = { stage:'finished', group:'tone' } as const;
    session.holdAdjustmentGroup(eye); await vi.advanceTimersByTimeAsync(800);
    session.holdAdjustmentGroup(); await vi.advanceTimersByTimeAsync(800);
    expect(fake.render).not.toHaveBeenCalled();
    session.setAdjustments(a => ({ ...a, exposure:1 })); await vi.advanceTimersByTimeAsync(800);
    const saved = state().sidecar, undo = state().undo;
    fake.render.mockClear();
    session.holdAdjustmentGroup(eye); await vi.advanceTimersByTimeAsync(800);
    expect(frames.frameImages.print?.data[0]).toBe(20);
    session.holdAdjustmentGroup(); await vi.advanceTimersByTimeAsync(800);
    expect(frames.frameImages.print?.data[0]).toBe(21);
    expect(state().sidecar).toBe(saved);
    expect(state().undo).toBe(undo);
    expect(fake.render).not.toHaveBeenCalled();
  });

  it('reads each decoded source colour space once across Original and Split', async () => {
    const disk = new Map<string, RgbaImage>();
    fake.write.mockImplementation(async (key, image) => { disk.set(key, image); return true; });
    fake.read.mockImplementation(async key => disk.get(key) ?? null);
    fake.source.mockImplementation(async (_sid, { display }) => picture(display));
    await session.select('/owned/source.ARW'); await vi.advanceTimersByTimeAsync(800);
    session.setCanvasMode('original'); await settle();
    session.noteDisplaySpace('display-p3'); await vi.advanceTimersByTimeAsync(800);
    session.setCanvasMode('split'); session.noteDisplaySpace('srgb'); await vi.advanceTimersByTimeAsync(800);
    expect(frames.frameImages.original?.colorSpace).toBe('srgb');
    expect(fake.source.mock.calls.map(([, args]) => args.display)).toEqual(['srgb','display-p3']);
  });

  it('reuses the separate whole-photo strip image for a cropped cached fit', async () => {
    const entries = new Map<string, RgbaImage>(), cropped = { ...GEOMETRY_DEFAULT, crop: { x: .2, y: .1, width: .6, height: .8 } };
    fake.write.mockImplementation(async (key, image) => { entries.set(key, image); return true; });
    fake.read.mockImplementation(async (key: string) => entries.get(key) ?? null);
    fake.render.mockImplementation(async (_sid, tier, options) => ({
      ...picture(options.long_edge === 320 ? 'whole-strip' : 'cropped-fit'), tier, ms: 1, processedGeometry: options.geometry,
    }));
    const edit = newSidecar(); edit.geometry = cropped; edit.params.filmEdge.seeded = true;
    fake.load.mockResolvedValue(encodeSidecar(edit));
    await session.select('/owned/crop.ARW'); await vi.advanceTimersByTimeAsync(1000);
    expect([...entries.values()].some(image => image.colorSpace === 'whole-strip' && image.processedGeometry?.crop.width === 1)).toBe(true);
    await session.select('/owned/other.ARW'); await vi.advanceTimersByTimeAsync(1000);
    fake.render.mockClear();
    await session.select('/owned/crop.ARW'); await vi.advanceTimersByTimeAsync(1000);
    expect(frames.frameImages.print?.processedGeometry?.crop).toEqual(cropped.crop);
    expect(fake.render).not.toHaveBeenCalled();
  });

  it('does not redevelop a finished RAW at full resolution solely for a missing strip thumbnail', async () => {
    const edit=newSidecar();edit.params.filmEdge.seeded=true;
    edit.geometry={...GEOMETRY_DEFAULT,crop:{x:.2,y:.1,width:.6,height:.8}};
    fake.load.mockResolvedValue(encodeSidecar(edit));
    fake.read.mockImplementation(async key=>{
      const d=JSON.parse(key);
      return d.kind==='print' && d.configuration.tier==='full'
        ? {...picture('cropped-cache'),processedGeometry:edit.geometry}:null;
    });
    await session.select('/owned/crop.ARW'); await vi.advanceTimersByTimeAsync(1200);
    expect(state().badge).toBe('full');
    expect(fake.render.mock.calls.map(([,tier,args])=>[tier,args.long_edge])).toEqual([['live',320]]);
  });

  it('stores a small original as a finished fit and never recomputes it on return', async () => {
    const disk = new Map<string, RgbaImage>();
    fake.open.mockImplementation(async () => ({ ...native(), width: 600, height: 400 }));
    fake.write.mockImplementation(async (key, image) => { disk.set(key, image); return true; });
    fake.read.mockImplementation(async (key: string) => disk.get(key) ?? null);
    await session.select('/owned/small.ARW'); await vi.advanceTimersByTimeAsync(800);
    expect([...disk.keys()].map(k => JSON.parse(k)).some(d => d.kind === 'print' && d.configuration.tier === 'full')).toBe(true);
    await session.select('/owned/other.ARW'); await vi.advanceTimersByTimeAsync(800);
    fake.render.mockClear(); fake.source.mockClear();
    await session.select('/owned/small.ARW'); await vi.advanceTimersByTimeAsync(800);
    expect(state().badge).toBe('full');
    expect(fake.render).not.toHaveBeenCalled();
    expect(fake.source).not.toHaveBeenCalled();
  });

  it('drops live and same-source camera RAM before retaining the full picture', async () => {
    await session.select('/owned/a.ARW'); await settle();
    const liveKey = fake.write.mock.calls.find(([key]) => {
      const d = JSON.parse(key) as DisplayCacheDescriptor;
      return d.kind === 'print' && (d.configuration as { tier?: string }).tier === 'live';
    })![0];
    const events: { type: string; key: string }[] = [];
    fake.forget.mockImplementation((key: string) => { events.push({ type: 'forget', key }); });
    fake.write.mockImplementation(async (key: string) => { events.push({ type: 'write', key }); return true; });
    await vi.advanceTimersByTimeAsync(450);
    const full = events.findIndex((e) => e.type === 'write' && (JSON.parse(e.key).configuration as { tier?: string }).tier === 'full');
    expect(full).toBeGreaterThan(0);
    expect(events.slice(0, full)).toContainEqual({ type: 'forget', key: liveKey });
    expect(events.slice(0, full).some((e) => e.type === 'forget' && JSON.parse(e.key).sources[0] === '/owned/a.ARW'
      && JSON.parse(e.key).configuration.embeddedCameraPreview === true)).toBe(true);
  });
});

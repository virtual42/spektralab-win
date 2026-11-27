import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HelloResult } from '@shared/protocol';
import type { RenderReply } from '../host/client';
import type * as SessionModule from './session';
import { newSidecar } from '@shared/sidecar';

const fake = vi.hoisted(() => ({
  setParams: vi.fn(async () => ({})), renderView: vi.fn(), render: vi.fn(),
  open: vi.fn(), close: vi.fn(async () => {}), cancel: vi.fn(async () => ({ was_running: true })),
  redecode: vi.fn(), thumbnail: vi.fn(), logs: [] as string[],
  frames: { print: null as RenderReply | null, original: null },
}));
vi.mock('../host/client', () => ({ HostCallError: class extends Error {}, host: () => fake }));
vi.mock('./frames', () => ({ frameImages: fake.frames, makeThumbFromPrint: async () => null, THUMB_EDGE: 320 }));
vi.mock('../platform', () => ({
  platform: () => ({ log: (_level: string, message: string) => fake.logs.push(message), sidecarSave: async () => '', sidecarLoad: async () => null }),
  baseName: (path: string) => path.split('/').pop(), dirName: () => '/owned',
}));

const frame = (red: number): RenderReply => ({ width: 1, height: 1, data: new Uint8Array([red, 80, 60, 255]),
  colorSpace: 'sRGB', tier: 'live', reprinted: true, ms: 1 });
let session: typeof SessionModule;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal('window', { addEventListener: vi.fn() });
  fake.frames.print = null;
  fake.logs.length = 0;
  fake.renderView.mockReset().mockResolvedValue(frame(200));
  session = await import('./session');
  session.sessionStore.setState({ selection: '/owned/frame.ARW', picked: ['/owned/frame.ARW'], engineSession: 's1',
    hello: { methods: ['render_view'] } as HelloResult, sidecar: newSidecar(), nativeSize: { width: 1, height: 1 },
    imageVersion: 0, displaySpace: 'srgb' });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('processed preview scheduling', () => {
  it('a grade edit requests a cached view without resending film parameters', async () => {
    await session.requestPrint();
    fake.setParams.mockClear();
    fake.renderView.mockClear();
    session.setAdjustments((a) => ({ ...a, exposure: 1.25 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.setParams).not.toHaveBeenCalled();
    expect(fake.render).not.toHaveBeenCalled();
    expect(fake.renderView).toHaveBeenCalledWith('s1', 'live', expect.objectContaining({
      adjustments: expect.objectContaining({ exposure: 1.25 }), display: 'srgb', generation: expect.any(Number),
    }));
  });

  it('coalesces rapid edits and never publishes an older generation', async () => {
    let release!: (reply: RenderReply) => void;
    fake.renderView.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const pending = session.requestPrint();
    await vi.advanceTimersByTimeAsync(0);
    const firstGen = fake.renderView.mock.calls[0]![2].generation as number;
    session.setAdjustments((a) => ({ ...a, exposure: 1 }));
    session.setAdjustments((a) => ({ ...a, exposure: 2 }));
    release(frame(10));
    await pending;
    expect(fake.renderView).toHaveBeenCalledTimes(2);
    expect(fake.renderView.mock.calls[1]![2]).toMatchObject({ adjustments: { exposure: 2 } });
    expect(fake.renderView.mock.calls[1]![2].generation).toBeGreaterThan(firstGen);
    expect(session.sessionStore.getState().imageVersion).toBe(1);
    expect(fake.frames.print?.data[0]).toBe(200);
  });

  it('changing display gamut preserves edits and does not re-develop the film', async () => {
    await session.requestPrint();
    const saved = structuredClone(session.sessionStore.getState().sidecar);
    fake.setParams.mockClear();
    fake.renderView.mockClear();
    session.noteDisplaySpace('display-p3');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.sessionStore.getState().sidecar).toEqual(saved);
    expect(fake.setParams).not.toHaveBeenCalled();
    expect(fake.renderView).toHaveBeenCalledWith('s1', 'live', expect.objectContaining({ display: 'display-p3' }));
  });

  it('drops an old session result after selection changes', async () => {
    let release!: (reply: RenderReply) => void;
    fake.renderView.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const pending = session.requestPrint();
    await vi.advanceTimersByTimeAsync(0);
    session.sessionStore.setState({ engineSession: 's2', selection: '/owned/next.ARW' });
    release(frame(10));
    await pending;
    expect(fake.frames.print).toBeNull();
    expect(session.sessionStore.getState().imageVersion).toBe(0);
  });

  it('renders the full source after idle but returns only Fit display pixels and an uncropped thumbnail', async () => {
    const sidecar = newSidecar();
    sidecar.geometry = { ...sidecar.geometry, crop: { x: 0.2, y: 0.1, width: 0.7, height: 0.8 }, quarterTurns: 1 };
    session.sessionStore.setState({ nativeSize: { width: 7028, height: 4688 }, maxTextureSize: 8192,
      canvasPx: { width: 1600, height: 1000 }, sidecar });
    fake.renderView.mockImplementation(async (_sid: string, tier: string) => ({ ...frame(200), tier }));
    await session.requestPrint();
    await vi.advanceTimersByTimeAsync(400);
    const calls = fake.renderView.mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual(['s1', 'live', expect.objectContaining({ long_edge: 2560, geometry: sidecar.geometry })]);
    expect(calls[1]).toEqual(['s1', 'full', expect.objectContaining({ long_edge: 2560, geometry: sidecar.geometry })]);
    expect(calls[2]).toEqual(['s1', 'full', expect.objectContaining({ long_edge: 320,
      geometry: expect.objectContaining({ crop: { x: 0, y: 0, width: 1, height: 1 }, quarterTurns: 0 }) })]);
    expect(session.sessionStore.getState().badge).toBe('full');
  });

  it('reuses the uncropped sRGB Fit image for the filmstrip when leaving a large frame', async () => {
    const sidecar = newSidecar();
    session.sessionStore.setState({ nativeSize: { width: 12008, height: 8008 }, sidecar });
    fake.renderView.mockImplementation(async (_sid: string, tier: string) => ({
      ...frame(200), width: 1120, height: 747, tier, processedGeometry: sidecar.geometry,
    }));
    await session.requestPrint();
    await vi.advanceTimersByTimeAsync(400);
    expect(fake.renderView.mock.calls.map(call => call[1])).toEqual(['live', 'full']);
    expect(session.sessionStore.getState().badge).toBe('full');
  });

  it('keeps a completed tiled print through fractional zoom, 1:1, pan and Fit until the picture changes', async () => {
    session.sessionStore.setState({ nativeSize: { width: 6008, height: 4008 }, canvasPx: { width: 1600, height: 1000 },
      maxTextureSize: 8192, hello: { methods: ['render_view'], view_options: ['detail_grid'] } as HelloResult });
    await session.requestPrint();
    await vi.advanceTimersByTimeAsync(500);
    const print = fake.frames.print;
    expect(session.sessionStore.getState().badge).toBe('full');
    fake.renderView.mockClear();
    for (const zoom of [.3, .5, .8, 1, 2, .8, .5]) {
      session.setView({ fit: false, zoom, cx: .6 });
      expect(session.sessionStore.getState().badge).toBe('full');
      await vi.advanceTimersByTimeAsync(500);
      expect(fake.frames.print).toBe(print);
      expect(session.sessionStore.getState().badge).toBe('full');
    }
    session.zoomToFit();
    await vi.advanceTimersByTimeAsync(500);
    expect(fake.renderView).not.toHaveBeenCalled();
    session.setAdjustments(a => ({ ...a, exposure: a.exposure + .5 }));
    await vi.advanceTimersByTimeAsync(500);
    expect(fake.renderView).toHaveBeenCalledWith('s1', 'full', expect.objectContaining({ long_edge: 2560 }));
  });

  it('requests native output at 100 percent and never re-renders merely to pan', async () => {
    session.sessionStore.setState({ nativeSize: { width: 7028, height: 4688 }, maxTextureSize: 8192 });
    await session.requestPrint();
    fake.renderView.mockClear();
    fake.setParams.mockClear();
    session.setView({ fit: false, zoom: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.renderView).toHaveBeenCalledOnce();
    expect(fake.renderView.mock.calls[0]![2]).toMatchObject({ long_edge: 0 });
    expect(fake.setParams).not.toHaveBeenCalled();
    session.setView({ cx: 0.6, cy: 0.4 });
    session.noteCanvasPx(1000, 700);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.renderView).toHaveBeenCalledOnce();
  });

  it('keeps the finished native print on hosts without detail cells when zooming out and back in', async () => {
    session.sessionStore.setState({ nativeSize: { width: 6008, height: 4008 } });
    session.zoomTo(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(session.sessionStore.getState().badge).toBe('full');
    fake.renderView.mockClear();
    session.zoomToFit();
    session.zoomTo(.6);
    session.zoomTo(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(fake.renderView).not.toHaveBeenCalled();
  });

  it('keeps a finished overview through sidebar and window resizes and reads only the final larger size', async () => {
    session.sessionStore.setState({ nativeSize: { width: 6008, height: 4008 }, canvasPx: { width: 3400, height: 1600 } });
    fake.renderView.mockImplementation(async (_sid, tier, options) => ({
      ...frame(200), width: options.long_edge, tier, processedGeometry: options.geometry,
    }));
    await session.requestPrint();
    await vi.advanceTimersByTimeAsync(800);
    const finished = fake.frames.print;
    fake.renderView.mockClear();
    for (const width of [2900, 2500, 3000, 3400]) {
      session.noteCanvasPx(width, 1600);
      await vi.advanceTimersByTimeAsync(500);
      expect(fake.frames.print).toBe(finished);
      expect(session.sessionStore.getState().badge).toBe('full');
    }
    for (const width of [3500, 3900, 4300]) {
      session.noteCanvasPx(width, 1600);
      await vi.advanceTimersByTimeAsync(30);
    }
    await vi.advanceTimersByTimeAsync(500);
    expect(fake.renderView.mock.calls.map(([, tier, args]) => [tier, args.long_edge])).toEqual([['full', 4300]]);
    session.noteCanvasPx(2400, 1600);
    await vi.advanceTimersByTimeAsync(500);
    expect(fake.renderView).toHaveBeenCalledTimes(1);
    session.noteTextureLimit(3000);
    await vi.advanceTimersByTimeAsync(500);
    expect(fake.renderView.mock.lastCall).toEqual(['s1', 'full', expect.objectContaining({ long_edge: 2560 })]);
  });

  it('reuses the finished picture in an untouched crop workspace and develops the committed crop', async () => {
    session.sessionStore.setState({ nativeSize: { width: 6008, height: 4008 } });
    fake.renderView.mockImplementation(async (_sid, tier, options) => ({
      ...frame(200), width: 2560, tier, processedGeometry: options.geometry,
    }));
    await session.requestPrint(); await vi.advanceTimersByTimeAsync(800);
    const finished = fake.frames.print;
    fake.renderView.mockClear();
    for (const stage of ['negative','print'] as const) {
      session.setTool('crop',stage); await vi.advanceTimersByTimeAsync(500);
      expect(session.sessionStore.getState().badge).toBe('full');
      session.cancelCrop(); await vi.advanceTimersByTimeAsync(500);
      expect(fake.frames.print).toBe(finished);
    }
    expect(fake.renderView).not.toHaveBeenCalled();
    session.setTool('crop','negative');
    session.setGeometry(g => ({ ...g, crop: { x:.1, y:.2, width:.8, height:.6 } }));
    session.setTool('select'); await vi.advanceTimersByTimeAsync(700);
    expect(fake.renderView.mock.calls.some(([, tier, args]) => tier === 'full' && args.geometry.crop.width === .8)).toBe(true);
  });

  it('resumes an unfinished refinement after a chooser closes and keeps a finished one through later visits', async () => {
    session.sessionStore.setState({ nativeSize: { width: 6008, height: 4008 } });
    fake.renderView.mockImplementation(async (_sid, tier, options) => ({
      ...frame(200), width: 2560, tier, processedGeometry: options.geometry,
    }));
    await session.requestPrint();
    const release = session.pauseFullView();
    await vi.advanceTimersByTimeAsync(500);
    expect(session.sessionStore.getState().badge).toBe('preview');
    release(); await vi.advanceTimersByTimeAsync(600);
    const finished = fake.frames.print;
    fake.renderView.mockClear();
    session.pauseFullView()();
    await vi.advanceTimersByTimeAsync(600);
    expect(fake.frames.print).toBe(finished);
    expect(fake.renderView).not.toHaveBeenCalled();
  });

  it('bounds high-DPI Fit and native zoom to the actual texture limit', () => {
    session.sessionStore.setState({ nativeSize: { width: 10000, height: 7000 }, maxTextureSize: 4096,
      canvasPx: { width: 5500, height: 3600 } });
    expect(session.viewLongEdge(session.sessionStore.getState())).toBe(4096);
    session.sessionStore.setState({ view: { fit: false, zoom: 1, cx: 0.5, cy: 0.5 } });
    expect(session.viewLongEdge(session.sessionStore.getState())).toBe(4096);
    session.sessionStore.setState({ maxTextureSize: 16384 });
    expect(session.viewLongEdge(session.sessionStore.getState())).toBe(0);
    session.sessionStore.setState({ view: { fit: true, zoom: 1, cx: 0.5, cy: 0.5 } });
    expect(session.viewLongEdge(session.sessionStore.getState())).toBe(5500);
  });

  it('retries the latest edit after an obsolete render fails without exposing that error', async () => {
    let reject!: (reason: Error) => void;
    fake.renderView.mockImplementationOnce(() => new Promise((_resolve, no) => { reject = no; }));
    const pending = session.requestPrint();
    await vi.advanceTimersByTimeAsync(0);
    session.setAdjustments((a) => ({ ...a, exposure: 2 }));
    reject(new Error('obsolete request failed'));
    await pending;
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.renderView).toHaveBeenCalledTimes(2);
    expect(fake.frames.print?.data[0]).toBe(200);
    expect(session.sessionStore.getState().lastError).toBeNull();
  });

  it('keeps the previous print and retries the decode before an unrelated edit can claim completion', async () => {
    const st=session.sessionStore.getState();
    session.sessionStore.setState({selection:'/owned/chart.dng', frameKind:'raw',
      hello:{...st.hello,methods:['render_view','redecode']} as HelloResult});
    fake.frames.print=frame(78);
    fake.redecode.mockRejectedValueOnce(Error('unsupported camera matrix'));
    session.setDecode(d=>({...d,whiteBalance:'Custom',temperature:4800,tint:5}));
    await vi.advanceTimersByTimeAsync(360);
    expect(session.sessionStore.getState().renderIssue).toBe('decode');
    session.setAdjustments(a=>({...a,exposure:1}));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.frames.print?.data[0]).toBe(78);
    expect(session.sessionStore.getState().badge).toBeNull();
    fake.redecode.mockResolvedValueOnce({width:6,height:4,metadata:{}});
    session.retryCurrentRender();await vi.advanceTimersByTimeAsync(850);
    expect(fake.redecode).toHaveBeenCalledTimes(2);
    expect(session.sessionStore.getState().renderIssue).toBeNull();
    expect(session.sessionStore.getState().badge).toBe('full');
  });

  it('retains this photo’s successful film preview after a full error and clears the warning on retry', async () => {
    session.sessionStore.setState({nativeSize:{width:6008,height:4008}});
    fake.renderView.mockResolvedValueOnce(frame(107)).mockRejectedValueOnce(Error('full allocation failed'));
    await session.requestPrint();
    await vi.advanceTimersByTimeAsync(450);
    expect(fake.frames.print?.data[0]).toBe(107);
    expect(session.sessionStore.getState().renderIssue).toBe('full');
    await session.requestPrint();
    expect(session.sessionStore.getState().renderIssue).toBeNull();
    expect(session.sessionStore.getState().lastError).toBeNull();
    expect(fake.frames.print?.data[0]).toBe(200);
  });

  it('recovers a first invalid crop with display-only film pixels, without saving the fallback as the edit', async () => {
    const sidecar=newSidecar();
    sidecar.geometry.crop={x:.9,y:0,width:1,height:1};
    session.sessionStore.setState({sidecar});
    fake.renderView.mockRejectedValueOnce(Error('view: invalid x')).mockResolvedValueOnce(frame(86));
    await session.requestPrint();
    await vi.advanceTimersByTimeAsync(600);
    expect(fake.renderView).toHaveBeenCalledTimes(2);
    const identity={crop:{x:0,y:0,width:1,height:1}};
    expect(fake.renderView.mock.calls[1]![2]).toMatchObject({geometry:identity,source_geometry:identity});
    expect(session.sessionStore.getState().sidecar.geometry.crop.x).toBe(.9);
    expect(session.sessionStore.getState().renderIssue).toBe('uncropped');
    expect(fake.frames.print?.data[0]).toBe(86);
    fake.renderView.mockRejectedValueOnce(Error('view: invalid x'));
    await session.requestPrint();
    expect(fake.renderView).toHaveBeenCalledTimes(3);
    expect(fake.frames.print?.data[0]).toBe(86);
  });

  it('discards the idle full-quality reply when a new grade arrives during it', async () => {
    let release!: (reply: RenderReply) => void;
    session.sessionStore.setState({ nativeSize: { width: 7028, height: 4688 } });
    fake.renderView.mockResolvedValueOnce(frame(100))
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    await session.requestPrint();
    await vi.advanceTimersByTimeAsync(400);
    expect(fake.renderView.mock.calls[1]![1]).toBe('full');
    session.setAdjustments((a) => ({ ...a, contrast: 30 }));
    const progressId = fake.renderView.mock.calls[1]![2].progress_id;
    expect(progressId).toEqual(expect.any(String));
    expect(fake.cancel).toHaveBeenCalledWith('s1', progressId);
    release({ ...frame(10), tier: 'full' });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.renderView).toHaveBeenCalledTimes(3);
    expect(fake.renderView.mock.calls[2]![2]).toMatchObject({ adjustments: { contrast: 30 } });
    expect(fake.frames.print?.data[0]).toBe(200);
    expect(session.sessionStore.getState().imageVersion).toBe(2);
  });

  it('records decode phases and the first actual preview commit/draw, not merely open completion', async () => {
    fake.thumbnail.mockResolvedValue(frame(50));
    const raw = { open: 1, unpack: 2, process: 3, convert: 4, total: 10, openmp_enabled: true, workers: 8 };
    fake.open.mockResolvedValue({ session: 'new', width: 1, height: 1, kind: 'raw', metadata: {}, params: {},
      timings_ms: { decode: 12, open: 5, raw } });
    session.sessionStore.setState({ selection: null, engineSession: null,
      hostState: { phase: 'ready', hello: { methods: ['render_view'] } as HelloResult } });
    await session.select('/owned/new.ARW');
    await vi.advanceTimersByTimeAsync(0);
    const open = fake.logs.find((message) => message.startsWith('session: open '));
    expect(open).toContain('"raw":{"open":1,"unpack":2,"process":3,"convert":4,"total":10,"openmp_enabled":true,"workers":8}');
    const engineEvents = () => fake.logs.filter((message) => message.startsWith('session: first_view '));
    expect(engineEvents().filter((message) => message.includes('"event":"committed"'))).toHaveLength(1);
    expect(fake.logs.some((message) => message.includes('"event":"draw_submitted"'))).toBe(false);
    session.notePreviewDrawn();
    session.notePreviewDrawn();
    expect(engineEvents().filter((message) => message.includes('"event":"draw_submitted"'))).toHaveLength(1);
    expect(fake.logs.filter((message) => message.startsWith('session: preview_visible ') && message.includes('"event":"draw_submitted"'))).toHaveLength(1);
  });
});

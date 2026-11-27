import type * as ControlsModule from '../controls/controls';
import type * as I18nModule from '../i18n';
// @vitest-environment jsdom
import React, { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionState } from '../state/session';
import type * as PlatformModule from '../platform';
import { ALL_FEATURES } from '@shared/params';
import { encodeSidecar, newSidecar } from '@shared/sidecar';
import { EMPTY_CATALOG } from '@shared/stocks';

const fake = vi.hoisted(() => ({
  select: vi.fn(), request: vi.fn(), renderProof: vi.fn(), cancel: vi.fn(), probe: vi.fn(), sidecarLoad: vi.fn(),
  ensureDir: vi.fn(), pathExists: vi.fn(), log: vi.fn(), storeRead: vi.fn(), storeWrite: vi.fn(), pickFolder: vi.fn(), paint: vi.fn(),
  workspaceBegin: vi.fn(), workspaceEnd: vi.fn(),
  onEvent: vi.fn(), message: vi.fn(), confirm: vi.fn(), reveal: vi.fn(),
  output: { width: 1, height: 1, colorSpace: 'display-p3', data: new Uint8Array([180, 120, 80, 255]) },
}));
vi.mock('../state/session', async () => {
  const { createStore } = await import('zustand/vanilla');
  const { useStore } = await import('zustand');
  const sessionStore = createStore<SessionState>(() => ({} as SessionState));
  return { sessionStore, select: fake.select, setPages: vi.fn(), nextPhotoStocks: () => ({newPhotoFilmStock:'kodak_gold_200', newPhotoPrintStock:'kodak_2383'}),
    useSession: <T,>(selector: (s: SessionState) => T) => useStore(sessionStore, selector) };
});
vi.mock('../state/settings', () => ({ settingsStore: { getState: () => ({ recalculateEffectsAfterCrop: false }) } }));
vi.mock('../host/client', () => ({ host: () => ({ transport: { request: fake.request }, renderProof: fake.renderProof, cancel: fake.cancel, probe: fake.probe, onEvent: fake.onEvent }) }));
vi.mock('../platform', async (original) => ({ ...await original<typeof PlatformModule>(), platform: () => fake }));
vi.mock('../canvas/output', () => ({ useOutput: () => fake.output }));
vi.mock('../canvas/colorSpace', () => ({ paintOutput: fake.paint }));
vi.mock('../windows/Filmstrip', () => ({ Thumb: () => null }));
vi.mock('../controls/controls', async original => ({
  ...await original<typeof ControlsModule>(),
  SectionList: ({children}: {children: ReactNode}) => <>{children}</>,
  Section: ({ children, trailing }: { children: ReactNode; trailing?:ReactNode }) => <section>{trailing}{children}</section>,
  Checkbox: () => null, NumberField: () => null, PillMenu: () => null, ScrubSlider: () => null,
}));
vi.mock('../i18n', async (original) => ({ ...await original<typeof I18nModule>(), default: {language:'en'}, t: (key: string) => key, tz: (english: string) => english, tl: (text: string) => text, isChinese: () => false }));
import { ExportPage } from './ExportPage';
import { sessionStore } from '../state/session';

let root: Root;
let div: HTMLDivElement;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
const reply = () => ({ result: { path: 'D:/out/image.jpg', width: 3000, height: 2000 }, payload: new Uint8Array() });
async function mount() {
  div = document.createElement('div'); document.body.append(div);
  root = createRoot(div);
  await act(async () => { root.render(<ExportPage />); });
}
/** Let the batch's own promise chain, which outlives the click, run to its end. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function click(button: HTMLButtonElement) {
  await act(async () => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // The Node Vitest config uses classic JSX; production Vite uses the React plugin.
  vi.stubGlobal('React', React);
  fake.storeRead.mockResolvedValue(null);
  fake.storeWrite.mockResolvedValue(undefined);
  fake.pickFolder.mockResolvedValue('D:/proof-output');
  fake.sidecarLoad.mockResolvedValue(null);
  fake.ensureDir.mockResolvedValue(undefined);
  fake.pathExists.mockResolvedValue(false);
  fake.probe.mockResolvedValue({ width: 6000, height: 4000, metadata: {} });
  fake.request.mockResolvedValue(reply());
  fake.cancel.mockResolvedValue(true);
  fake.workspaceBegin.mockResolvedValue(71);
  fake.workspaceEnd.mockResolvedValue(undefined);
  fake.onEvent.mockReturnValue(() => {});
  fake.message.mockResolvedValue(undefined);
  fake.confirm.mockResolvedValue(false);
  fake.reveal.mockResolvedValue(undefined);
  sessionStore.setState({ exportOpen: true, picked: ['D:/photos/b.NEF', 'D:/photos/a.NEF'],
    selection: 'D:/photos/a.NEF', engineSession: 'editor', batchExporting: false, developing: false, redecoding: false,
    nativeSize: { width: 6000, height: 4000 }, metadata: {}, gate: structuredClone(ALL_FEATURES),
    pair: null, pairInfo: null,
    catalog: EMPTY_CATALOG, sidecar: structuredClone(newSidecar()), savedGeometry: {},
    hello: { methods: ['export_frame'] } as SessionState['hello'],
  });
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  div?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('export page batch integration', () => {
  it('serializes recipe writes and restores the last successful revision when a later edit fails', async () => {
    const first = deferred<void>();
    fake.storeWrite.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('second write failed'));
    await mount();
    const add = div.querySelector<HTMLButtonElement>('button[title="Add a recipe"]')!;
    const count = () => div.querySelectorAll('.recipe-list .name').length;
    const old = count();
    await click(add); await click(add);
    expect(fake.storeWrite).toHaveBeenCalledOnce();
    expect(div.querySelector<HTMLButtonElement>('[data-testid=export-run]')!.disabled).toBe(true);
    await act(async () => { first.resolve(); });
    await settle();
    expect(count()).toBe(old + 1);
    expect(div.querySelector('[role=alert]')?.textContent).toContain('second write failed');
  });
  it('preserves an unreadable recipe store until it can be loaded', async () => {
    fake.storeRead.mockRejectedValueOnce(new Error('damaged recipe file'));
    await mount();
    expect(div.querySelector('[role=alert]')?.textContent).toContain('damaged recipe file');
    await click(div.querySelector('button[title="Add a recipe"]')!);
    expect(fake.storeWrite).not.toHaveBeenCalled();
  });
  it('shows a recipe write error and restores the durable list after a rejected save', async () => {
    fake.storeWrite.mockRejectedValueOnce(new Error('read-only recipe file'));
    await mount();
    const names = () => Array.from(div.querySelectorAll('.recipe-list .name'), n => n.textContent);
    const before = names();
    await click(div.querySelector('button[title="Add a recipe"]')!);
    await settle();
    expect(div.querySelector('[role=alert]')?.textContent).toContain('read-only recipe file');
    expect(names()).toEqual(before);
    await click(div.querySelector('button[title="Add a recipe"]')!);
    await settle();
    expect(names()).toHaveLength(before.length + 1);
  });
  async function sameDayBatch() {
    const { DEFAULT_RECIPES } = await import('./recipes');
    const picked = Array.from({ length: 12 }, (_, i) => `D:/photos/p${i}.png`);
    const metadata = { datetime_original: '2019-05-06T12:34:56' };
    fake.storeRead.mockResolvedValue([{ ...DEFAULT_RECIPES[2], id: 'date-only',
      naming: { order: ['date'], tokens: ['date'], separator: '_' } }]);
    fake.probe.mockResolvedValue({ width: 64, height: 32, metadata });
    sessionStore.setState({ selection: picked[0]!, picked, metadata });
    await mount();
  }
  it('shows the same capture date as the export and updates the sample when the selection changes', async () => {
    await sameDayBatch();
    const sample = () => div.querySelector('[data-testid=export-sample]')?.textContent;
    expect(sample()).toBe('2019-05-06.png');
    await act(async () => sessionStore.setState({ selection: 'D:/photos/other.png',
      metadata: { datetime_original: '2020:02:29 12:00:00' } }));
    expect(sample()).toBe('2020-02-29.png');
  });
  it('assigns 12 same-day names in one pass and leaves existing suffixes intact', async () => {
    const occupied = new Set(['D:/photos/SpektraLab/2019-05-06-3.png']);
    fake.pathExists.mockImplementation(async (path: string) => occupied.has(path));
    fake.request.mockImplementation(async (_method, args) => {
      expect(occupied.has(args.path)).toBe(false);
      occupied.add(args.path);
      return { ...reply(), result: { path: args.path, width: 64, height: 32 } };
    });
    await sameDayBatch();
    await click(div.querySelector<HTMLButtonElement>('[data-testid=export-run]')!);
    await settle();
    expect(occupied.size).toBe(13);
    expect(occupied.has('D:/photos/SpektraLab/2019-05-06-13.png')).toBe(true);
    expect(fake.pathExists.mock.calls.length).toBe(13);
  });
  it('protects every selected original when an overwrite recipe resolves an existing filename', async () => {
    const { DEFAULT_RECIPES } = await import('./recipes');
    const picked = ['D:/photos/twin.png', 'D:/photos/twin.tif'];
    fake.storeRead.mockResolvedValue([{ ...DEFAULT_RECIPES[1], id: 'collision', name: 'TIFF', subfolder: '',
      existing: 'overwrite', naming: { order: ['originalName'], tokens: ['originalName'], separator: '_' } }]);
    sessionStore.setState({ picked, selection: picked[0]!, hello: { methods: ['export_frame'],
      frame_options: ['protected-sources'] } as SessionState['hello'] });
    fake.pathExists.mockResolvedValue(true);
    await mount(); await click(div.querySelector('[data-testid=export-run]')!);
    expect(fake.request.mock.calls[0]?.[1]).toMatchObject({ path: picked[1], protected_sources: picked });
  });
  it.each(['jpeg', 'heif'] as const)('refuses saved %s HDR on a bypassed target and preflights the whole batch', async (format) => {
    const { DEFAULT_RECIPES } = await import('./recipes');
    const recipe = { ...DEFAULT_RECIPES[0]!, id: 'saved-hdr', name: 'Saved HDR', format, hdr: true };
    fake.storeRead.mockResolvedValue([recipe]);
    const background = structuredClone(newSidecar());
    background.noFilm = true;
    fake.sidecarLoad.mockResolvedValue(encodeSidecar(background));
    sessionStore.setState({ hello: { methods: ['export_frame'], hdr_formats: ['jpeg', 'heif'] } as SessionState['hello'] });
    await mount();
    const run = div.querySelector<HTMLButtonElement>('[data-testid=export-run]')!;
    expect(run.disabled).toBe(false);
    await click(run); await settle();
    expect(fake.request).not.toHaveBeenCalled();
    expect(div.textContent).toContain('1 not started');
    expect(div.textContent).toContain('Turn off the HDR gain map');
    await act(async () => sessionStore.setState({ sidecar: background }));
    expect(div.querySelector<HTMLButtonElement>('[data-testid=export-run]')!.disabled).toBe(true);
  });
  it('freezes bypass for selected unsaved and background photos throughout a batch', async () => {
    const selected = structuredClone(newSidecar()), background = structuredClone(newSidecar());
    selected.noFilm = true; background.noFilm = true;
    selected.params.filmEdge.active = true; selected.geometry.quarterTurns = 1;
    selected.geometry.crop = { x: .1, y: .2, width: .7, height: .6 };
    selected.adjustments.exposure = 1.25;
    background.adjustments.exposure = -.5;
    sessionStore.setState({ sidecar: selected });
    fake.sidecarLoad.mockResolvedValue(encodeSidecar(background));
    const pending = deferred<ReturnType<typeof reply>>();
    fake.request.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(reply());
    await mount(); await click(div.querySelector('[data-testid=export-run]')!);
    expect(fake.request.mock.calls[0]![1]).toMatchObject({ source_path: 'D:/photos/b.NEF', no_film: true, adjustments: { exposure: -.5 } });
    selected.noFilm = false; selected.adjustments.exposure = 8;
    await act(async () => { pending.resolve(reply()); });
    expect(fake.request.mock.calls[1]![1]).toMatchObject({ source_path: 'D:/photos/a.NEF', no_film: true,
      adjustments: { exposure: 1.25 }, geometry: { quarterTurns: 1, crop: { width: .7 } },
      source_geometry: { quarterTurns: 0, crop: { width: 1 } } });
    expect(sessionStore.getState().batchExporting).toBe(false);
  });
  it('freezes the selected unsaved grade, exports sequentially and never selects another photo', async () => {
    sessionStore.getState().sidecar.adjustments.exposure = 1.5;
    const before = sessionStore.getState();
    const pending = deferred<ReturnType<typeof reply>>();
    fake.request.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(reply());
    await mount();
    expect(fake.paint).not.toHaveBeenCalled();
    expect(div.textContent).toContain('Update the engine to use export soft proofing');
    await click(div.querySelector('[data-testid=export-run]')!);
    expect(fake.request).toHaveBeenCalledOnce();
    expect(fake.workspaceBegin).toHaveBeenCalledOnce();
    expect(fake.workspaceEnd).not.toHaveBeenCalled();
    expect(fake.request.mock.calls[0]![0]).toBe('export_frame');
    expect(fake.request.mock.calls[0]![1]).toMatchObject({ source_path: 'D:/photos/b.NEF', session: undefined });
    expect(sessionStore.getState().selection).toBe(before.selection);
    expect(sessionStore.getState().sidecar).toBe(before.sidecar);
    // Even an external mutation after the first job started cannot change
    // the selected photo's already-frozen export snapshot.
    sessionStore.getState().sidecar.adjustments.exposure = 9;
    await act(async () => { pending.resolve(reply()); });
    expect(fake.request).toHaveBeenCalledTimes(2);
    expect(fake.request.mock.calls[1]![1]).toMatchObject({ session: 'editor',
      source_path: 'D:/photos/a.NEF', adjustments: { exposure: 1.5 } });
    expect(fake.select).not.toHaveBeenCalled();
    expect(sessionStore.getState().engineSession).toBe('editor');
    expect(sessionStore.getState().batchExporting).toBe(false);
    expect(fake.workspaceEnd).toHaveBeenCalledExactlyOnceWith(71);
    expect(div.textContent).toContain('2 written, 0 skipped, 0 failed');
  });
  it('cancels a private job by progress id, skips later frames and keeps truthful progress', async () => {
    const pending = deferred<ReturnType<typeof reply>>();
    fake.request.mockReturnValueOnce(pending.promise);
    fake.cancel.mockImplementation(async () => { pending.reject(Object.assign(new Error('cancelled'), { code: 'cancelled' })); return true; });
    await mount();
    await click(div.querySelector('[data-testid=export-run]')!);
    const job = fake.request.mock.calls[0]![1];
    const stop = [...div.querySelectorAll('button')].find((b) => b.textContent === 'Stop')!;
    await click(stop);
    expect(fake.cancel).toHaveBeenCalledExactlyOnceWith('', job.progress_id);
    expect(fake.request).toHaveBeenCalledOnce();
    expect(fake.select).not.toHaveBeenCalled();
    expect(sessionStore.getState().selection).toBe('D:/photos/a.NEF');
    expect(sessionStore.getState().batchExporting).toBe(false);
    expect(div.textContent).toContain('0 written, 0 skipped, 0 failed, 2 cancelled');
    expect(div.textContent).toContain('cancelled');
    expect(fake.workspaceEnd).toHaveBeenCalledExactlyOnceWith(71);
    await settle();
    expect(fake.confirm).not.toHaveBeenCalled();
    expect(fake.message).not.toHaveBeenCalled();
  });
  it('does not start any export or release an unowned lease when another process owns the workspace', async () => {
    fake.workspaceBegin.mockRejectedValue(new Error('Workspace busy'));
    await mount(); await click(div.querySelector('[data-testid=export-run]')!);
    expect(fake.request).not.toHaveBeenCalled();
    expect(fake.workspaceEnd).not.toHaveBeenCalled();
    expect(sessionStore.getState().batchExporting).toBe(false);
    expect(div.textContent).toContain('Workspace busy');
  });
  it('clears the batch UI even if releasing the lease reports an error', async () => {
    fake.workspaceEnd.mockRejectedValue(new Error('Lease release failed'));
    await mount(); await click(div.querySelector('[data-testid=export-run]')!);
    expect(fake.workspaceEnd).toHaveBeenCalledExactlyOnceWith(71);
    expect(sessionStore.getState().batchExporting).toBe(false);
    expect(fake.log).toHaveBeenCalledWith('error', expect.stringContaining('Lease release failed'));
  });
  it('blocks export with a clear message when the host only supports the older methods', async () => {
    sessionStore.setState({ hello: { methods: ['render', 'write_image', 'export_image'] } as SessionState['hello'] });
    await mount();
    expect((div.querySelector('[data-testid=export-run]') as HTMLButtonElement).disabled).toBe(true);
    expect(div.textContent).toContain('Update the engine to export');
    expect(fake.request).not.toHaveBeenCalled();
  });
});

describe('export progress and completion', () => {
  const run = () => div.querySelector('[data-testid=export-run]') as HTMLButtonElement;
  const bar = () => div.querySelector('[data-testid=export-progress]')!;
  const progress = (fields: Record<string, unknown>) => act(async () => {
    (fake.onEvent.mock.calls[0]![0] as (e: Record<string, unknown>) => void)({ event: 'progress', session: '', ...fields });
  });
  it('moves the bar with the active job’s progress events and ignores other jobs', async () => {
    const unsubscribe = vi.fn();
    fake.onEvent.mockReturnValue(unsubscribe);
    const pending = deferred<ReturnType<typeof reply>>();
    fake.request.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(reply());
    await mount(); await click(run());
    const job = fake.request.mock.calls[0]![1] as { progress_id: string };
    expect(bar().getAttribute('aria-valuenow')).toBe('0');
    await progress({ progress_id: 'another-job', fraction: 0.9, stage: 'render' });
    expect(bar().getAttribute('aria-valuenow')).toBe('0');
    await progress({ progress_id: job.progress_id, fraction: 0.5, stage: 'render' });
    expect(bar().getAttribute('aria-valuenow')).toBe('25');
    expect(div.textContent).toContain('0 of 2 processed · rendering 50%');
    await progress({ progress_id: job.progress_id, fraction: 1, stage: 'done' });
    expect(bar().getAttribute('aria-valuenow')).toBe('50');
    expect(unsubscribe).not.toHaveBeenCalled();
    await act(async () => { pending.resolve(reply()); });
    await settle();
    expect(bar()).toBeNull();
    expect(div.textContent).toContain('2 written, 0 skipped, 0 failed');
    expect(div.textContent).not.toContain('%');
    expect(fake.onEvent).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
  it('a frame that fails mid-stage leaves no stage behind either', async () => {
    const pending = deferred<ReturnType<typeof reply>>();
    fake.request.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(reply());
    await mount(); await click(run());
    const job = fake.request.mock.calls[0]![1] as { progress_id: string };
    await progress({ progress_id: job.progress_id, fraction: 0.4, stage: 'render' });
    expect(div.textContent).toContain('rendering 40%');
    await act(async () => { pending.reject(new Error('disk full')); });
    await settle();
    expect(div.querySelector('[data-testid=export-result]')!.textContent).toContain('1 written, 0 skipped, 1 failed');
    expect(div.textContent).not.toContain('%');
    expect(div.textContent).toContain('disk full');
  });
  it('a stop during encoding leaves no stage behind, and the summary survives reopening', async () => {
    const pending = deferred<ReturnType<typeof reply>>();
    fake.request.mockReturnValueOnce(pending.promise);
    fake.cancel.mockImplementation(async () => { pending.reject(Object.assign(new Error('cancelled'), { code: 'cancelled' })); return true; });
    await mount(); await click(run());
    const job = fake.request.mock.calls[0]![1] as { progress_id: string };
    await progress({ progress_id: job.progress_id, fraction: 0.6, stage: 'encode' });
    expect(div.textContent).toContain('0 of 2 processed · encoding 60%');
    await click([...div.querySelectorAll('button')].find((b) => b.textContent === 'Stop')!);
    await settle();
    expect(div.querySelector('[data-testid=export-result]')!.textContent).toContain('2 cancelled');
    expect(bar()).toBeNull();
    expect(div.textContent).toContain('cancelled');
    // Reopening clears transient progress and keeps the previous result.
    await act(async () => { sessionStore.setState({ exportOpen: false }); });
    await act(async () => { sessionStore.setState({ exportOpen: true }); });
    expect(div.querySelector('[data-testid=export-status]')!.textContent).toBe('');
    expect(div.querySelector('[data-testid=export-result]')!.textContent).toContain('2 cancelled');
    expect(div.textContent).not.toContain('stopped');
    expect(run()).toBeTruthy();
  });
  it('reports success in the left summary and reveals the file only on request', async () => {
    await mount(); await click(run()); await settle();
    expect(div.querySelector('[data-testid="export-result"]')?.textContent).toContain('2 written, 0 skipped, 0 failed');
    expect(fake.confirm).not.toHaveBeenCalled(); expect(fake.message).not.toHaveBeenCalled();
    expect(fake.reveal).not.toHaveBeenCalled();
    await click(Array.from(div.querySelectorAll('button')).find(b=>b.textContent==='Show in folder')!);
    expect(fake.reveal).toHaveBeenCalledExactlyOnceWith('D:/out/image.jpg');
  });
  it('shows partial and total failure in the summary', async () => {
    fake.request.mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(reply());
    await mount(); await click(run()); await settle();
    const result=()=>div.querySelector('[data-testid="export-result"]')?.textContent;
    expect(result()).toContain('1 written, 0 skipped, 1 failed');
    expect(div.textContent).toContain('disk full');
    fake.request.mockRejectedValue(new Error('disk full'));
    await click(run()); await settle();
    expect(result()).toContain('0 written, 0 skipped, 2 failed');
    expect(fake.confirm).not.toHaveBeenCalled(); expect(fake.message).not.toHaveBeenCalled();
  });
});

describe('export recipe proof', () => {
  const proofReply = (generation: number, colorSpace = 'Display P3') => ({
    ...fake.output, proof: { generation, file_width: 6000, file_height: 4000, color_space: colorSpace,
      bit_depth: 8 as const, stats: { pixels: 24_000_000, outside_fraction: .02, moved_fraction: .1, clipped_fraction: .003 },
      compression_simulated: false as const, print_cached: true },
  });
  it('reuses a finished proof after reopen and defers hidden grid proofing', async () => {
    vi.useFakeTimers();
    sessionStore.setState({hello:{methods:['export_frame','render_proof']} as SessionState['hello']});
    fake.renderProof.mockImplementation(async ({generation}:{generation:number})=>proofReply(generation));
    const tick=()=>act(async()=>{await vi.advanceTimersByTimeAsync(300);});
    await mount();await tick();expect(fake.renderProof).toHaveBeenCalledOnce();
    await act(async()=>sessionStore.setState({exportOpen:false}));await tick();
    await act(async()=>sessionStore.setState({exportOpen:true}));await tick();
    expect(fake.renderProof).toHaveBeenCalledOnce();
    await click([...div.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='Grid')!);
    await act(async()=>sessionStore.setState({batchExporting:true}));await tick();
    await act(async()=>sessionStore.setState({batchExporting:false}));await tick();
    expect(fake.renderProof).toHaveBeenCalledOnce();
  });
  it('refuses ordinary saved bypass on an old host and also refuses DI until film simulation is restored', async () => {
    vi.useFakeTimers();
    const sidecar = structuredClone(newSidecar()); sidecar.noFilm = true; sidecar.params.filmEdge.active = true;
    sidecar.geometry.crop = { x: .1, y: .2, width: .6, height: .7 };
    sessionStore.setState({ sidecar, gate: { ...ALL_FEATURES, noFilm: false },
      hello: { methods: ['export_frame', 'render_proof', 'export_cineon'] } as SessionState['hello'] });
    fake.renderProof.mockImplementation(async ({ generation }: { generation: number }) => proofReply(generation));
    await mount(); await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    expect((div.querySelector('[data-testid=export-run]') as HTMLButtonElement).disabled).toBe(true);
    expect(div.textContent).toContain('without film simulation');
    expect(fake.renderProof).not.toHaveBeenCalled();
    await act(async () => div.querySelectorAll('.recipe-list .stock-row')[3]!
      .dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    expect((div.querySelector('[data-testid=export-run]') as HTMLButtonElement).disabled).toBe(true);
    expect(fake.renderProof).not.toHaveBeenCalled();
    expect(div.textContent).toContain('Enable film simulation');
  });
  it('does not display or accept a proof from the previous film mode while bypass changes', async () => {
    vi.useFakeTimers();
    sessionStore.setState({ hello: { methods: ['export_frame', 'render_proof'] } as SessionState['hello'] });
    const bypass = deferred<ReturnType<typeof proofReply>>();
    fake.renderProof.mockResolvedValueOnce(proofReply(1)).mockReturnValueOnce(bypass.promise);
    await mount(); await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    const canvas = div.querySelector('[data-testid=export-proof]') as HTMLCanvasElement;
    await act(async () => sessionStore.setState({ sidecar: { ...sessionStore.getState().sidecar, noFilm: true } }));
    expect(canvas.style.display).toBe('none');
    await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    expect(fake.renderProof.mock.calls[1]![0].no_film).toBe(true);
    await act(async () => sessionStore.setState({ sidecar: { ...sessionStore.getState().sidecar, noFilm: false } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    expect(fake.renderProof).toHaveBeenCalledTimes(2); // exact film proof restored while bypass is outstanding
    expect(canvas.style.display).not.toBe('none');
    await act(async () => { bypass.resolve(proofReply(2, 'stale bypass')); });
    expect(fake.paint).toHaveBeenCalledTimes(2);
    expect(div.querySelector('[data-testid=proof-stats]')?.textContent).not.toContain('stale bypass');
  });
  it('keeps a finished proof when only recipe naming or destination settings change', async () => {
    vi.useFakeTimers();
    sessionStore.setState({ hello: { methods: ['export_frame', 'render_proof'] } as SessionState['hello'] });
    fake.renderProof.mockImplementation(async ({ generation }: { generation: number }) => proofReply(generation));
    await mount(); await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    expect(fake.renderProof).toHaveBeenCalledOnce();
    const fields = div.querySelectorAll<HTMLInputElement>('input.unit-field');
    await type(fields[0]!, 'My export');
    await type(fields[1]!, 'Approved');
    await click([...div.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Beside the original')!);
    await click([...div.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Film')!);
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(fake.storeWrite).toHaveBeenCalled();
    expect(fake.renderProof).toHaveBeenCalledOnce();
    expect(fake.cancel).not.toHaveBeenCalled();
    expect(fake.paint).toHaveBeenCalledOnce();
    expect((div.querySelector('[data-testid=export-proof]') as HTMLCanvasElement).style.display).not.toBe('none');
  });
  it('retains the same photo while updating, but hides it on selection changes and discards late results', async () => {
    vi.useFakeTimers();
    sessionStore.setState({ hello: { methods: ['export_frame', 'render_proof'] } as SessionState['hello'] });
    const update = deferred<ReturnType<typeof proofReply>>(), nextPhoto = deferred<ReturnType<typeof proofReply>>();
    fake.renderProof.mockResolvedValueOnce(proofReply(1)).mockReturnValueOnce(update.promise).mockReturnValueOnce(nextPhoto.promise);
    await mount(); await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    await act(async () => div.querySelectorAll('.recipe-list .stock-row')[1]!
      .dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const canvas = div.querySelector('[data-testid=export-proof]') as HTMLCanvasElement;
    expect(canvas.style.display).not.toBe('none');
    expect(div.querySelector('[role=status]')?.textContent).toContain('Updating export proof');
    expect(div.querySelector('[data-testid=proof-stats]')?.textContent).toContain('Before JPEG compression');
    await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    await act(async () => sessionStore.setState({ selection: 'D:/photos/b.NEF', engineSession: 'next-editor' }));
    expect(canvas.style.display).toBe('none');
    expect(div.querySelector('[data-testid=proof-stats]')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    const latest = fake.renderProof.mock.calls[2]![0];
    const current = proofReply(latest.generation, 'ProPhoto RGB');
    await act(async () => { nextPhoto.resolve(current); });
    expect(canvas.style.display).not.toBe('none');
    expect(fake.paint).toHaveBeenLastCalledWith(canvas, current);
    await act(async () => { update.resolve(proofReply(2, 'stale recipe')); });
    expect(fake.paint).toHaveBeenCalledTimes(2);
    expect(div.querySelector('[data-testid=proof-stats]')?.textContent).toContain('ProPhoto RGB');
  });
  it('uses a frozen export snapshot and ignores a superseded recipe response', async () => {
    vi.useFakeTimers();
    sessionStore.setState({ displaySpace: 'display-p3', hello: { methods: ['export_frame', 'render_proof'],
      export_spaces: ['sRGB', 'display-p3', 'prophoto', 'adobe-rgb', 'rec2020'] } as SessionState['hello'] });
    const first = deferred<ReturnType<typeof proofReply>>(), second = deferred<ReturnType<typeof proofReply>>();
    fake.renderProof.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    expect(fake.renderProof).toHaveBeenCalledOnce();
    const before = fake.renderProof.mock.calls[0]![0];
    expect(before).toMatchObject({ session: 'editor', format: 'jpeg', color_space: 'display-p3', display: 'display-p3', long_edge: 0 });
    expect(before).not.toHaveProperty('path');
    await act(async () => { div.querySelectorAll('.recipe-list .stock-row')[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(fake.cancel).toHaveBeenCalledWith('editor', before.progress_id);
    await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    const latest = fake.renderProof.mock.calls[1]![0];
    expect(latest).toMatchObject({ format: 'tiff16', color_space: 'prophoto' });
    const current = proofReply(latest.generation, 'ProPhoto RGB');
    await act(async () => { second.resolve(current); });
    expect(fake.paint).toHaveBeenLastCalledWith(div.querySelector('canvas'), current);
    expect(div.querySelector('[data-testid=proof-stats]')?.textContent).toContain('6000 × 4000');
    expect(div.querySelector('[data-testid=proof-stats]')?.textContent).toContain('2.00%');
    await act(async () => { first.resolve(proofReply(before.generation)); });
    expect(fake.paint).toHaveBeenCalledOnce();
    expect(fake.request).not.toHaveBeenCalled();
  });
  it('cancels a proof when the page closes and never paints its late result', async () => {
    vi.useFakeTimers();
    sessionStore.setState({ hello: { methods: ['render_proof', 'export_frame'] } as SessionState['hello'] });
    const pending = deferred<ReturnType<typeof proofReply>>(); fake.renderProof.mockReturnValue(pending.promise);
    await mount(); await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    const request = fake.renderProof.mock.calls[0]![0];
    await act(async () => { sessionStore.setState({ exportOpen: false }); });
    expect(fake.cancel).toHaveBeenCalledWith('editor', request.progress_id);
    await act(async () => { pending.resolve(proofReply(request.generation)); });
    expect(fake.paint).not.toHaveBeenCalled();
  });
});

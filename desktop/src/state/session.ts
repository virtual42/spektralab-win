import { toggleGroup } from '../shared/adjustmentGroups';
import { checkAdaptiveCancel } from './adaptiveMasks';
import { pickRange } from '../shared/selection';
import { tf } from '../i18n';
import { tl } from '../i18n';
// session.ts — the one session (the Mac's `Model/Session.swift`, reduced to
// what this port carries): the library, the open frame and its edits, the
// engine session behind it, undo, the clipboard and the view.
//
// Three kinds of edit, three costs (ARCHITECTURE.md §7.1):
//   params      → a `set_params` delta and a render (reprint if print-only)
//   adjustments → a cached GPU view; never re-develops the film
//   geometry    → cached GPU view after commit; crop gestures draw locally
//
// Pixels do not live in this store: `frames.ts` holds them, and the store
// carries a version number the canvas watches.

import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { HelloResult, HostState, FileMetadata, PairInfo, Tier } from '@shared/protocol';
import {
  type FeatureGate,
  type FilmParams,
  type AEMethod,
  applyAEMethod,
  aeMethodOf,
  type FilmSide,
  ALL_FEATURES,
  FILM_FRAME_CUSTOM,
  delta as paramsDelta,
  featureGate,
  filmFormatMM,
  filmFrameNamed,
  fullDelta,
  manualPrintStockFor,
  normalizeStockPair,
  paramsForFilmStock,
  SCENE_LATITUDE_DEFAULT,
  jsonEqual,
  clamp,
} from '@shared/params';
import { type Adjustments, ADJUSTMENTS_DEFAULT } from '@shared/adjustments';
import { validateMaskDocument,type LocalMask } from '@shared/localMasks';
import { adaptLayers,useAdaptiveJobs } from './adaptiveMasks';
import { type Geometry, GEOMETRY_DEFAULT, isIdentity, outputSize,constrained } from '@shared/geometry';
import { canvasGeometryFor, edgeEffective, gateFramed, geometryInNegative, resolveFilmEdgeParams, sourceGeometryFor } from '@shared/filmEdge';
import { type HalfFramePair, type PairHole, type PairLayer, type PairPlacement, type PairSide, PAIR_SIDES,
  decodePair, encodePair, isPairPath, newHole, newPair, pairFilmFormat, pairRects, pairFitRegion, pairSnapshotFor, pairWithMeterReadings, printTrim, resolvePairParams } from '@shared/pair';
import { type CameraExposurePreset, type DecodeSettings, type Sidecar, decodeSidecar, encodeSidecar, newSidecar } from '@shared/sidecar';
import { decodeWire, isRawPath, modeOf } from '@shared/whiteBalance';
import { type ClipboardGroup, type SettingsClip, CLIPBOARD_GROUPS, applyClip } from '@shared/clipboard';
import { EMPTY_CATALOG, type StockCatalog, loadCatalog } from '@shared/stocks';
import { type LatitudeReply, type PlacementIssue, type PlacementSide, type PlacementWindow,
  applyLatitudeFit, fitPlacement, latitudeRequest, measuredFromReply, placementIntent, placementLanding, placementWindow } from '@shared/latitude';
import { HostCallError, host, type RgbaImage } from '../host/client';
import { type FileEntry, baseName, dirName, platform } from '../platform';
import { recentKey, pathKey, type RecentItem } from './recent';
import { forgetRecentFolder, rememberFolder, rememberItem, rememberActive, settingsStore } from './settings';
import { resetMaskGroup, resetFinishedGroup, type AdjustmentTarget } from '../shared/adjustmentGroups';
import { newPhotoSidecar, type NewPhotoDefaults } from '@shared/newPhotoDefaults';
import { frameImages, makeThumbFromPrint, THUMB_EDGE, type DisplayPrint } from './frames';
import { thumbs } from './thumbs';
import { frameOrder } from './frameOrder';
import { effectiveAdjustments } from '../shared/adjustmentGroups';
import { nativeDetail } from './nativeDetail';
import { displayCacheKey, readDisplayDetail, forgetDisplayMemoryCache, peekDisplayCache, readDisplayCache, writeDisplayCache, type DisplayCacheDescriptor, type DisplayCacheOptions } from './displayCache';
import { PreviewQueue } from './previewQueue';
import { tz } from '../i18n';
import { hostMessage } from '../host/messages';
import { clampZoom, steppedZoom } from '../canvas/zoom';
import { cameraExposureEV } from '@shared/cameraExposure';
import { chooseFolderImport, finishFolderImport } from './folderImport';
import { encodeHistory, HISTORY_LIMIT, snapshot, type EditSnapshot } from '@shared/history';
import { historyName, loadHistory, saveHistory } from './history';

export type Tool = 'select' | 'hand' | 'crop' | 'neutral' | 'printNeutral' | 'mask' | 'guide';

export interface ViewState {
  /** A hand drag can move an image even along axes that fit in the window. */
  freePan?: boolean;
  /** Fit the output to the canvas; when false, `zoom` is native px → device px. */
  fit: boolean;
  zoom: number;
  /** Pan: the output point (0…1) at the canvas centre. */
  cx: number;
  cy: number;
}

export type UndoEntry = EditSnapshot;

export interface LatitudeState {
  reply: LatitudeReply | null;
  session: string | null;
  frame: string | null;
  stamp: string | null;
  failure: string | null;
  refusal: PlacementIssue | null;
}
const EMPTY_LATITUDE: LatitudeState = { reply: null, session: null, frame: null, stamp: null, failure: null, refusal: null };

export interface SessionState {
  previewHold?: AdjustmentTarget;
  missingRecent?: string[];
  recognition?: {session:string; id:string};
  // host
  hostState: HostState;
  hello: HelloResult | null;
  gate: FeatureGate;
  unsupported: string[];
  catalog: StockCatalog;
  // library
  folder: string | null;
  frames: FileEntry[];
  selection: string | null;
  picked: string[];
  pickAnchor: string | null;
  savedGeometry: Record<string, Geometry>;
  thumbVersion: number;
  // the open frame
  sidecar: Sidecar;
  pair: HalfFramePair | null;
  pairInfo: PairInfo | null;
  pairLayer: PairLayer;
  pairPlacing: boolean;
  engineSession: string | null;
  nativeSize: { width: number; height: number } | null;
  metadata: FileMetadata | null;
  /** The open frame's kind as the host decoded it (`raw`, `tiff`, …); null until it lands. */
  frameKind: string | null;
  /** A decode-setting change (white balance) is being re-decoded. */
  redecoding: boolean;
  limitedNeutral?: { side: PairSide | null; temperature: number; tint: number };
  imageVersion: number;
  badge: Tier | null;
  developing: boolean;
  status: string;
  lastError: string | null;
  renderIssue: 'decode'|'full'|'previous'|'uncropped'|'unavailable'|null;
  /** Disk edits never silently replace unsaved edits in the current editor. */
  externalEditConflict: boolean;
  latitude: LatitudeState;
  exposureReadings: { key: string; ev: number }[];
  // view
  tool: Tool;
  view: ViewState;
  detailStatus: 'loading'|'ready'|'failed'|null;
  fitZoom: number;
  /** The canvas in device px (the navigator draws the visible part from it). */
  canvasPx: { width: number; height: number };
  showingOriginal: boolean;
  peekingOriginal: boolean;
  backgroundRefinementPaused: boolean;
  comparing: boolean;
  comparePosition: number;
  gamutCheck:'none'|'srgb'|'adobe-rgb';
  displaySpace: 'srgb' | 'display-p3';
  /** Actual WebGL limit; null until the canvas has created its context. */
  maxTextureSize: number | null;
  // edits
  undo: UndoEntry[];
  redo: UndoEntry[];
  clipboard: SettingsClip | null;
  clipboardGroups: ClipboardGroup[];
  // pages
  exportOpen: boolean;
  exportTargets?: string[];
  settingsOpen: boolean;
  aboutOpen: boolean;
  batchExporting: boolean;
}

const INITIAL: SessionState = {
  hostState: { phase: 'starting' },
  hello: null,
  gate: ALL_FEATURES,
  unsupported: [],
  catalog: EMPTY_CATALOG,
  folder: null,
  frames: [],
  selection: null,
  picked: [],
  pickAnchor: null,
  savedGeometry: {},
  thumbVersion: 0,
  sidecar: newSidecar(),
  pair: null,
  pairInfo: null,
  pairLayer: 'film',
  pairPlacing: false,
  engineSession: null,
  nativeSize: null,
  metadata: null,
  frameKind: null,
  redecoding: false,
  imageVersion: 0,
  badge: null,
  developing: false,
  status: '',
  lastError: null, renderIssue:null,
  externalEditConflict: false,
  latitude: EMPTY_LATITUDE,
  exposureReadings: [],
  tool: 'select',
  detailStatus: null,
  fitZoom: 1,
  canvasPx: { width: 1, height: 1 },
  view: { fit: true, zoom: 1, cx: 0.5, cy: 0.5 },
  showingOriginal: false,
  peekingOriginal: false,
  backgroundRefinementPaused: false,
  comparing: false,
  comparePosition: 0.5,
  gamutCheck:'none',
  displaySpace: 'srgb',
  maxTextureSize: null,
  undo: [],
  redo: [],
  clipboard: null,
  clipboardGroups: CLIPBOARD_GROUPS.filter(group => !['crop', 'sceneMasks', 'printMasks', 'adaptiveMasks'].includes(group)),
  exportOpen: false,
  settingsOpen: false,
  aboutOpen: false,
  batchExporting: false,
};

export const sessionStore = createStore<SessionState>(() => INITIAL);
export const useSession = <T>(sel: (s: SessionState) => T): T => useStore(sessionStore, sel);
const get = () => sessionStore.getState();
const set = (p: Partial<SessionState>) => sessionStore.setState(p);

// ------------------------------------------------------------ the scheduler
//
// "Sent vs wanted" (`RenderScheduler.swift`): one render in flight; edits
// made while it runs only move what is wanted, and the loop catches up with
// the newest state when it lands. The original-resolution render starts
// 400 ms after the last edit and is dropped if anything moved meanwhile.

let sentParams: FilmParams | null = null;
let sentPair: string | null = null;
let savedPair: { path: string; value: string } | null = null;
const pairHoleGeneration = { left: 0, right: 0 };
let pairDecodeSave: Promise<void> = Promise.resolve();
let openingTask: Promise<void> = Promise.resolve();
let liveDisplayKey: { session: string; key: string } | null = null;
let previewIdleTimer: ReturnType<typeof setTimeout> | null = null;

const cameraDescriptor = (path: string): DisplayCacheDescriptor => ({ kind: 'original', sources: [path],
  configuration: { version: 1, embeddedCameraPreview: true, longEdge: 2048, display: 'srgb', format: 'rgba8' } });

/** Import previews never open an engine session or fall back to RAW decode. */
export const importPreviews = new PreviewQueue(async ({ path }, signal) => {
  if (!get().hello?.thumbnail_options?.includes('embedded-only')) return 'skipped';
  const key = await displayCacheKey(cameraDescriptor(path));
  if (signal.aborted) return;
  if (!key) return 'skipped'; // Persistent prebuilding requires the native file-identity key.
  const paths = get().frames.map((f) => f.path), index = paths.indexOf(get().selection ?? '');
  const near = Math.abs(paths.indexOf(path) - index) <= 1;
  // Neighbour film pictures are display-only too; prime at most two, never
  // decode a second RAW or create another GPU session for prefetching. Prefer
  // an existing full picture before letting its camera JPEG consume RAM too.
  let fullReady = false;
  if (near && !signal.aborted) {
    const raw = path === get().selection ? null : await platform().sidecarLoad(path).catch(() => null);
    const sidecar = path === get().selection ? get().sidecar : raw ? filmStageSidecar(decodeSidecar(raw)) : null;
    if (sidecar?.params.filmEdge.seeded && !signal.aborted) {
      const snapshot = { ...get(), selection: path, pair: null, sidecar, tool: 'select' as const, view: { ...get().view, fit: true } };
      const desc = cachedDisplayDescriptor('print', snapshot);
      if (desc) {
        const printKey = await displayCacheKey(desc);
        if (!signal.aborted) {
          forgetDisplayMemoryCache(key);
          fullReady = !!await readDisplayCache(printKey);
        }
      }
    }
  }
  if (signal.aborted) return;
  const retain = near && !fullReady;
  const found = await readDisplayCache(key, { retain });
  if (signal.aborted) return;
  if (!found) {
    const image = await host().thumbnail(path, 2048, true);
    if (signal.aborted) return;
    if (!await writeDisplayCache(key, image, { retain })) return 'skipped';
  }
});
importPreviews.setForegroundBusy(true);

export function startRecognition(session:string,id:string) {
  stopRecognition();
  if(fullTimer)clearTimeout(fullTimer);
  interruptFullView();
  foregroundWork();set({recognition:{session,id}});
}
export function finishRecognition(id:string) {
  if(get().recognition?.id!==id)return;
  set({recognition:undefined});resumePreviewsWhenIdle();scheduleFull();
}
export function stopRecognition() {
  const job=get().recognition;if(!job)return;
  set({recognition:undefined});
  void host().cancel(job.session,job.id).catch(()=>{});
  resumePreviewsWhenIdle();scheduleFull();
}
function foregroundWork() {
  if (previewIdleTimer) clearTimeout(previewIdleTimer);
  previewIdleTimer = null;
  importPreviews.setForegroundBusy(true);
}
function resumePreviewsWhenIdle() {
  if (previewIdleTimer) clearTimeout(previewIdleTimer);
  previewIdleTimer = setTimeout(() => {
    previewIdleTimer = null;
    const s = get();
    if (!s.recognition && !s.developing && !s.redecoding && !s.batchExporting && !s.exportOpen && !inFlight && !originalInFlight
      && s.hostState.phase === 'ready') importPreviews.setForegroundBusy(false);
  }, 1200);
}
function queueImportPreviews() {
  const s = get();
  importPreviews.replace(s.hello?.thumbnail_options?.includes('embedded-only')
    ? s.frames.filter((f) => isRawPath(f.path)).map((f) => ({ path: f.path, key: JSON.stringify([f.path, f.size, f.mtime_ms]) })) : [], s.selection ?? undefined);
}
let wantedGen = 0;
let inFlight = false;
let fullViewPauses=0;
/** Let an interactive chooser use the engine before an automatic full render. */
export function pauseFullView():()=>void {
  ++fullViewPauses;
  if(fullTimer)clearTimeout(fullTimer);
  interruptFullView();
  let released=false;
  return ()=>{
    if(released)return;
    released=true;
    if(--fullViewPauses===0)scheduleFull();
  };
}
type ViewJob = { session: string; id: string; cancelled: boolean; sent: boolean };
let fullView: ViewJob | undefined, liveView: ViewJob | undefined, stripView: ViewJob | undefined;
function cancelView(job?: ViewJob) {
  if (!job || job.cancelled) return;
  job.cancelled = true;
  if (job.sent) void host().cancel?.(job.session, job.id).catch(() => {});
}
function interruptFullView() {
  cancelView(fullView);
}
let fullTimer: ReturnType<typeof setTimeout> | null = null;
let latitudeTimer: ReturnType<typeof setTimeout> | null = null;
let latitudeGeneration = 0;
let placementTask: number | null = null;
let placementTaskGeneration = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let savePending = false;
let saveRevision = 0;
let saveTask: Promise<void> | null = null;
let agentRevision: string | undefined;
let agentPolling = false;
let agentPollTimer: ReturnType<typeof setInterval> | null = null;
const pendingExternalPaths = new Set<string>();
let savedDocument: { path: string; content: string } | null = null;
const pairSourceSidecars = new Map<string, Sidecar>();
let pairTimer: ReturnType<typeof setTimeout> | null = null;
let lastUndoAt = 0;
let openGen = 0;
let originalGeneration = 0;
let originalInFlight = false;
let lastOriginal: { key: string; edge: number } | null = null;
let warmOriginal: { key: string; path: string; decode: string; display: SessionState['displaySpace'] } | null = null;
let neutralPickGeneration = 0;
let neutralPairSide: PairSide | null = null;
let neutralPreviousOriginal: boolean | null = null;
const FULL_DELAY_MS = 400;
interface OpenTrace {
  generation: number; path: string; origin: 'select' | 'develop'; started: number;
  developStarted?: number; openCallMs?: number; originalMs?: number;
  session?: string; committedAt?: number; drawn?: boolean;
  visibleAt?: number; visibleSource?: string; visibleDrawn?: boolean;
}
let openTrace: OpenTrace | null = null;
const elapsed = (start: number) => Math.round((performance.now() - start) * 10) / 10;

function noteVisible(source: string) {
  const trace = openTrace;
  if (!trace || trace.generation !== openGen || trace.visibleAt !== undefined) return;
  trace.visibleAt = performance.now(); trace.visibleSource = source;
  platform().log('info', `session: preview_visible ${JSON.stringify({ event: 'committed', source, total_ms: elapsed(trace.started) })}`);
}

function noteFirstViewCommitted(sid: string, width: number, height: number, renderMs: number, source: string) {
  noteVisible(source);
  const trace = openTrace;
  if (!trace || trace.generation !== openGen || trace.session !== sid || trace.committedAt !== undefined) return;
  trace.committedAt = performance.now();
  platform().log('info', `session: first_view ${JSON.stringify({ event: 'committed', origin: trace.origin,
    total_ms: elapsed(trace.started), develop_ms: trace.developStarted === undefined ? null : elapsed(trace.developStarted),
    open_call_ms: trace.openCallMs, render_call_ms: Math.round(renderMs * 10) / 10,
    original_thumbnail_ms: trace.originalMs ?? null, original_thumbnail_pending: trace.originalMs === undefined,
    width, height, display: get().displaySpace })}`);
}

/** Called after WebGL accepts the first draw. This is submission, not a
 * monitor presentation timestamp; it includes host/transport and UI delays.
 */
export function notePreviewDrawn() {
  const trace = openTrace;
  if (trace && trace.generation === openGen && trace.visibleAt !== undefined && !trace.visibleDrawn) {
    trace.visibleDrawn = true;
    platform().log('info', `session: preview_visible ${JSON.stringify({ event: 'draw_submitted', source: trace.visibleSource,
      total_ms: elapsed(trace.started), commit_to_draw_ms: elapsed(trace.visibleAt) })}`);
  }
  if (!frameImages.print || !trace || trace.generation !== openGen || trace.session !== get().engineSession
    || trace.committedAt === undefined || trace.drawn) return;
  trace.drawn = true;
  platform().log('info', `session: first_view ${JSON.stringify({ event: 'draw_submitted', origin: trace.origin,
    total_ms: elapsed(trace.started), commit_to_draw_ms: elapsed(trace.committedAt) })}`);
}

function noteError(op: string, e: unknown) {
  const msg = e instanceof HostCallError ? `${hostMessage(e.message)} (${e.code})` : e instanceof Error ? hostMessage(e.message) : String(e);
  platform().log('error', `${op}: ${msg}`);
  set({ lastError: `${op}: ${msg}`, status: tf("{{n0}} failed: {{n1}}", "{{n0}} 失败：{{n1}}", { n0: op, n1: msg }) });
}

function previewEdge() {
  return settingsStore.getState().previewLongEdge;
}

function wireParams(p: FilmParams) {
  return { ...fullDelta(p, get().gate, get().catalog), preview_long_edge: previewEdge() };
}

export function hostViews(): boolean { return !!get().hello?.methods?.includes('render_view'); }

/** Cropping draws the draft locally over the picture that enters that crop stage. */
function printViewGeometry(s: SessionState): Geometry {
  const { params, geometry, noFilm } = s.sidecar;
  if (s.tool !== 'crop') return canvasGeometryFor(params, geometry, s.gate, noFilm);
  if (settingsStore.getState().cropStage === 'negative') return GEOMETRY_DEFAULT;
  return canvasGeometryFor(params, { ...geometry, printCrop: undefined }, s.gate, noFilm);
}

/** Fit pictures and lazily requested native pictures go to disk. The exact snapshot is part
 * of the key. Hits can satisfy canvas requests; exports and samples still use the source. */
function cachedDisplayDescriptor(kind: 'print' | 'original', s: SessionState, tier: 'full' | 'live' = 'full', detail = false): DisplayCacheDescriptor | null {
  if (s.gamutCheck!=='none'||s.previewHold)return null;
  if (!s.selection || s.batchExporting || (!s.view.fit && !detail && !usesDetailGrid(s) && s.tool !== 'crop') || s.pairPlacing || s.sidecar.placementNeedsFit) return null;
  if (kind === 'print' && s.sidecar.noFilm && !s.gate.noFilm) return null;
  const canonicalDecode = (d: DecodeSettings) => modeOf(d) === 'As Shot' ? { ...d, temperature: 0, tint: 0 } : d;
  const pair = s.pair ? { ...pairSnapshotFor(s.pair, s.sidecar.params),
    left: s.pair.left ? { ...s.pair.left, decode: canonicalDecode(s.pair.left.decode) } : null,
    right: s.pair.right ? { ...s.pair.right, decode: canonicalDecode(s.pair.right.decode) } : null } : null;
  const longEdge = detail ? 0 : Math.min(Math.max(previewEdge(), s.canvasPx.width, s.canvasPx.height), s.maxTextureSize ?? 16384);
  return { kind, sources: [s.selection, ...(s.pair ? PAIR_SIDES.flatMap((side) => s.pair![side] ? [s.pair![side]!.path] : []) : [])],
    configuration: { version: 5, decode: canonicalDecode(s.sidecar.decode), pair, display: s.displaySpace,
      format: s.hello?.view_formats?.includes('rgba16') && kind === 'print' ? 'rgba16' : 'rgba8', longEdge,
      ...(kind === 'print' || pair ? { params: wireParams(s.sidecar.params) } : {}),
      ...(kind === 'print' ? { tier, noFilm: s.sidecar.noFilm, adjustments: s.sidecar.adjustments,
        geometry: printViewGeometry(s),
        sourceGeometry: sourceGeometryFor(s.sidecar.params, s.sidecar.geometry, s.gate, s.sidecar.noFilm) ?? GEOMETRY_DEFAULT } : {}),
    } };
}
/** The base print has one resolution for this canvas. Zoom selects visible native cells independently. */
export function usesDetailGrid(s: SessionState): boolean {
  return !!s.hello?.view_options?.includes('detail_grid')
    && !s.previewHold && s.gamutCheck==='none' && s.tool!=='crop' && s.tool!=='mask' && !s.pairPlacing;
}
function displayEdge(s: SessionState) {
  return viewLongEdge(usesDetailGrid(s) ? {...s, view:{...s.view,fit:true}} : s);
}
export async function readVisibleDetail(bounds:[number,number,number,number], size:{width:number;height:number}, signal:AbortSignal) {
  const s=get(), sid=s.engineSession;
  if(s.view.fit||s.tool==='crop'||s.tool==='mask'||!frameImages.print)return null;
  const descriptor=cachedDisplayDescriptor('print',s,'full',true);if(!descriptor)return null;
  const stamp=JSON.stringify(descriptor), gen=wantedGen, base=await displayCacheKey(descriptor);
  const current=()=>!signal.aborted && gen===wantedGen && get().engineSession===sid && JSON.stringify(cachedDisplayDescriptor('print',get(),'full',true))===stamp;
  if(!current())return null;
  if(!usesDetailGrid(s))return readDisplayDetail(base,bounds);
  if(!sid||s.developing||s.badge!=='full')return null;
  const detail=await nativeDetail(base,bounds,size,async grid=>{
    if(!current())throw new DOMException('Superseded detail','AbortError');
    set({detailStatus:'loading'});
    const id=crypto.randomUUID(), cancel=()=>{void host().cancel(sid,id).catch(()=>{});};
    signal.addEventListener('abort',cancel,{once:true});
    try {
      return await host().renderView(sid,'full',{progress_id:id,detail_grid:grid,long_edge:0,display:s.displaySpace,
        generation:gen,geometry:canvasGeometryFor(s.sidecar.params,s.sidecar.geometry,s.gate,s.sidecar.noFilm),
        source_geometry:sourceGeometryFor(s.sidecar.params,s.sidecar.geometry,s.gate,s.sidecar.noFilm)??GEOMETRY_DEFAULT,
        adjustments:effectiveAdjustments(s.sidecar.adjustments),...(s.sidecar.noFilm?{no_film:true}:{})});
    }finally{signal.removeEventListener('abort',cancel);}
  },signal);
  return current()?detail:null;
}
function cacheDisplay(key: string | null, image: Parameters<typeof writeDisplayCache>[1], sourceSize: SessionState['nativeSize'], options: DisplayCacheOptions = { retain: true }) {
  if (!key) return;
  // The film canvas may include an edge or an upstream source cut. Retain the
  // decoded source dimensions separately for editing before native open lands.
  const cachedImage = { ...image, cachedSourceSize: sourceSize };
  void writeDisplayCache(key, cachedImage, options).catch(() => {});
}
async function warmDisplayFromCache(path: string, generation: number) {
  const s = get();
  await Promise.all((['print', 'original'] as const).map(async (kind) => {
    const descriptor = cachedDisplayDescriptor(kind, s); if (!descriptor) return;
    const stamp = JSON.stringify(descriptor);
    let key = await displayCacheKey(descriptor);
    let image = await readDisplayCache(key, { retain: kind === 'print' });
    let tier: 'full' | 'live' = 'full';
    if (!image && kind === 'print') {
      const live = cachedDisplayDescriptor(kind, s, 'live');
      key = live ? await displayCacheKey(live) : null;
      image = await readDisplayCache(key);
      tier = 'live';
    }
    if (!image && kind === 'original' && !s.pair) {
      key = null; // An embedded JPEG cannot satisfy a decoded-source request.
      image = await readDisplayCache(await displayCacheKey(cameraDescriptor(path)), { retain: false });
    }
    if (!image || generation !== openGen || get().selection !== path || JSON.stringify(cachedDisplayDescriptor(kind, get())) !== stamp) return;
    if (kind === 'print') {
      if (!key || (frameImages.print && (tier === 'live' || get().badge === 'full'))) return;
      const source = (image as typeof image & { cachedSourceSize?: SessionState['nativeSize'] }).cachedSourceSize;
      const nativeSize = get().nativeSize ?? source ?? image.nativeSize ?? null;
      frameImages.print = { ...cachedPrint(image, tier, key), displayLongEdge: displayEdge({ ...s, nativeSize }) };
      noteVisible('film-cache');
      set({ imageVersion: get().imageVersion + 1, nativeSize,
        badge: tier === 'full' ? 'full' : 'preview', status: '' });
      if (tier === 'full') {
        cancelView(liveView);
        interruptFullView();
      }
    } else if (lastOriginal === null) {
      if (!frameImages.print) noteVisible('source-cache');
      frameImages.original = key ? { ...image, displayCacheKey: key } : image;
      warmOriginal = key && !s.pair ? { key, path, decode: JSON.stringify(s.sidecar.decode), display: s.displaySpace } : null;
      set({ imageVersion: get().imageVersion + 1 });
    }
  }));
}

/** Bound readback by the displayed detail, independently of the film tier.
 * Full-source film/grain still runs at native resolution after the idle delay.
 * 0 requests native output; nonzero is a GPU resize before CPU readback.
 */
export function viewLongEdge(s: Pick<SessionState, 'nativeSize' | 'sidecar' | 'tool' | 'view' | 'canvasPx' | 'maxTextureSize'>, preview = previewEdge()): number {
  const geometry = s.tool === 'crop' ? GEOMETRY_DEFAULT : s.sidecar.geometry;
  const out = s.nativeSize ? outputSize(geometry, s.nativeSize) : null;
  const nativeEdge = out ? Math.max(out.width, out.height) : Infinity;
  const limit = s.maxTextureSize ?? 16384;
  let edge = Math.max(1, Math.min(Math.ceil(Math.max(preview, s.canvasPx.width, s.canvasPx.height)), limit));
  if (!s.view.fit && s.tool !== 'crop') {
    // Originals and hosts without native cells need only a few readback sizes during a wheel gesture.
    const wanted = Math.min(nativeEdge * Math.min(s.view.zoom, 1), limit);
    while (edge < wanted) edge = Math.min(edge * 2, limit);
  }
  return nativeEdge <= edge ? 0 : edge;
}

/** A zero long edge means that all native pixels were requested. */
function coversEdge(available: number, wanted: number): boolean {
  return available === 0 || (wanted !== 0 && available >= wanted);
}

function displayedSizeFits(s: SessionState) {
  const print = frameImages.print;
  return !!print && print.displayLongEdge !== undefined && coversEdge(print.displayLongEdge, displayEdge(s))
    && Math.max(print.width, print.height) <= (s.maxTextureSize ?? 16384);
}

let viewportTimer: ReturnType<typeof setTimeout> | null = null;
function viewportSizeChanged(before: number) {
  const s = get();
  if (!s.engineSession || s.batchExporting) return;
  // An ordinary live render already schedules the full tier at the latest size.
  // Debounce the crop/source readbacks too when dragging a rail in Split or Original.
  const print = frameImages.print;
  const exceedsLimit = print && Math.max(print.width, print.height) > (s.maxTextureSize ?? 16384);
  if (hostViews() && s.tool !== 'crop' && (before !== displayEdge(s) || exceedsLimit) && !displayedSizeFits(s)) scheduleFull();
  if (viewportTimer) clearTimeout(viewportTimer);
  viewportTimer = setTimeout(() => {
    viewportTimer = null;
    const current = get();
    if (current.engineSession !== s.engineSession || current.batchExporting) return;
    if (current.tool === 'crop' && hostViews() && frameImages.print && !displayedSizeFits(current)) void requestPrint();
    refreshVisibleOriginal();
  }, FULL_DELAY_MS);
}

export function noteTextureLimit(maxTextureSize: number) {
  const before = displayEdge(get());
  if (get().maxTextureSize === maxTextureSize) return;
  set({ maxTextureSize });
  viewportSizeChanged(before);
}

export function setGamutCheck(gamutCheck:SessionState['gamutCheck']){if(get().gamutCheck===gamutCheck)return;set({gamutCheck});if(hostViews()&&!get().batchExporting)void requestPrint();}

export function noteDisplaySpace(displaySpace: 'srgb' | 'display-p3') {
  if (get().displaySpace === displaySpace) return;
  set({ displaySpace });
  if (hostViews() && !get().batchExporting) void requestPrint();
  refreshVisibleOriginal();
}

// Holding an eye changes only the renderer's input. History, exports and sidecars keep the real edits.
function previewState(s: SessionState): SessionState {
  const target=s.previewHold;
  if(!target)return s;
  if(target.stage==='scene'){
    const p=s.sidecar.params, masks=p.sceneMasks.map(m=>m.id===target.layer?(m.disabledGroups?.includes(target.group)?toggleGroup(m,target.group):resetMaskGroup(m,target.group)):m);
    return {...s,sidecar:{...s.sidecar,params:{...p,sceneMasks:masks}}};
  }
  const compare=(a:Adjustments)=>{
    const owner=target.layer?a.masks.find(m=>m.id===target.layer):a;
    if(!owner?.disabledGroups?.includes(target.group))return resetFinishedGroup(a,target);
    return target.layer?{...a,masks:a.masks.map(m=>m.id===target.layer?toggleGroup(m,target.group):m)}:toggleGroup(a,target.group);
  };
  if(s.pair && s.pair.kind!=='doubleExposure' && s.pairLayer!=='film' && s.pair[s.pairLayer]){
    const hole=s.pair[s.pairLayer]!;
    return {...s,pair:{...s.pair,[s.pairLayer]:{...hole,adjustments:compare(shownAdjustments(s))}}};
  }
  return {...s,sidecar:{...s.sidecar,adjustments:compare(s.sidecar.adjustments)}};
}
export function holdAdjustmentGroup(target?: AdjustmentTarget) {
  const s = get();
  if (jsonEqual(target, s.previewHold) || (target && (!s.selection || s.batchExporting))) return;
  const before = previewState(s), after = previewState({ ...s, previewHold: target });
  const groupInputs = (view: SessionState) => JSON.stringify([view.sidecar.params.sceneMasks, view.sidecar.adjustments, view.pair]);
  if (groupInputs(before) === groupInputs(after)) {
    if (s.previewHold) set({ previewHold: target });
    return;
  }
  set({ previewHold: target });
  void requestPrint(true);
}
export function toggleAdjustmentGroup(target:AdjustmentTarget) {
  if(!get().selection||get().batchExporting)return;
  lastUndoAt=-Infinity;
  if(target.stage==='scene')setParams(p=>({...p,sceneMasks:p.sceneMasks.map(m=>m.id===target.layer?toggleGroup(m,target.group):m)}));
  else setAdjustments(a=>target.layer?{...a,masks:a.masks.map(m=>m.id===target.layer?toggleGroup(m,target.group):m)}:toggleGroup(a,target.group));
}
export function clearAdjustmentGroup(target: AdjustmentTarget) {
  if(target.stage==='scene')setParams(p=>({...p,sceneMasks:p.sceneMasks.map(m=>m.id===target.layer?resetMaskGroup(m,target.group):m)}));
  else setAdjustments(a=>resetFinishedGroup(a,target));
}

function cachedPrint(image: RgbaImage, tier: 'live' | 'full', key: string): DisplayPrint {
  return { ...image, tier, snapshotKey: key, fromCache: true, reprinted: false, ms: 0 };
}

// A stalled cache drive must not keep the editor from producing fresh pixels.
// During an open readDisplayCache shares in-flight disk reads with the warmup.
async function waitForDisplayCache<T>(read: Promise<T | null>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1000); })]);
  } finally { clearTimeout(timer); }
}

// Keep only identifiers here. A previously finished edit can outlive its pixels in RAM.
const finishedKeys = new Set<string>();
let preferDiskGeneration = -1;
function rememberFinishedKey(key: string) {
  finishedKeys.delete(key);
  finishedKeys.add(key);
  if (finishedKeys.size > HISTORY_LIMIT) finishedKeys.delete(finishedKeys.values().next().value!);
}
async function findCachedPrint(fullKey: string | null, liveKey: string | null, disk: boolean) {
  for (const [key, tier] of [[fullKey, 'full'], [liveKey, 'live']] as const) {
    if (!key) continue;
    const visible = frameImages.print;
    if (visible?.snapshotKey === key) return cachedPrint(visible, tier, key);
    const image = peekDisplayCache(key) ?? (disk ? await readDisplayCache(key) : null);
    if (image) return cachedPrint(image, tier, key);
  }
  return null;
}

async function renderForView(sid: string, tier: 'live' | 'full', gen: number, reprint = false, job?:ViewJob): Promise<DisplayPrint> {
  const s = previewState(get());
  if (s.sidecar.noFilm && (s.pair || !s.gate.noFilm || !hostViews()))
    throw new Error(tz('This engine or half-frame pair cannot bypass film simulation.', '此引擎或半格拼接不支持不应用胶片模拟。'));
  if (!hostViews()) return host().render(sid, tier, { reprint });
  if (tier === 'full' && s.pair) await flushSave();
  // At Fit the temporary eye comparison is itself an exact recipe. The descriptor
  // must use the effective held values, while the editor keeps its saved values.
  const cacheState = s.previewHold && s.view.fit ? { ...s, previewHold: undefined } : s;
  const descriptor = cachedDisplayDescriptor('print', cacheState, tier);
  const longEdge = displayEdge(s);
  const keyTask = descriptor ? displayCacheKey(descriptor) : Promise.resolve(null);
  const fullDescriptor = tier === 'live' ? cachedDisplayDescriptor('print', cacheState) : null;
  const nativeDescriptor=tier==='full'&&longEdge===0 && !usesDetailGrid(s)?cachedDisplayDescriptor('print',s,'full',true):null;
  const [cacheKey, fullKey, cameraKey, nativeKey] = await Promise.all([keyTask,
    fullDescriptor ? displayCacheKey(fullDescriptor) : keyTask,
    tier === 'full' && !s.pair && s.selection ? displayCacheKey(cameraDescriptor(s.selection)) : null,
    nativeDescriptor?displayCacheKey(nativeDescriptor):null]);
  const current = () => gen === wantedGen && get().engineSession === sid;
  const finishedCache = () => current() && fullKey && frameImages.print?.fromCache && frameImages.print.tier==='full'
    && frameImages.print.snapshotKey === fullKey ? frameImages.print : null;
  if (!current()) throw new Error('Superseded display request');
  if (cacheKey) {
    const disk = s.developing || (tier === 'live' && gen === preferDiskGeneration) || (!!fullKey && finishedKeys.has(fullKey))
      || (tier === 'full' && !!frameImages.print?.fromCache);
    const lookup = findCachedPrint(fullKey, tier === 'live' ? cacheKey : null, disk);
    const hit = disk ? await waitForDisplayCache(lookup) : await lookup;
    if (!current()) throw new Error('Superseded display request');
    if (hit) {
      if (hit.tier === 'full' && fullKey) rememberFinishedKey(fullKey);
      return { ...hit, displayLongEdge: longEdge };
    }
    if (s.developing && frameImages.print?.fromCache) set({ badge: null });
  }
  const alreadyFinished=finishedCache();
  if(alreadyFinished)return alreadyFinished;
  if(job?.cancelled)throw new Error('Superseded display request');
  if(job)job.sent=true;
  const image = await host().renderView(sid, tier, { ...(job?{progress_id:job.id}:{}), gamut_check:s.gamutCheck, adjustments: s.sidecar.adjustments,
    ...(s.sidecar.noFilm ? { no_film: true } : {}),
    geometry: printViewGeometry(s),
    source_geometry: sourceGeometryFor(s.sidecar.params, s.sidecar.geometry, s.gate, s.sidecar.noFilm) ?? GEOMETRY_DEFAULT,
    display: s.displaySpace, generation: gen, long_edge: longEdge }).catch(error=>{
      const cached=finishedCache();
      if(cached)return cached;
      throw error;
    }).finally(()=>{if(job)job.sent=false;});
  const promoted=finishedCache();
  if(promoted)return promoted;
  if(job?.cancelled)throw new Error('Superseded display request');
  if (gen === wantedGen && get().engineSession === sid && image.pairInfo) set({ pairInfo: image.pairInfo });
  // Small originals already finish at the live tier (see renderFull).
  const nativeAtLive = tier === 'live' && s.nativeSize && Math.max(s.nativeSize.width, s.nativeSize.height) <= previewEdge();
  const snapshotKey = nativeAtLive ? fullKey : cacheKey;
  if (gen === wantedGen && get().engineSession === sid) {
    if (tier === 'full' && liveDisplayKey?.session === sid) { forgetDisplayMemoryCache(liveDisplayKey.key); liveDisplayKey = null; }
    if (tier === 'full') forgetDisplayMemoryCache(cameraKey);
    if (tier === 'live' && cacheKey && !nativeAtLive) liveDisplayKey = { session: sid, key: cacheKey };
    cacheDisplay(snapshotKey, image, s.nativeSize, { retain: true, finishedFit: tier === 'full' || !!nativeAtLive });
    if (snapshotKey && (tier === 'full' || nativeAtLive)) rememberFinishedKey(snapshotKey);
    if(nativeKey) cacheDisplay(nativeKey,image,s.nativeSize,{retain:false});
  }
  return { ...image, ...(snapshotKey ? { snapshotKey } : {}), displayLongEdge: longEdge };
}

/**
 * As Shot keeps the camera's pair in the sidecar too, once a decode reported
 * it (the Mac does the same when the decode lands). Derived: no undo step.
 */
function noteAsShot() {
  const s = get();
  const shot = s.metadata?.as_shot;
  const d = s.sidecar.decode;
  if (!shot || modeOf(d) !== 'As Shot') return;
  if (d.temperature === shot.temperature_k && d.tint === shot.tint) return;
  set({ sidecar: { ...s.sidecar, decode: { ...d, temperature: shot.temperature_k, tint: shot.tint } } });
  scheduleSave();
}

/** A file or full-tier error must never replace a good preview from the same photograph. */
async function recoverLiveView(sid:string, gen:number, error:unknown) {
  const s=get();
  if(gen!==wantedGen||sid!==s.engineSession)return;
  noteError(tz('Render','渲染'),error);
  if(frameImages.print){set({renderIssue:s.renderIssue==='uncropped'?'uncropped':'previous',badge:'preview'});return;}
  set({renderIssue:'unavailable'});
  const message=error instanceof Error?error.message:String(error);
  if(!hostViews()||s.sidecar.noFilm||!/(crop|geometry|view: invalid (?:x|y|width|height))/i.test(message))return;
  try{
    // A display-only recovery. Do not cache these pixels as the edited frame or change its saved crop.
    const image=await host().renderView(sid,'live',{adjustments:s.sidecar.adjustments,geometry:GEOMETRY_DEFAULT,
      source_geometry:GEOMETRY_DEFAULT,display:s.displaySpace,generation:gen,long_edge:Math.min(1280,previewEdge())});
    if(gen!==wantedGen||get().engineSession!==sid)return;
    frameImages.print=image;
    set({imageVersion:get().imageVersion+1,badge:'preview',renderIssue:'uncropped'});
  }catch{/* The original render error and retry action are still visible. */}
}

export async function requestPrint(preferDisk = false): Promise<void> {
  interruptFullView();
  wantedGen++;
  if (preferDisk) preferDiskGeneration = wantedGen;
  if (fullTimer) clearTimeout(fullTimer);
  if (get().tool === 'crop' && settingsStore.getState().cropStage==='negative' && geometryInNegative(get().sidecar.params, get().gate, get().sidecar.noFilm)) return;
  if (decodeTimer || get().redecoding || get().renderIssue==='decode') return;
  if (get().selection && !(get().developing && preferDisk && frameImages.print?.fromCache)) set({badge:null});
  if (inFlight) return;
  const sid = get().engineSession;
  if (!sid) return;
  foregroundWork();
  inFlight = true;
  let attemptedGen = wantedGen;
  try {
    for (;;) {
      const gen = wantedGen;
      attemptedGen = gen;
      resolveCurrentFilmEdge();
      const s = previewState(get());
      if (s.engineSession !== sid) return;
      if (s.tool === 'crop' && settingsStore.getState().cropStage==='negative' && geometryInNegative(s.sidecar.params, s.gate, s.sidecar.noFilm)) return;
      const want = s.sidecar.params;
      if (s.pair && JSON.stringify(pairSnapshotFor(s.pair, want)) !== sentPair) {
        const snapshot = pairSnapshotFor(s.pair, want);
        const result = await host().updatePair(sid, snapshot, wireParams(want));
        if (get().engineSession !== sid) return;
        sentPair = JSON.stringify(pairWithMeterReadings(snapshot, snapshot, result.pair_info, want.autoExposureMethod));
        adoptPairMeterReadings(snapshot, result.pair_info, want.autoExposureMethod);
        sentParams = want;
        if (gen !== wantedGen) continue;
        set({ nativeSize: { width: result.width, height: result.height }, pairInfo: result.pair_info ?? null, metadata: result.metadata });
        lastOriginal = null;
        refreshVisibleOriginal();
      }
      const d = sentParams ? paramsDelta(want, sentParams, s.gate, s.catalog) : { delta: wireParams(want), layers: new Set(['shoot']) };
      if (Object.keys(d.delta).length) {
        await host().setParams(sid, d.delta);
        sentParams = want;
      }
      const reprint = d.layers.size === 1 && d.layers.has('print');
      liveView={session:sid,id:crypto.randomUUID(),sent:false,cancelled:false};
      const r = await renderForView(sid, 'live', gen, reprint, liveView);
      if (get().engineSession !== sid) return;
      if (gen === wantedGen) {
        frameImages.print = r;
        const finished = r.fromCache && r.tier === 'full';
        set({ imageVersion: get().imageVersion + 1, badge: finished ? 'full' : 'preview', status: '', ...(get().renderIssue?{lastError:null,renderIssue:null}:{}) });
        noteFirstViewCommitted(sid, r.width, r.height, r.ms, r.fromCache ? 'film-cache' : 'engine');
        if (!s.previewHold) {
          if (s.pair) notePairExposure(get());
          else {
            const reading = finished && r.snapshotKey ? recentMeasurements.get(r.snapshotKey)?.exposure : null;
            if (reading != null && get().sidecar.params.autoExposure) rememberExposure(exposureKey(get()), reading);
            else await refreshExposureReading(gen);
          }
        }
      }
      if (gen === wantedGen) break;
    }
  } catch (e) {
    await recoverLiveView(sid,attemptedGen,e);
    return;
  } finally {
    liveView=undefined;
    inFlight = false;
    resumePreviewsWhenIdle();
    // An obsolete failure must neither overwrite the new frame's status nor
    // lose an edit which arrived while that failed request was in flight.
    if ((attemptedGen !== wantedGen || get().engineSession !== sid) && get().engineSession && !get().batchExporting)
      void requestPrint(preferDiskGeneration === wantedGen);
  }
  if (await resolvePendingPlacement() || attemptedGen !== wantedGen || get().engineSession !== sid) return;
  if (get().badge === 'full' && frameImages.print?.fromCache) {
    void refreshStripPreview();
    scheduleLatitudeRefresh();
  } else scheduleFull();
}

function scheduleFull() {
  if (fullTimer) clearTimeout(fullTimer);
  if(get().backgroundRefinementPaused||get().recognition||fullViewPauses||get().tool==='crop'||get().renderIssue)return;
  if (get().badge === 'full' && (!hostViews() || displayedSizeFits(get()))) return;
  // An export run renders the frame itself, at the file's own resolution.
  if (get().batchExporting) return;
  const gen = wantedGen;
  fullTimer = setTimeout(() => void renderFull(gen), FULL_DELAY_MS);
}

async function renderFull(gen: number) {
  const s = get();
  const sid = s.engineSession;
  if (!sid || s.backgroundRefinementPaused || fullViewPauses || s.recognition || inFlight || gen !== wantedGen || s.tool === 'crop' || decodeTimer || s.redecoding || s.renderIssue) return;
  if (s.badge === 'full' && (!hostViews() || displayedSizeFits(s))) return;
  const native = s.nativeSize;
  // A frame no larger than the preview edge is already at its own size.
  if (native && Math.max(native.width, native.height) <= previewEdge() && (!hostViews() || displayedSizeFits(s))) {
    set({ badge: 'full' });
    await refreshStripPreview();
    scheduleLatitudeRefresh();
    return;
  }
  inFlight = true;
  foregroundWork();
  const request={session:sid,id:crypto.randomUUID(),cancelled:false,sent:false};
  fullView=request;
  try {
    const t0 = performance.now();
    const r = await renderForView(sid, 'full', gen, false, request);
    // Dropped when the generation, selection or session moved (ARCHITECTURE §7.3).
    if (request.cancelled || gen !== wantedGen || get().engineSession !== sid) return;
    frameImages.print = r;
    platform().log('info', `session: full render ${r.width}x${r.height} landed in ${Math.round(performance.now() - t0)} ms`);
    set({ imageVersion: get().imageVersion + 1, badge: 'full' });
    // A chooser may pause the next full render while this thumbnail is finishing.
    fullView = undefined;
    if (s.badge !== 'full') {
      // A larger readback of the same finished picture keeps its filmstrip and meter.
      await refreshStripPreview(request);
      scheduleLatitudeRefresh();
    }
  } catch (e) {
    if (!request.cancelled && gen === wantedGen && get().engineSession === sid) {
      noteError(tz('Full render','全尺寸渲染'),e);
      set({renderIssue:frameImages.print?'full':'unavailable',badge:frameImages.print?'preview':null});
    }
  } finally {
    fullView=undefined;
    inFlight = false;
    resumePreviewsWhenIdle();
    if (gen !== wantedGen) void requestPrint(preferDiskGeneration === wantedGen);
    else if(request.cancelled&&!get().recognition)scheduleFull();
    else if (get().badge === 'full' && hostViews() && !displayedSizeFits(get())) scheduleFull();
  }
}

async function refreshStripPreview(request?:NonNullable<typeof fullView>){
  try{await refreshThumb(request);}
  catch(e){if(!request?.cancelled)platform().log('warn','Filmstrip thumbnail: '+String(e));}
}

async function refreshThumb(request?:NonNullable<typeof fullView>) {
  if(get().previewHold || get().backgroundRefinementPaused)return;
  const s = get();
  if (!s.selection || !frameImages.print) return;
  const gen = wantedGen;
  // The filmstrip expects the WHOLE photograph so it can apply orientation
  // and the crop mask once. A displayed render_view has already baked them.
  // Request a small uncropped view from the same GPU print cache instead of
  // copying/encoding a full-resolution image in the browser.
  const print = frameImages.print;
  // A managed, uncropped sRGB Fit already contains every pixel needed for the
  // strip. Starting another full-tier readback here can hold up the next photo.
  const whole = print.processedGeometry && isIdentity(print.processedGeometry);
  const reusable = whole && (print.fromCache || (s.displaySpace === 'srgb' && s.gamutCheck === 'none'
    && Math.max(print.width, print.height) <= 4096
    && Math.max(print.width, print.height) >= Math.min(THUMB_EDGE, Math.max(s.nativeSize?.width ?? 0, s.nativeSize?.height ?? 0))));
  const current = () => !request?.cancelled && gen === wantedGen && get().selection === s.selection;
  let img: RgbaImage = print;
  if (hostViews() && s.engineSession && !reusable) {
    // A cropped fit is missing the shaded margins the filmstrip needs. Cache
    // its small, uncropped sRGB view separately under the same source/recipe.
    const key = !whole && print.snapshotKey ? await displayCacheKey({ kind: 'print', sources: [s.selection],
      configuration: { surface: 'filmstrip', print: print.snapshotKey, longEdge: THUMB_EDGE } }) : null;
    const cached = key && print.fromCache ? await waitForDisplayCache(readDisplayCache(key)) : null;
    if (!current()) return;
    if (cached) img = cached;
    else {
      // A persisted fit can outlive its separately cached filmstrip image.
      // On reopen there is no native negative to reuse. Request the preview
      // tier for that small auxiliary surface instead of developing a full RAW.
      const tier = print.fromCache ? 'live' : print.tier;
      const job = request ?? {session:s.engineSession,id:'',sent:false,cancelled:false};
      job.id=crypto.randomUUID();job.sent=true;stripView=job;
      try { img = await host().renderView(s.engineSession, tier, {
        progress_id: job.id,
        ...(s.sidecar.noFilm ? { no_film: true } : {}),
        adjustments: s.sidecar.adjustments, geometry: GEOMETRY_DEFAULT,
        source_geometry: sourceGeometryFor(s.sidecar.params, s.sidecar.geometry, s.gate, s.sidecar.noFilm) ?? GEOMETRY_DEFAULT,
        display: 'srgb', generation: gen, long_edge: THUMB_EDGE,
      }); } finally { job.sent=false;if(stripView===job)stripView=undefined; }
      if (current() && tier === print.tier) cacheDisplay(key, img, s.nativeSize);
    }
  }
  if (!current()) return;
  const url = await makeThumbFromPrint(img);
  if (url && gen === wantedGen && get().selection === s.selection) {
    thumbs.setPrint(s.selection, url, !!sourceGeometryFor(s.sidecar.params, s.sidecar.geometry, s.gate, s.sidecar.noFilm));
    set({ thumbVersion: get().thumbVersion + 1 });
  } else if (url) URL.revokeObjectURL(url);
}

// -------------------------------------------------------------- persistence

function scheduleSave() {
  savePending = true;
  saveRevision++;
  if (saveTimer) clearTimeout(saveTimer);
  if (get().externalEditConflict) { saveTimer = null; return; }
  saveTimer = setTimeout(() => void flushSave(), 500);
}

export async function flushSave(): Promise<void> {
  await pairDecodeSave.catch(() => {});
  if (saveTask) await saveTask;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!savePending || get().externalEditConflict) return;
  const s = get();
  if (!s.selection) return;
  const path = s.selection;
  const revision = saveRevision;
  saveTask = (async () => { try {
    await platform().sidecarSave(path, encodeSidecar(s.sidecar));
    if (get().selection === path) savedDocument = { path, content: sidecarContent(encodeSidecar(s.sidecar)) };
    if (s.pair) {
      const pair = encodePair(s.pair), value = JSON.stringify(pair);
      if (savedPair?.path !== path || savedPair.value !== value) {
        await platform().pairSave(path, pair);
        savedPair = { path, value };
      }
    }
    set({ savedGeometry: { ...get().savedGeometry, [path]: s.sidecar.geometry } });
    await saveHistory(path, snapshot(s.sidecar, s.pair), s.undo, s.redo);
    if (revision === saveRevision) savePending = false;
  } catch (e) {
    if (get().selection === s.selection && String(e).includes('EXTERNAL_EDIT_CONFLICT')) markExternalConflict();
    else noteError(tz('Saving settings', '保存设置'), e);
  } })();
  try { await saveTask; } finally { saveTask = null; }
}

function markExternalConflict() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  const message = tz('This photo was edited externally. Your current edits are kept; automatic saving is paused. Reload to use the saved external edits.',
    '这张照片已被外部修改。当前编辑已保留，自动保存已暂停；重新加载可使用外部保存的设置。');
  set({ externalEditConflict: true, status: message, lastError: message });
}

const journalPath = (path: string) => /^[a-z]:[\\/]/i.test(path) ? path.replaceAll('\\', '/').toLowerCase() : path.replaceAll('\\', '/');
function sidecarContent(raw: unknown): string {
  const value = encodeSidecar(decodeSidecar(raw));
  delete value._spkRevision; delete value.source;
  const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, item]) => [k, sorted(item)])) : v;
  return JSON.stringify(sorted(value));
}
function currentHasExternalChange() {
  const s = get();
  return [s.selection, s.pair?.left?.path, s.pair?.right?.path].some((p) => p && pendingExternalPaths.has(journalPath(p)));
}

/** The journal is a notification only. Save safety comes from the revision
 * token carried by each Sidecar.raw snapshot, not from polling timing. */
export async function pollAgentChanges(): Promise<void> {
  if (agentPolling) return;
  agentPolling = true;
  try {
    const journal = await platform().agentChanges();
    if (agentRevision === undefined) { agentRevision = journal?.revision ?? ''; return; }
    if (journal && journal.revision !== agentRevision) {
      agentRevision = journal.revision;
      for (const path of journal.paths) pendingExternalPaths.add(journalPath(path));
      const s = get(), geometry = { ...s.savedGeometry };
      if (journal.all && s.selection) {
        // A burst can exceed the journal's bounded path list. Compare the
        // saved snapshots, including both pair sources, before reloading.
        const baseline = savedDocument?.path === s.selection ? savedDocument.content : sidecarContent(encodeSidecar(s.sidecar));
        const raw = await platform().sidecarLoad(s.selection);
        if (sidecarContent(raw) !== baseline) pendingExternalPaths.add(journalPath(s.selection));
        if (s.pair) {
          const diskPair = decodePair(await platform().pairLoad(s.selection));
          if (!diskPair || JSON.stringify(encodePair(diskPair)) !== savedPair?.value) pendingExternalPaths.add(journalPath(s.selection));
          for (const side of PAIR_SIDES) {
            const hole = s.pair[side]; if (!hole) continue;
            const source = pairSourceSidecars.get(hole.path);
            const disk = await platform().sidecarLoad(hole.path);
            if (!source || sidecarContent(disk) !== sidecarContent(encodeSidecar(source))) pendingExternalPaths.add(journalPath(hole.path));
          }
        }
      }
      if (get().selection !== s.selection || get().frames !== s.frames) return;
      for (const frame of s.frames) {
        // Any source change can affect an unopened pair's thumbnail.
        if (!journal.all && !pendingExternalPaths.has(journalPath(frame.path)) && !isPairPath(frame.path)) continue;
        thumbs.invalidate(frame.path); delete geometry[frame.path];
        if (frame.path !== s.selection) void platform().sidecarLoad(frame.path).then((raw) => {
          if (get().selection !== frame.path && get().frames.some((f) => f.path === frame.path) && raw)
            set({ savedGeometry: { ...get().savedGeometry, [frame.path]: decodeSidecar(raw).geometry } });
        }).catch(() => {});
      }
      set({ savedGeometry: geometry, thumbVersion: get().thumbVersion + 1 });
    }
    if (!currentHasExternalChange()) return;
    const s = get();
    if (s.externalEditConflict) return;
    if (savePending || saveTask) { markExternalConflict(); return; }
    if (!s.selection || s.batchExporting || s.developing || s.redecoding || s.exportOpen || s.tool !== 'select'
      || s.pairPlacing || inFlight || originalInFlight || decodeTimer || pairTimer || placementTask !== null) return;
    await select(s.selection, { externalReload: true });
  } catch (e) {
    platform().log('warn', `external edits: ${String(e)}`);
  } finally { agentPolling = false; }
}

export async function reloadExternalEdits(): Promise<void> {
  const s = get();
  if (!s.selection || s.batchExporting || s.developing || s.redecoding) return;
  if (s.externalEditConflict && !await platform().confirm(tz('Reload external edits', '重新加载外部编辑'),
    tz('Reload the saved version? This discards the unsaved edits currently shown for this photo.', '重新加载已保存的版本？这会丢弃这张照片当前未保存的编辑。'))) return;
  if (get().selection !== s.selection || get().sidecar !== s.sidecar || get().pair !== s.pair) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null; savePending = false;
  await select(s.selection, { externalReload: true });
}

function pushUndo() {
  const now = performance.now();
  if (now - lastUndoAt < 500) return;
  lastUndoAt = now;
  const sc = get().sidecar;
  const undo = [...get().undo, snapshot(sc, get().pair)].slice(-HISTORY_LIMIT);
  set({ undo, redo: [] });
}

/**
 * A positive has no paper stage (`Session.applyFilmStageRule` on the Mac).
 * Keep the paper choice, and leave negatives alone: scanning a negative
 * without paper is an explicit option too. This is session policy, not an
 * engine restriction on experiments with positive-to-paper rendering.
 */
function filmStageParams(p: FilmParams): FilmParams {
  return normalizeStockPair(p, get().catalog);
}

/** Resolve metadata only for the currently opened source, never while loading
 * a new sidecar with the previous photo's metadata still in the store. */
function resolveCurrentFilmEdge() {
  const s = get();
  if (!s.nativeSize) return;
  let sc = s.sidecar;
  if (!s.pair && edgeEffective(sc.params.filmEdge, s.gate)) {
    const geometry = gateFramed(sc.geometry, sc.params.filmEdge, s.nativeSize);
    if (!jsonEqual(geometry, sc.geometry)) sc = { ...sc, geometry, heldCrop: sc.heldCrop ?? sc.geometry };
  }
  const params = s.pair ? resolvePairParams(sc.params, s.pair, s.pairInfo?.left?.metadata ?? s.metadata, s.pairInfo?.right?.metadata ?? null, s.catalog)
    : resolveFilmEdgeParams(sc.params, sc.geometry, s.metadata, s.catalog, s.nativeSize);
  if (!jsonEqual(params, sc.params)) sc = { ...sc, params };
  if (sc !== s.sidecar) { set({ sidecar: sc }); scheduleSave(); }
}

function edgeTransition(sc: Sidecar, next: FilmParams): Sidecar {
  const s = get(), was = edgeEffective(sc.params.filmEdge, s.gate), now = edgeEffective(next.filmEdge, s.gate);
  let geometry = sc.geometry, heldCrop = sc.heldCrop;
  if (next.filmEdge.cameraSeed !== sc.params.filmEdge.cameraSeed) settingsStore.getState().set('filmEdgeBodySeed', next.filmEdge.cameraSeed);
  if (s.pair) {
    if (s.pair.onStrip !== now) set({ pair: { ...s.pair, onStrip: now } });
    return { ...sc, params: { ...next, filmEdge: { ...next.filmEdge, format: '135_half', pair: true } }, geometry: GEOMETRY_DEFAULT, heldCrop: null };
  }
  if (!was && now) heldCrop = geometry;
  if (was && !now) { geometry = heldCrop ?? { ...geometry, lockedRatio: null }; heldCrop = null; }
  if (now && s.nativeSize && (!was || next.filmEdge.format !== sc.params.filmEdge.format)) geometry = gateFramed(geometry, next.filmEdge, s.nativeSize);
  return { ...sc, params: next, geometry, heldCrop, state: sc.state === 'processed' ? 'stale' : sc.state };
}

function randomSeed(max = 2147483647) { return (crypto.getRandomValues(new Uint32Array(1))[0]! % max) + 1; }
export function changeFilmBody() { setParams((p) => ({ ...p, filmEdge: { ...p.filmEdge, cameraSeed: randomSeed(999) } })); }
export function advanceFilm() { setParams((p) => ({ ...p, filmEdge: { ...p.filmEdge, frameSeed: randomSeed() } })); }
export function flipFilmGate() {
  const s = get();
  if (s.nativeSize && edgeEffective(s.sidecar.params.filmEdge, s.gate))
    setGeometry((g) => gateFramed(g, s.sidecar.params.filmEdge, s.nativeSize!, (g.lockedRatio ?? 1) < 1));
}
async function seedFilmEdge(path: string, gen: number) {
  if (get().sidecar.params.filmEdge.seeded) return;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path.replaceAll('\\', '/'))));
  if (gen !== openGen || get().selection !== path) return;
  const s = get(), f = s.sidecar.params.filmEdge;
  if (f.seeded) return;
  let body = settingsStore.getState().filmEdgeBodySeed;
  if (!body) { body = randomSeed(999); settingsStore.getState().set('filmEdgeBodySeed', body); }
  const index = s.frames.findIndex((v) => v.path === path);
  const frameSeed = new DataView(digest.buffer).getUint32(0, false) & 0x7fffffff;
  set({ sidecar: { ...s.sidecar, params: { ...s.sidecar.params, filmEdge: { ...f, seeded: true, cameraSeed: body, frameSeed, frameNumber: index < 0 ? 0 : index % 99 + 1 } } } });
  scheduleSave();
}

function filmStageSidecar(sc: Sidecar): Sidecar {
  let params = filmStageParams(sc.params);
  if (sc.placementNeedsFit) {
    const intent = placementIntent(params.sceneLatitude);
    if (!jsonEqual(intent, params.sceneLatitude)) params = { ...params, sceneLatitude: intent };
  }
  return params === sc.params ? sc : { ...sc, params, state: sc.state === 'processed' ? 'stale' : sc.state };
}

function acceptsMaskEdit(before:LocalMask[],after:LocalMask[]):boolean{
  if(before===after||validateMaskDocument(after))return true;
  set({status:tz('Mask capacity reached. Use a smaller selection or remove a component.','选区已达到本阶段容量，请缩小选区或移除一个组件。')});
  return false;
}
/** The single door for a Layer 1 edit. */
export function setParams(fn: (p: FilmParams) => FilmParams, preset?: CameraExposurePreset) {
  const s = get();
  if (s.batchExporting) return;
  const next = filmStageParams(fn(s.sidecar.params));
  if(!acceptsMaskEdit(s.sidecar.params.sceneMasks,next.sceneMasks))return;
  if (jsonEqual(next, s.sidecar.params) && (preset === undefined || preset === s.sidecar.cameraExposurePreset)) return;
  pushUndo();
  set({ sidecar: { ...edgeTransition(get().sidecar, next), ...(preset === undefined ? {} : { cameraExposurePreset: preset }) } });
  resolveCurrentFilmEdge();
  if (sourceGeometryFor(get().sidecar.params, get().sidecar.geometry, s.gate, get().sidecar.noFilm)) set({ showingOriginal: false, comparing: false });
  scheduleSave();
  void requestPrint();
}

/** A stock pick starts its normal viewing stage: slides scan, negatives print.
 * Unlike restoring/pasting explicit settings, it must not inherit a slide's
 * scanFilm flag. Re-picking a negative also repairs an old saved direct scan.
 * Manual no-paper selection remains available until the next stock pick.
 */
export function selectFilmStock(filmStock: string) {
  const s = get();
  if (s.batchExporting) return;
  // Stock picks are discrete edits, not a slider gesture to coalesce.
  lastUndoAt = -Infinity;
  if (s.sidecar.noFilm) {
    pushUndo();
    set({ sidecar: { ...s.sidecar, noFilm: false } });
    discardModePreview();
  }
  setParams((p) => paramsForFilmStock(p, filmStock, s.catalog, settingsStore.getState().filmPaperRule));
  // Re-picking the same film still exits bypass, even if its params match.
  if (s.sidecar.noFilm) { scheduleSave(); void requestPrint(); }
}

/** The source choice is a frame edit, never a copied film parameter. */
export function toggleNoFilm() {
  const s = get();
  if (!s.selection || s.batchExporting || s.pair || (!s.sidecar.noFilm && !s.gate.noFilm)) return;
  lastUndoAt = -Infinity;
  pushUndo();
  set({ sidecar: { ...s.sidecar, noFilm: !s.sidecar.noFilm } });
  discardModePreview();
  scheduleSave();
  void requestPrint();
}

function discardModePreview() {
  // A film canvas may include a baked gate/crop. Never reinterpret those
  // pixels using the bypass geometry while its replacement is in flight.
  frameImages.print = null;
  const s = get();
  if (s.selection) thumbs.invalidate(s.selection);
  clearLatitude();
  set({ imageVersion: s.imageVersion + 1, thumbVersion: s.thumbVersion + 1, badge: null,
    showingOriginal: false, comparing: false, view: { ...s.view, fit: true, cx: .5, cy: .5 } });
}

/** Guard the action as well as the paper row: shortcuts and future callers
 * cannot send a silver/colour mismatch around the disabled picker. */
export function selectPrintStock(printStock: string) {
  setPrintStock(printStock, printStock);
}

export function useRecommendedPrintStock() {
  const { catalog, sidecar } = get();
  const paper = catalog.recommendedPaper(sidecar.params.filmStock);
  if (paper) setPrintStock(paper, null);
}

function setPrintStock(printStock: string, manualPrintStock: string | null) {
  const { catalog, sidecar } = get();
  if (catalog.isPositive(sidecar.params.filmStock) || !catalog.canPrint(sidecar.params.filmStock, printStock)) return;
  lastUndoAt = -Infinity;
  setParams((p) => ({ ...p, printStock, manualPrintStock, scanFilm: false, digitalIntermediate: false }));
}

/** A Layer 2 edit: reuse the GPU print cache and update the display output. */
export function setAdjustments(fn: (a: Adjustments) => Adjustments) {
  const s = get();
  if (s.batchExporting) return;
  if (s.pair && s.pair.kind!=='doubleExposure' && s.pairLayer !== 'film' && s.pair[s.pairLayer]) {
    const side = s.pairLayer,old=shownAdjustments(s),next=fn(old);
    if(!acceptsMaskEdit(old.masks,next.masks))return;
    updatePair((p) => ({ ...p, [side]: { ...p[side]!, adjustments: next } })); return;
  }
  const next = fn(s.sidecar.adjustments);
  if(!acceptsMaskEdit(s.sidecar.adjustments.masks,next.masks))return;
  if (jsonEqual(next, s.sidecar.adjustments)) return;
  pushUndo();
  set({ sidecar: { ...s.sidecar, adjustments: next } });
  scheduleSave();
  if (hostViews() && !s.batchExporting) void requestPrint();
}

/** Draft crop edits draw locally; committed geometry refreshes the GPU view. */
export function setGeometry(fn: (g: Geometry) => Geometry, opts: { coalesce?: boolean } = {}) {
  const s = get();
  if (s.pair) return; // a pair's holes are placed independently
  let next = fn(s.sidecar.geometry);
  if (s.nativeSize && edgeEffective(s.sidecar.params.filmEdge, s.gate)) next = gateFramed(next, s.sidecar.params.filmEdge, s.nativeSize, next.lockedRatio == null ? undefined : next.lockedRatio >= 1);
  if (jsonEqual(next, s.sidecar.geometry)) return;
  if (!opts.coalesce) { lastUndoAt=-Infinity; pushUndo(); }
  set({ sidecar: { ...s.sidecar, geometry: next }, savedGeometry: s.selection ? { ...s.savedGeometry, [s.selection]: next } : s.savedGeometry });
  scheduleSave();
  resolveCurrentFilmEdge();
  if (settingsStore.getState().recalculateEffectsAfterCrop) recomputeFilmFormat();
  if (hostViews() && get().tool !== 'crop' && !get().batchExporting) void requestPrint();
}

/**
 * A decode edit (camera white balance): the host decodes the file again
 * (`redecode`, R2) and the frame re-renders with the same params. Debounced:
 * a decode is the slow part of an open, so a drag decodes once it settles.
 */
export function setDecode(fn: (d: DecodeSettings) => DecodeSettings) {
  const s = get();
  if (s.batchExporting) return;
  if (s.pair) { void setPairDecode(fn); return; }
  const next = fn(s.sidecar.decode);
  if (jsonEqual(next, s.sidecar.decode)) return;
  pushUndo();
  set({ sidecar: { ...get().sidecar, decode: next, state: get().sidecar.state === 'processed' ? 'stale' : get().sidecar.state } });
  scheduleSave();
  if (jsonEqual(decodeWire(next, isRawFrame()), decodeWire(s.sidecar.decode, isRawFrame()))) void requestPrint();
  else scheduleRedecode();
}

/** Whether this host can re-decode (it lists `redecode` in `hello.methods`). */
export function hostRedecodes(methods: readonly string[] | undefined): boolean {
  return !!methods?.includes('redecode');
}

let decodeTimer: ReturnType<typeof setTimeout> | null = null;
/** The wire decode the engine session was last decoded with. */
let sentDecode: string | null = null;
const REDECODE_DELAY_MS = 350;

function scheduleRedecode() {
  foregroundWork();
  if (decodeTimer) clearTimeout(decodeTimer);
  set({badge:null});
  // Whatever full render was coming would show the old decode.
  if (fullTimer) clearTimeout(fullTimer);
  wantedGen++;
  originalGeneration++;
  neutralPickGeneration++;
  decodeTimer = setTimeout(() => void redecodeNow(), REDECODE_DELAY_MS);
}

async function redecodeNow() {
  decodeTimer = null;
  const s = get(), sid = s.engineSession;
  if (!s.selection || s.redecoding) return;
  if (!sid) {
    if (!s.developing && s.hostState.phase==='ready') await develop(s.selection,openGen);
    resumePreviewsWhenIdle();
    return;
  }
  const wire = decodeWire(s.sidecar.decode, isRawFrame()), key = JSON.stringify(wire);
  if (key === sentDecode || (!wire && (sentDecode === null || sentDecode === 'null')) || !hostRedecodes(s.hello?.methods)) {
    if (s.renderIssue==='decode') set({renderIssue:null,lastError:null,status:''});
    void requestPrint();
    return;
  }
  set({ redecoding:true, status:tz('Applying input settings…','正在应用输入设置…') });
  clearLatitude();
  const current = () => JSON.stringify(decodeWire(get().sidecar.decode,isRawFrame())) === key;
  let updated = false;
  try {
    const r = await host().redecode(sid, wire??{});
    if (get().engineSession !== sid) return;
    sentDecode=key;
    if (current()) {
      set({nativeSize:{width:r.width,height:r.height}, metadata:r.metadata??get().metadata, status:'', lastError:null, renderIssue:null});
      lastOriginal=null; updated=true;
    }
  } catch(e) {
    if (get().engineSession===sid && current()) {
      noteError(tz('Input settings','输入设置'),e);
      set({renderIssue:'decode',badge:null});
    }
  } finally {
    if (get().engineSession===sid) {
      set({redecoding:false});
      if (!decodeTimer && !current()) void redecodeNow();
      else if (updated && !decodeTimer) { void requestPrint(true); refreshVisibleOriginal(); }
      resumePreviewsWhenIdle();
    }
  }
}

export function retryCurrentRender() {
  const s=get();
  if (!s.selection || s.developing || s.batchExporting) return;
  if (s.renderIssue==='decode') scheduleRedecode();
  else if (!s.engineSession) void develop(s.selection, openGen);
  else void requestPrint();
}

function isRawFrame(): boolean {
  const s = get();
  if (s.frameKind) return s.frameKind === 'raw';
  return !!s.selection && isRawPath(s.selection);
}

export function beginGesture() {
  // A new drag/key action is an undo boundary even when it follows a prior
  // gesture quickly; updates within this gesture still coalesce normally.
  lastUndoAt = -Infinity;
  pushUndo();
  lastUndoAt = performance.now();
}

function restore(e: UndoEntry) {
  const s = get();
  const decodeMoved = !jsonEqual(e.decode, s.sidecar.decode);
  const noFilm = e.noFilm ?? false;
  set({ pair: e.pair ?? null, sidecar: filmStageSidecar({ ...s.sidecar, cameraExposurePreset: e.cameraExposurePreset, noFilm, params: e.params, adjustments: e.adjustments, geometry: e.geometry, heldCrop: e.heldCrop ?? null, decode: e.decode, placementNeedsFit: e.placementNeedsFit ?? false }) });
  if (noFilm !== s.sidecar.noFilm) discardModePreview();
  for (const side of PAIR_SIDES) {
    const hole = e.pair?.[side];
    if (hole && !jsonEqual(hole.decode, s.pair?.[side]?.decode))
      void savePairDecode(hole.path, hole.decode).catch((e) => noteError(tz('Pair white balance', '半格白平衡'), e));
  }
  scheduleSave();
  if (decodeMoved && !get().pair) scheduleRedecode();
  else void requestPrint(true);
}

export function undo() {
  cameraExposureRequest++;
  const s = get();
  if (s.batchExporting || !s.selection) return;
  const prev = s.undo[s.undo.length - 1];
  if (!prev) return;
  const cur = { cameraExposurePreset: s.sidecar.cameraExposurePreset, noFilm: s.sidecar.noFilm, params: s.sidecar.params, adjustments: s.sidecar.adjustments, geometry: s.sidecar.geometry, heldCrop: s.sidecar.heldCrop, pair: s.pair, decode: s.sidecar.decode, placementNeedsFit: s.sidecar.placementNeedsFit };
  set({ undo: s.undo.slice(0, -1), redo: [...s.redo, cur] });
  lastUndoAt = 0;
  restore(prev);
  set({ status: tf("Undo — {{n0}} steps left.", "撤销 — 还剩 {{n0}} 步。", { n0: get().undo.length }) });
}

export function redo() {
  cameraExposureRequest++;
  const s = get();
  if (s.batchExporting || !s.selection) return;
  const next = s.redo[s.redo.length - 1];
  if (!next) return;
  const cur = { cameraExposurePreset: s.sidecar.cameraExposurePreset, noFilm: s.sidecar.noFilm, params: s.sidecar.params, adjustments: s.sidecar.adjustments, geometry: s.sidecar.geometry, heldCrop: s.sidecar.heldCrop, pair: s.pair, decode: s.sidecar.decode, placementNeedsFit: s.sidecar.placementNeedsFit };
  set({ redo: s.redo.slice(0, -1), undo: [...s.undo, cur] });
  lastUndoAt = 0;
  restore(next);
}

export function jumpHistory(index: number) {
  const s = get();
  if (s.batchExporting || !s.selection || s.externalEditConflict) return;
  const steps = [...s.undo, snapshot(s.sidecar, s.pair), ...[...s.redo].reverse()];
  if (!Number.isInteger(index) || index < 0 || index >= steps.length || index === s.undo.length) return;
  cameraExposureRequest++;
  set({ undo: steps.slice(0, index), redo: steps.slice(index + 1).reverse() });
  lastUndoAt = -Infinity;
  restore(steps[index]!);
}

// -------------------------------------------------------- scene placement

/** The measured scene is independent of its applied placement. Keep it while
 * a knob moves, but never fit a new stock/exposure/decode against old data. */
function latitudeStamp(p: FilmParams): string {
  const { sceneLatitude, ...rest } = p;
  return JSON.stringify({ ...rest, norm: sceneLatitude.norm, shadowPercentile: sceneLatitude.shadowPercentile,
    highlightPercentile: sceneLatitude.highlightPercentile, decode: get().sidecar.decode,
    sourceGeometry: sourceGeometryFor(p, get().sidecar.geometry, get().gate), pair: get().pair });
}

let lastMeter: {session:string; inputs:string; reply:LatitudeReply}|undefined;
function meterInputs(s:SessionState) {
  return JSON.stringify([s.selection,s.sidecar.params,latitudeStamp(s.sidecar.params)]);
}
function clearLatitude() {
  lastMeter=undefined;
  if (latitudeTimer) clearTimeout(latitudeTimer);
  latitudeTimer = null;
  latitudeGeneration++;
  placementTaskGeneration++;
  placementTask = null;
  set({ latitude: EMPTY_LATITUDE });
}

function canMeasureLatitude(): boolean {
  const s = get();
  return !s.sidecar.noFilm && !!s.engineSession && !!s.selection && !s.batchExporting && !s.redecoding && !decodeTimer && !pairTimer && !inFlight
    && !(s.tool === 'crop' && settingsStore.getState().cropStage==='negative' && geometryInNegative(s.sidecar.params, s.gate))
    && !!s.hello?.methods?.includes('scene_latitude');
}

/** Exposed for diagnostics/tests too; refuses to let a stale RPC replace a
 * newer frame, decode or edit. A probe never commits a parameter. */
export async function refreshLatitude(): Promise<LatitudeReply | null> {
  if (!canMeasureLatitude()) return null;
  const s = get(), sid = s.engineSession!, frame = s.selection!;
  const params = JSON.stringify(s.sidecar.params), stamp = latitudeStamp(s.sidecar.params);
  const gen = ++latitudeGeneration;
  const current = () => gen === latitudeGeneration && get().engineSession === sid && get().selection === frame
    && JSON.stringify(get().sidecar.params) === params && latitudeStamp(get().sidecar.params) === stamp;
  try {
    const reply = await host().sceneLatitude(sid, { ...latitudeRequest(s.sidecar.params.sceneLatitude), include_curve_histogram: true,
      ...(s.pair && s.pair.kind !== 'doubleExposure' ? { region: pairFitRegion(s.pair, s.sidecar.params.placementIsRight) } : {}),
    }, {
      params: wireParams(s.sidecar.params),
      source_geometry: sourceGeometryFor(s.sidecar.params, s.sidecar.geometry, s.gate) ?? GEOMETRY_DEFAULT,
    }) as unknown as LatitudeReply;
    if (!current()) return null;
    if (!measuredFromReply(reply) || !reply.medium || !Array.isArray(reply.scene?.histogram?.fractions))
      throw new Error(tz('The engine returned an incomplete latitude measurement.', '引擎返回的宽容度测量不完整。'));
    lastMeter={session:sid,inputs:meterInputs(s),reply};
    set({ latitude: { ...get().latitude, reply, session: sid, frame, stamp, failure: null } });
    return reply;
  } catch (e) {
    if (!current()) return null;
    const text = e instanceof Error ? e.message : String(e);
    const failure = text.includes('boundaries do not lie inside')
      ? tz('This film/paper pair has no measurable latitude inside the probe range.', '此胶片与相纸组合的宽容度超出测量范围。')
      : text.includes('no positive pixels') ? tz('This frame contains no positive light to measure.', '此照片没有可测量的正光照像素。') : hostMessage(text);
    set({ latitude: { ...get().latitude, reply: null, session: sid, frame, stamp, failure } });
    return null;
  }
}

// Small inspector readings for recent finished fits, keyed by the same verified
// source/recipe as the pixels. Pairs measure the selected half independently.
const recentMeasurements = new Map<string, {
  exposure: number | null; latitude: LatitudeReply | null; probe: string;
}>();
async function updateDisplayMeasurements() {
  if (get().previewHold) return;
  if (await resolvePendingPlacement()) return;
  const s = get(), print = frameImages.print, gen = wantedGen;
  const key = s.badge === 'full' && !s.pair && !s.sidecar.noFilm ? print?.snapshotKey : undefined;
  const probe = JSON.stringify(latitudeRequest(s.sidecar.params.sceneLatitude));
  const previous = key && print?.fromCache ? recentMeasurements.get(key) : null;
  if (previous?.latitude && previous.probe === probe && canMeasureLatitude()) {
    if(s.engineSession)lastMeter={session:s.engineSession,inputs:meterInputs(s),reply:previous.latitude};
    set({ latitude: { ...s.latitude, reply: previous.latitude, session: s.engineSession,
      frame: s.selection, stamp: latitudeStamp(s.sidecar.params), failure: null } });
    return;
  }
  const exposure = s.sidecar.params.autoExposure ? cameraExposureBaseline(s) : null;
  const reusable=canMeasureLatitude() && lastMeter?.session===s.engineSession && lastMeter?.inputs===meterInputs(s);
  const latitude = reusable ? lastMeter!.reply : await refreshLatitude();
  if (!key || gen !== wantedGen || get().engineSession !== s.engineSession || frameImages.print !== print) return;
  if (exposure === null && !latitude) return;
  recentMeasurements.delete(key);
  recentMeasurements.set(key, { exposure, latitude, probe });
  if (recentMeasurements.size > 32) recentMeasurements.delete(recentMeasurements.keys().next().value!);
}

function scheduleLatitudeRefresh() {
  if (latitudeTimer) clearTimeout(latitudeTimer);
  if (get().backgroundRefinementPaused) return;
  latitudeTimer = setTimeout(() => {
    latitudeTimer = null;
    void updateDisplayMeasurements();
  }, 250);
}

export function setBackgroundRefinementPaused(paused: boolean) {
  if (get().backgroundRefinementPaused === paused) return;
  set({ backgroundRefinementPaused: paused });
  if (paused) {
    if (fullTimer) clearTimeout(fullTimer);
    if (latitudeTimer) clearTimeout(latitudeTimer);
    interruptFullView();
    cancelView(stripView);
  } else {
    void readFrameGeometry();
    if (get().engineSession && !get().developing) {
      if (get().badge === 'preview') scheduleFull();
      else if (get().badge === 'full') scheduleLatitudeRefresh();
    }
  }
}

export function placementReady(): boolean {
  const s = get(), l = s.latitude;
  return !s.sidecar.noFilm && !!s.gate.sceneLatitude && !s.batchExporting && !s.redecoding && !decodeTimer
    && !(s.sidecar.params.digitalIntermediate && !s.sidecar.params.scanFilm)
    && l.session === s.engineSession && l.frame === s.selection && l.stamp === latitudeStamp(s.sidecar.params)
    && measuredFromReply(l.reply) !== null;
}

export function currentPlacementWindow(side: PlacementSide): PlacementWindow | null {
  if (!placementReady()) return null;
  const s = get(), base = s.sidecar.params.sceneLatitude;
  return placementWindow(measuredFromReply(s.latitude.reply)!, side,
    side === 'highlight' ? base.shadowPullBack : base.highlightPullBack, base);
}

export function resetScenePlacement() {
  const s = get();
  if (s.batchExporting || !s.gate.sceneLatitude) return;
  if (s.sidecar.placementNeedsFit) pushUndo();
  set({ sidecar: { ...s.sidecar, placementNeedsFit: false }, latitude: { ...s.latitude, refusal: null } });
  setParams((p) => ({ ...p, sceneLatitude: { ...SCENE_LATITUDE_DEFAULT } }));
  scheduleSave();
}

export function placeScene(side: PlacementSide, value: number) {
  if (!Number.isFinite(value) || !placementReady()) return;
  const s = get(), base = s.sidecar.params.sceneLatitude;
  const landed = placementLanding(currentPlacementWindow(side)!, Math.max(0, value));
  const h = side === 'highlight' ? landed.value : base.highlightPullBack;
  const sh = side === 'shadow' ? landed.value : base.shadowPullBack;
  if (h === 0 && sh === 0) {
    resetScenePlacement();
    set({ latitude: { ...get().latitude, refusal: landed.issue } });
    return;
  }
  const result = fitPlacement(measuredFromReply(s.latitude.reply)!, h, sh, base);
  if (result.issue) { set({ latitude: { ...s.latitude, refusal: result.issue } }); return; }
  if (s.sidecar.placementNeedsFit) pushUndo();
  set({ sidecar: { ...s.sidecar, placementNeedsFit: false }, latitude: { ...s.latitude, refusal: landed.issue } });
  setParams((p) => ({ ...p, sceneLatitude: result.placed }));
}

async function resolvePendingPlacement(): Promise<boolean> {
  const s = get();
  if (!s.sidecar.placementNeedsFit || !s.gate.sceneLatitude || placementTask !== null || !canMeasureLatitude()
    || (s.sidecar.params.digitalIntermediate && !s.sidecar.params.scanFilm)) return false;
  const token = ++placementTaskGeneration;
  placementTask = token;
  const sid = s.engineSession, frame = s.selection, want = s.sidecar.params.sceneLatitude;
  const params = JSON.stringify(s.sidecar.params), stamp = latitudeStamp(s.sidecar.params);
  try {
    const reply = await refreshLatitude();
    const now = get();
    if (token !== placementTaskGeneration || now.engineSession !== sid || now.selection !== frame
      || !now.sidecar.placementNeedsFit || JSON.stringify(now.sidecar.params) !== params
      || latitudeStamp(now.sidecar.params) !== stamp) return false;
    // An obsolete probe is neither a refusal nor permission to discard intent.
    if (!reply && !now.latitude.failure) return false;
    const placed = reply ? applyLatitudeFit(want, reply.fit) : null;
    const resolved = placed ?? { ...placementIntent(want), highlightPullBack: 0, shadowPullBack: 0 };
    const refusal = placed ? null : reply?.fit.issues[0] ?? { code: 'measurement_failed', side: 'both',
      message: now.latitude.failure ?? tz('The placement could not be fitted.', '场景置位无法拟合。') };
    // This is the second half of Paste, not a new undo step. The existing undo
    // snapshot and the target's sidecar stay authoritative throughout the RPC.
    set({ sidecar: { ...now.sidecar, params: { ...now.sidecar.params, sceneLatitude: resolved }, placementNeedsFit: false },
      latitude: { ...now.latitude, refusal } });
    scheduleSave();
    void requestPrint();
    return true;
  } finally {
    if (placementTask === token) placementTask = null;
  }
}

// ------------------------------------------------------------ film format

function aspectOf(): number {
  const n = get().nativeSize;
  if (!n) return 1.5;
  const g = get().sidecar.geometry;
  if (settingsStore.getState().recalculateEffectsAfterCrop) {
    const o = outputSize(g, n);
    return Math.max(o.width, o.height) / Math.min(o.width, o.height);
  }
  return Math.max(n.width, n.height) / Math.max(1, Math.min(n.width, n.height));
}

function cropScale(): number {
  if (!settingsStore.getState().recalculateEffectsAfterCrop) return 1;
  const c = get().sidecar.geometry.crop;
  return 1 / Math.max(Math.max(c.width, c.height), 1e-3);
}

function derived(side: FilmSide, mm: number) {
  if (get().pair) return pairFilmFormat({ ...get().sidecar.params, filmSide: side, sideLengthMM: mm }, get().pair!);
  return filmFormatMM(side, mm, aspectOf(), cropScale());
}

// -------------------------------------------------------------- half frames

export function canMakePair(): boolean {
  const s = get();
  return !s.batchExporting && !!s.hello?.methods?.includes('open_pair') && !!s.hello?.methods?.includes('update_pair')
    && s.frames.some((f) => !isPairPath(f.path));
}
export async function makePair(enter = false, doubleExposure = false) {
  if (!canMakePair()) return;
  await flushSave();
  if (get().externalEditConflict) return;
  const s = get(), picked = enter && s.selection ? [s.selection] : s.frames.filter((f) => s.picked.includes(f.path) && !isPairPath(f.path)).slice(0, 2).map((f) => f.path);
  const anchor = picked[0] ?? s.frames.find((f) => !isPairPath(f.path))?.path;
  if (!anchor) return;
  try {
    const hole = async (path: string) => {
      const raw = path === s.selection ? encodeSidecar(s.sidecar) : await platform().sidecarLoad(path);
      const own = raw ? decodeSidecar(raw) : newEditorSidecar(path);
      return { ...newHole(path), decode: own.decode, geometry: own.geometry };
    };
    const ownRaw = anchor === s.selection ? encodeSidecar(s.sidecar) : await platform().sidecarLoad(anchor);
    const own = ownRaw ? decodeSidecar(ownRaw) : newEditorSidecar(anchor);
    const size = anchor === s.selection ? s.nativeSize : await host().probe(anchor).then((r) => ({ width: r.width, height: r.height })).catch(() => null);
    const pair:HalfFramePair = { ...newPair(dirName(anchor)), ...(doubleExposure?{schemaVersion:2,kind:'doubleExposure' as const,mix:.5,aspect:size?outputSize(own.geometry,size).width/outputSize(own.geometry,size).height:1.5}:{}), left: picked[0] ? await hole(picked[0]) : null, right: picked[1] ? await hole(picked[1]) : null,
      turned: size ? outputSize(own.geometry, size).width > outputSize(own.geometry, size).height : false,
      onStrip: enter && edgeEffective(own.params.filmEdge, s.gate) };
    const sidecar: Sidecar = { ...newSidecar(), state: 'stale', params: { ...own.params, autoExposure: false, exposureCompensationEV: 0,
      filmFrame: FILM_FRAME_CUSTOM.id, filmSide: 'long', sideLengthMM: 24,
      filmEdge: { ...(enter ? own.params.filmEdge : newSidecar().params.filmEdge), pair: true, format: '135_half', seeded: false },
      dateBack: { ...own.params.dateBack, textB: '' }, sceneLatitude: { ...SCENE_LATITUDE_DEFAULT }, sceneLatitudeOther: { ...SCENE_LATITUDE_DEFAULT }, placementIsRight: false,
    } };
    if(doubleExposure){pair.turned=false;pair.onStrip=false;sidecar.params={...own.params,autoExposure:false,exposureCompensationEV:0,exposureBaselineEV:0,sceneLatitude:{...SCENE_LATITUDE_DEFAULT},sceneLatitudeOther:{...SCENE_LATITUDE_DEFAULT},placementIsRight:false,filmEdge:{...own.params.filmEdge,pair:false}};}
    sidecar.params = resolvePairParams(sidecar.params, pair, null, null, s.catalog);
    const entry = await platform().pairCreate(pair.folder, encodePair(pair));
    await platform().sidecarSave(entry.path, encodeSidecar(sidecar));
    if (get().selection !== s.selection || get().folder !== s.folder) return;
    const frames = [...get().frames], at = frames.findIndex((f) => f.path === anchor);
    frames.splice(at < 0 ? frames.length : at + 1, 0, entry);
    set({ frames, picked: [entry.path] }); saveFrameOrder();
    await select(entry.path);
    if (get().selection === entry.path) {
      if (pair.left && !pair.right) setPairLayer('right');
      revealCropControls(false);
    }
  } catch (e) { noteError(tz('Creating half-frame pair', '创建半格拼接'), e); }
}

function adoptPairMeterReadings(requested: HalfFramePair, info: PairInfo | undefined, requestedMethod: FilmParams['autoExposureMethod']) {
  const s = get(); if (!s.pair) return;
  const pair = pairWithMeterReadings(s.pair, requested, info, s.sidecar.params.autoExposureMethod, requestedMethod);
  if (pair !== s.pair) { set({ pair }); scheduleSave(); }
}

export function updatePair(fn: (pair: HalfFramePair) => HalfFramePair, opts: { step?: boolean; defer?: boolean; params?: FilmParams; coalesce?: boolean } = {}) {
  const s = get(); if (!s.pair || s.batchExporting) return;
  const next = decodePair(encodePair(fn(s.pair)));
  if (!next || (jsonEqual(next, s.pair) && (!opts.params || jsonEqual(opts.params, s.sidecar.params)))) return;
  if (opts.step) lastUndoAt = 0;
  // Canvas pointer-down owns the undo boundary for the whole gesture, even
  // when its moves span more than the ordinary 500 ms edit debounce.
  if (!opts.coalesce) pushUndo();
  set({ pair: next, sidecar: { ...s.sidecar, params: opts.params ?? s.sidecar.params, state: 'stale' } });
  resolveCurrentFilmEdge(); scheduleSave();
  set({badge:null,renderIssue:null});
  wantedGen++; // any older render is obsolete, including during the debounce
  if (fullTimer) clearTimeout(fullTimer);
  if (pairTimer) clearTimeout(pairTimer);
  if (opts.defer) pairTimer = setTimeout(() => { pairTimer = null; void requestPrint(); }, 280);
  else void requestPrint();
}
export function setPairLayer(pairLayer: PairLayer) {
  const s = get(); if (!s.pair || s.pairLayer === pairLayer) return;
  if (s.tool === 'neutral') setTool('select');
  set({ pairLayer, pairPlacing: false });
  if (s.pair.kind!=='doubleExposure' && pairLayer !== 'film' && s.sidecar.params.placementIsRight !== (pairLayer === 'right')) {
    const p = s.sidecar.params;
    set({ sidecar: { ...s.sidecar, params: { ...p, sceneLatitude: p.sceneLatitudeOther, sceneLatitudeOther: p.sceneLatitude, placementIsRight: pairLayer === 'right' } } });
    scheduleSave(); scheduleLatitudeRefresh(); // only the selected UI curve changes; the wire stays identical
  }
}
export function pairFocus(s = get()): PairSide | null {
  if (!s.pair) return null;
  const preferred = s.pairLayer === 'film' ? s.sidecar.params.placementIsRight ? 'right' : 'left' : s.pairLayer;
  return s.pair[preferred] ? preferred : PAIR_SIDES.find((side) => s.pair![side]) ?? null;
}
export function shownAdjustments(s: SessionState): Adjustments {
  return s.pair && s.pair.kind!=='doubleExposure' && s.pairLayer !== 'film' ? s.pair[s.pairLayer]?.adjustments ?? s.sidecar.adjustments : s.sidecar.adjustments;
}
export function shownDecode(s: SessionState): DecodeSettings {
  const side = pairFocus(s); return side ? s.pair![side]!.decode : s.sidecar.decode;
}
export function cameraParams(s: SessionState): FilmParams {
  const side = pairFocus(s), hole = side ? s.pair![side] : null;
  return hole ? { ...s.sidecar.params, exposureCompensationEV: hole.exposureEV, exposureBaselineEV: hole.exposureBaselineEV ?? 0, autoExposure: hole.autoExposure,
    autoExposureMethod: hole.meterMethod ?? s.sidecar.params.autoExposureMethod } : s.sidecar.params;
}
export function setCamera(fn: (p: FilmParams) => FilmParams, exposureOnly = false, preset?: CameraExposurePreset) {
  const s = get(), side = pairFocus(s);
  if (!s.pair || !side) { setParams(fn, preset); return; }
  const before = cameraParams(s), next = fn(before), hole = s.pair[side]!;
  let params = s.sidecar.params; let pair = s.pair;
  if (pair.kind !== 'doubleExposure' && !exposureOnly && next.exposureCompensationEV !== hole.exposureEV && hole.exposureScope === 'film') {
    const print = printTrim(params);
    for (const other of PAIR_SIDES) if (pair[other] && !pair[other]!.print) pair = { ...pair, [other]: { ...pair[other]!, print } };
    params = { ...params, printBrightnessStops: clamp(params.printBrightnessStops + next.exposureCompensationEV - hole.exposureEV, -3, 3) };
  }
  pair = { ...pair, [side]: { ...pair[side]!, exposureEV: clamp(next.exposureCompensationEV, -5, 5), exposureBaselineEV: next.exposureBaselineEV, autoExposure: next.autoExposure, meterMethod: next.autoExposureMethod } };
  updatePair(() => pair, { params, defer: true });
}
// Meter readings are tied to source/decode/geometry/method snapshots. Read
// the native cached meter after the matching render, never after a newer edit.
function exposureKey(s: SessionState, side: PairSide | null = pairFocus(s)): string {
  const h = side ? s.pair?.[side] : null;
  return JSON.stringify([s.engineSession, s.selection, side, h?.path, h?.decode ?? s.sidecar.decode,
    h?.geometry ?? sourceGeometryFor(s.sidecar.params, s.sidecar.geometry, s.gate, s.sidecar.noFilm),
    h?.meterMethod ?? s.sidecar.params.autoExposureMethod]);
}
function rememberExposure(key: string, ev: unknown) {
  if (typeof ev !== 'number' || !Number.isFinite(ev) || Math.abs(ev) > 64) return;
  set({ exposureReadings: [...get().exposureReadings.filter((r) => r.key !== key).slice(-7), { key, ev }] });
}
function notePairExposure(s: SessionState) {
  for (const side of PAIR_SIDES) {
    if (s.pair?.[side]?.autoExposure && s.pairInfo?.[side]?.available)
      rememberExposure(exposureKey(s, side), s.pairInfo[side]!.metered_ev);
  }
}
async function refreshExposureReading(gen: number) {
  const s = get(), key = exposureKey(s);
  if (!s.engineSession || !s.sidecar.params.autoExposure || s.sidecar.noFilm || s.pair
    || !s.hello?.methods?.includes('solve') || s.exposureReadings.some((r) => r.key === key)) return;
  try {
    const result = await host().solve(s.engineSession, 'exposure');
    if (gen !== wantedGen || exposureKey(get()) !== key || get().redecoding) return;
    const solved = result.solved_params as Record<string, unknown> | undefined;
    rememberExposure(key, solved?.exposure_compensation_ev);
  } catch (e) {
    if (gen === wantedGen && exposureKey(get()) === key) noteError(tz('Exposure meter', '曝光测光'), e);
  }
}
export function cameraExposureBaseline(s = get()): number | null {
  const p = cameraParams(s);
  if (!p.autoExposure) return p.exposureBaselineEV;
  if (!s.engineSession || s.redecoding || decodeTimer) return null;
  return s.exposureReadings.find((r) => r.key === exposureKey(s))?.ev ?? null;
}
export function cameraExposureTotal(s = get()): number | null {
  const baseline = cameraExposureBaseline(s);
  return baseline === null ? null : baseline + cameraParams(s).exposureCompensationEV;
}
export type CameraMetering = AEMethod | 'as_shot' | 'linear';
export function setCameraMetering(method: CameraMetering) {
  cameraExposureRequest++;
  if (method === 'as_shot') return applyCameraExposureAsShot();
  if (method === 'linear') { resetCameraExposure(); return; }
  const p = cameraParams(get());
  if (method === 'custom') {
    const baseline = cameraExposureBaseline();
    if (baseline === null) return;
    setCamera((q) => ({ ...q, autoExposure: false, exposureBaselineEV: baseline }), true, 'custom');
  } else {
    if (p.autoExposure && (p.autoExposureMethod ?? 'legacy') === method
      && p.exposureBaselineEV === 0 && p.exposureCompensationEV === 0) return;
    setCamera((q) => ({ ...applyAEMethod(q, method), exposureBaselineEV: 0, exposureCompensationEV: 0 }), true, 'custom');
  }
}
export function setCameraExposureTotal(total: number) {
  cameraExposureRequest++;
  const baseline = cameraExposureBaseline();
  if (baseline === null || !Number.isFinite(total)) return;
  // The slider owns pre-scene exposure, just like the automatic meter.
  // Moving the legacy post-scene compensation instead would also change
  // print normalization. Preserve that legacy term when opening old recipes.
  setCamera((q) => ({ ...q, autoExposure: false,
    exposureBaselineEV: clamp(total - q.exposureCompensationEV, -64, 64) }), true, 'custom');
}
export function resetCameraExposure() {
  cameraExposureRequest++;
  setCamera((q) => ({ ...q, autoExposure: false, exposureBaselineEV: 0, exposureCompensationEV: 0 }), true, 'linear');
}

let cameraExposureRequest = 0;
const cameraDecodeKey = (s: SessionState) => JSON.stringify(['camera-preview-v1', decodeWire(s.sidecar.decode, true)]);
export function cameraExposureIsAsShot(s = get()): boolean {
  const p = cameraParams(s);
  if (p.autoExposure || p.exposureCompensationEV !== 0) return false;
  if (!s.pair && (s.sidecar.cameraExposurePreset === 'custom' || s.sidecar.cameraExposurePreset === 'linear')) return false;
  if (s.pair || !(s.frameKind ? s.frameKind === 'raw' : s.selection && isRawPath(s.selection))) return p.exposureBaselineEV === 0;
  const reference = s.sidecar.cameraExposureReference;
  return reference?.decodeKey === cameraDecodeKey(s) && p.exposureBaselineEV === reference.ev;
}

export function cameraMeteringPreset(s = get()): CameraMetering {
  const p = cameraParams(s);
  if (p.autoExposure) return aeMethodOf(p);
  if (cameraExposureIsAsShot(s)) return 'as_shot';
  if (!s.pair && s.sidecar.cameraExposurePreset === 'linear' && p.exposureBaselineEV === 0 && p.exposureCompensationEV === 0) return 'linear';
  return 'custom';
}

/** Match the camera preview's overall brightness, then expose the film.
 * The measured reference stays with this photo; only the existing pre-scene
 * EV goes to the engine, so previews, exports and old recipes share one path.
 * Pairs keep their existing per-hole baseline until a per-hole reference is available. */
export async function applyCameraExposureAsShot(): Promise<void> {
  const request = ++cameraExposureRequest;
  const s = get(), sid = s.engineSession, path = s.selection;
  if (!sid || !path || s.batchExporting || s.redecoding || decodeTimer) return;
  if (s.pair) { resetCameraExposure(); return; }
  if (!isRawFrame()) {
    setCamera((p) => ({ ...p, autoExposure: false, exposureBaselineEV: 0, exposureCompensationEV: 0 }), true, 'as_shot');
    return;
  }
  const stamp = (v: SessionState) => JSON.stringify([v.engineSession, v.selection, v.sidecar.decode,
    v.sidecar.params, v.sidecar.adjustments, v.sidecar.geometry, v.pair]);
  const requested = stamp(s);
  const current = () => request === cameraExposureRequest && !get().batchExporting && !get().redecoding && !decodeTimer && stamp(get()) === requested;
  try {
    if (!s.hello?.methods?.includes('render_source') || !s.hello.thumbnail_options?.includes('embedded-only'))
      throw new Error(tz('Camera brightness matching is unavailable with this engine.', '当前引擎无法匹配相机预览亮度。'));
    // No cached film picture, Layer 2 edit, or display-P3 image may enter this measurement.
    const camera = await host().thumbnail(path, 720, true);
    if (!current()) return;
    const source = await host().renderSource(sid, { long_edge: 720, display: 'srgb', generation: 0 });
    if (!current()) return;
    const ev = cameraExposureEV(source, camera);
    if (ev === null) throw new Error(tz('This camera preview does not provide a reliable brightness reference. The exposure was kept.', '无法从此相机预览可靠估计亮度，已保留原曝光。'));
    set({ sidecar: { ...get().sidecar, cameraExposureReference: { ev, decodeKey: cameraDecodeKey(s) } } });
    lastUndoAt = -Infinity;
    setCamera((p) => ({ ...p, autoExposure: false, exposureBaselineEV: ev, exposureCompensationEV: 0 }), true, 'as_shot');
    scheduleSave();
    set({ status: tz('Exposure matched to the camera preview. Film contrast may change the final brightness.', '已匹配相机预览亮度，胶片反差仍会影响最终明暗。') });
  } catch (error) {
    if (current()) noteError(tz('Camera exposure', '拍摄时曝光'), error);
  }
}
export function enlargerParams(s: SessionState): FilmParams {
  const own = s.pair && s.pairLayer !== 'film' ? s.pair[s.pairLayer]?.print : null;
  return own ? { ...s.sidecar.params, printBrightnessStops: own.brightnessStops, yFilterShift: own.yFilterShift,
    mFilterShift: own.mFilterShift, preflashExposure: own.preflashExposure } : s.sidecar.params;
}
export function setEnlarger(fn: (p: FilmParams) => FilmParams) {
  const s = get(); if (!s.pair) { setParams(fn); return; }
  const before = enlargerParams(s), next = fn(before), film = printTrim(s.sidecar.params);
  const changes = (['printBrightnessStops', 'yFilterShift', 'mFilterShift', 'preflashExposure'] as const).filter((k) => next[k] !== before[k]);
  if (!changes.length) return;
  const ownKey = { printBrightnessStops: 'brightnessStops', yFilterShift: 'yFilterShift', mFilterShift: 'mFilterShift', preflashExposure: 'preflashExposure' } as const;
  const bounded = (key: typeof changes[number], value: number) => key === 'printBrightnessStops' ? clamp(value, -3, 3) : key === 'preflashExposure' ? clamp(value, 0, .2) : clamp(value, -1, 1);
  let pair = s.pair, params = s.sidecar.params;
  const side = s.pairLayer !== 'film' && pair[s.pairLayer] ? s.pairLayer : null;
  if (side) {
    for (const other of PAIR_SIDES) if (pair[other] && !pair[other]!.print) pair = { ...pair, [other]: { ...pair[other]!, print: film } };
    let print = { ...pair[side]!.print! };
    for (const key of changes) {
      print = { ...print, [ownKey[key]]: bounded(key, next[key]) };
      if (pair[side]!.printScope === 'film') params = { ...params, [key]: bounded(key, params[key] + next[key] - before[key]) };
    }
    pair = { ...pair, [side]: { ...pair[side]!, print } };
  } else {
    for (const key of changes) {
      const moved = next[key] - before[key]; params = { ...params, [key]: bounded(key, next[key]) };
      for (const other of PAIR_SIDES) if (pair[other]?.print) pair = { ...pair, [other]: { ...pair[other]!, print: { ...pair[other]!.print!, [ownKey[key]]: bounded(key, pair[other]!.print![ownKey[key]] + moved) } } };
    }
  }
  updatePair(() => pair, { params });
}
export function resetEnlarger() {
  const s = get(), neutral = { brightnessStops: 0, yFilterShift: 0, mFilterShift: 0, preflashExposure: 0 };
  if (!s.pair) { setEnlarger((p) => ({ ...p, printBrightnessStops: 0, yFilterShift: 0, mFilterShift: 0, preflashExposure: 0 })); return; }
  let pair = s.pair;
  if (s.pairLayer !== 'film' && pair[s.pairLayer]) {
    for (const side of PAIR_SIDES) if (pair[side] && !pair[side]!.print) pair = { ...pair, [side]: { ...pair[side]!, print: printTrim(s.sidecar.params) } };
    pair = { ...pair, [s.pairLayer]: { ...pair[s.pairLayer]!, print: neutral } };
    updatePair(() => pair, { step: true });
  } else {
    for (const side of PAIR_SIDES) if (pair[side]) pair = { ...pair, [side]: { ...pair[side]!, print: null } };
    updatePair(() => pair, { step: true, params: { ...s.sidecar.params, printBrightnessStops: 0, yFilterShift: 0, mFilterShift: 0, preflashExposure: 0 } });
  }
}
function savePairDecode(path: string, decode: DecodeSettings): Promise<void> {
  // One queue preserves edit/undo order even if sidecar I/O resolves slowly.
  // Keep each hole's original revision token. A fresh background read must
  // not authorize this older editing snapshot to overwrite an external edit.
  pairDecodeSave = pairDecodeSave.catch(() => {}).then(async () => {
    if (get().externalEditConflict) throw new Error('EXTERNAL_EDIT_CONFLICT: Resolve the current conflict before saving.');
    let own = pairSourceSidecars.get(path);
    if (!own) { const raw = await platform().sidecarLoad(path); own = raw ? decodeSidecar(raw) : newEditorSidecar(path); }
    const next = { ...own, decode, state: own.state === 'processed' ? 'stale' as const : own.state };
    try {
      await platform().sidecarSave(path, encodeSidecar(next));
      pairSourceSidecars.set(path, next);
    } catch (e) {
      if (String(e).includes('EXTERNAL_EDIT_CONFLICT')) markExternalConflict();
      throw e;
    }
  });
  return pairDecodeSave;
}
async function setPairDecode(fn: (d: DecodeSettings) => DecodeSettings) {
  const s = get(), side = pairFocus(s), hole = side ? s.pair?.[side] : null;
  if (!hole || !side || s.batchExporting) return;
  const next = fn(hole.decode); if (jsonEqual(next, hole.decode)) return;
  updatePair((p) => ({ ...p, [side]: { ...p[side]!, decode: next } }), { defer: true });
  try { await savePairDecode(hole.path, next); }
  catch (e) { if (get().selection === s.selection) noteError(tz('Pair white balance', '半格白平衡'), e); }
}
export function setPairPlacement(side: PairSide, fn: (p: PairPlacement) => PairPlacement, defer = true, coalesce = false) {
  updatePair((p) => p[side] ? { ...p, [side]: { ...p[side], placement: fn(p[side]!.placement) } } : p, { defer, coalesce });
}
export function commitPairPlacement() {
  if (pairTimer) { clearTimeout(pairTimer); pairTimer = null; void requestPrint(); }
}
export async function choosePairHole(side: PairSide) {
  const path = (await platform().pickFiles(tz('Choose a half-frame photograph', '选择半格照片')))[0];
  if (path) await setPairHole(side, path);
}
export function togglePairPlacing() {
  const s = get(); if (!s.pair || s.batchExporting) return;
  if (s.pairPlacing) {
    set({ pairPlacing: false });
    if (pairTimer) { clearTimeout(pairTimer); pairTimer = null; void requestPrint(); }
    return;
  }
  const side = pairFocus(); if (!side || s.pairInfo?.[side]?.available === false) return;
  revealCropControls(false);
  setPairLayer(side); set({ pairPlacing: true, tool: 'select' });
}
export async function setPairHole(side: PairSide, path: string | null) {
  const s = get(); if (!s.pair || s.batchExporting || (path && isPairPath(path))) return;
  const generation = ++pairHoleGeneration[side];
  try {
    let hole = null;
    let sourceSidecar: Sidecar | null = null;
    if (path) {
      const raw = await platform().sidecarLoad(path); const own = raw ? decodeSidecar(raw) : newEditorSidecar(path);
      sourceSidecar = own;
      hole = { ...newHole(path), decode: own.decode, geometry: own.geometry };
    }
    if (get().selection !== s.selection || generation !== pairHoleGeneration[side]) return;
    if (path && sourceSidecar) pairSourceSidecars.set(path, sourceSidecar);
    updatePair((p) => ({ ...p, [side]: hole }), { step: true });
    const sc = get().sidecar, key = (side === 'right') === sc.params.placementIsRight ? 'sceneLatitude' : 'sceneLatitudeOther';
    set({ sidecar: { ...sc, params: { ...sc.params, [key]: { ...SCENE_LATITUDE_DEFAULT } } }, pairLayer: side, pairPlacing: false });
    scheduleSave(); void requestPrint();
  } catch (e) { noteError(tz('Replacing pair frame', '替换半格照片'), e); }
}
export function swapPairHoles() {
  updatePair((p) => ({ ...p, left: p.right, right: p.left }), { step: true });
  const s = get(), p = s.sidecar.params;
  if (s.pair && s.pair.kind !== 'doubleExposure') { set({ sidecar: { ...s.sidecar, params: { ...p, sceneLatitude: p.sceneLatitudeOther, sceneLatitudeOther: p.sceneLatitude } } }); scheduleSave(); void requestPrint(); }
}
export function pairCanvasRects() {
  const s = get(); if (!s.pair || s.pair.kind==='doubleExposure') return null;
  if (edgeEffective(s.sidecar.params.filmEdge, s.gate)) {
    const gates = s.pairInfo?.gates;
    if (gates?.length !== 2) return null;
    const [left, right] = [...gates].sort((a, b) => s.pair!.turned ? a.y - b.y : a.x - b.x);
    return { left: left!, right: right! };
  }
  return pairRects(s.pair);
}
export function pairComplete(s = get()) {
  return !s.pair || PAIR_SIDES.every((side) => !!s.pair![side] && s.pairInfo?.[side]?.available === true);
}
export async function removePair() {
  const s = get(); if (!s.pair || !s.selection || s.batchExporting) return;
  try {
    await flushSave();
    if (get().externalEditConflict) return;
    await platform().pairDelete(s.selection); await closeEngineSession();
    const frames = get().frames.filter((f) => f.path !== s.selection);
    set({ frames, selection: null, picked: [], pair: null, pairInfo: null, pairLayer: 'film', pairPlacing: false });
    if (frames[0]) await select(frames[0].path);
  } catch (e) { noteError(tz('Removing pair', '移除半格拼接'), e); }
}

/** Take frames off the roll for this session. The files and their settings
 * stay where they are, and the folder lists them again when it is opened
 * next; only the roll on the filmstrip forgets them. An open frame that goes
 * hands the canvas to its nearest remaining neighbour, the next one first. */
export async function removeFrames(paths: readonly string[]) {
  const s = get();
  const gone = new Set(paths);
  if (s.batchExporting || !gone.size) return;
  const frames = s.frames.filter((f) => !gone.has(f.path));
  if (frames.length === s.frames.length) return;
  const picked = s.picked.filter((p) => !gone.has(p));
  if (!s.selection || !gone.has(s.selection)) {
    for (const path of gone) thumbs.invalidate(path);
    set({ frames, picked, thumbVersion: s.thumbVersion + 1 });
    saveFrameOrder();
    return;
  }
  const at = s.frames.findIndex((f) => f.path === s.selection);
  const next = s.frames.slice(at + 1).find((f) => !gone.has(f.path))
    ?? s.frames.slice(0, Math.max(0, at)).reverse().find((f) => !gone.has(f.path)) ?? null;
  try {
    // The open frame's settings go to disk first. `flushSave` reports its
    // own failure and leaves the save pending; a frame whose settings are
    // not saved, or that sits on an external edit conflict, stays.
    await flushSave();
    if (savePending || get().externalEditConflict) {
      const why = get().lastError;
      set({ status: why ? tf("Not removed — {{n0}}", "未移除 — {{n0}}", { n0: why }) : tz('Not removed: the open photo has unsaved settings.', '未移除：当前照片的设置尚未保存。') });
      return;
    }
    // The canvas moved on while the save ran: this command is stale.
    if (get().selection !== s.selection || get().frames !== s.frames) return;
    await closeEngineSession();
    // Nothing of the frame outlives it: the uploaded pictures, its size and
    // metadata, the badge (the `openFolder` reset, minus the roll itself).
    frameImages.print = null;
    frameImages.original = null;
    for (const path of gone) thumbs.invalidate(path);
    set({
      frames, picked, selection: null, pair: null, pairInfo: null, pairLayer: 'film', pairPlacing: false,
      nativeSize: null, metadata: null, frameKind: null, badge: null, developing: false, redecoding: false,
      undo: [], redo: [], showingOriginal: false, tool: 'select',
      imageVersion: get().imageVersion + 1, thumbVersion: get().thumbVersion + 1,
      status: next ? get().status : tz('The roll is empty.', '工作台已清空。'),
    });
    saveFrameOrder();
    if (next) await select(next.path);
    else if (get().folder) void platform().setTitle(`SpektraLab — ${baseName(get().folder!)}`);
  } catch (e) { noteError(tz('Removing from the roll', '从工作台移除'), e); }
}

/** The frames a menu command removes: the picked set, else the open frame. */
export function removeSelectedFrames() {
  const s = get();
  return removeFrames(s.picked.length ? s.picked : s.selection ? [s.selection] : []);
}

export function recomputeFilmFormat() {
  const p = get().sidecar.params;
  const mm = derived(p.filmSide, p.sideLengthMM);
  // Derived, not an edit: no undo step (the Mac writes it before the open).
  if (Math.abs(mm - p.filmFormatMM) > 0.001) {
    set({ sidecar: { ...get().sidecar, params: { ...get().sidecar.params, filmFormatMM: mm } } });
    scheduleSave();
    void requestPrint();
  }
}

export function setFilmFrame(id: string) {
  if (edgeEffective(get().sidecar.params.filmEdge, get().gate)) return;
  setParams((p) => {
    const f = filmFrameNamed(id);
    const side = id === FILM_FRAME_CUSTOM.id ? p.sideLengthMM : p.filmSide === 'short' ? f.short : f.long;
    return { ...p, filmFrame: f.id, sideLengthMM: side, filmFormatMM: derived(p.filmSide, side) };
  });
}
export function setFilmSide(side: FilmSide) {
  if (edgeEffective(get().sidecar.params.filmEdge, get().gate)) return;
  setParams((p) => {
    const mm = p.filmFrame !== FILM_FRAME_CUSTOM.id ? (side === 'short' ? filmFrameNamed(p.filmFrame).short : filmFrameNamed(p.filmFrame).long) : p.sideLengthMM;
    return { ...p, filmSide: side, sideLengthMM: mm, filmFormatMM: derived(side, mm) };
  });
}
export function setSideLengthMM(mm: number) {
  const s = get();
  // The edge owns its physical gate. Keep the user's dormant format intact;
  // a late field blur must not change it or turn a preset into Custom.
  if (edgeEffective(s.sidecar.params.filmEdge, s.gate) || s.sidecar.params.filmFrame !== FILM_FRAME_CUSTOM.id) return;
  setParams((p) => {
    const v = clamp(mm, 1, 500);
    return { ...p, filmFrame: FILM_FRAME_CUSTOM.id, sideLengthMM: v, filmFormatMM: derived(p.filmSide, v) };
  });
}

// ------------------------------------------------------------------ library

export interface FolderImportOptions { prompt?: boolean; rawOnly?: boolean }
let libraryRequest = 0;
let openedGroup: string | null = null;
let libraryCommit: Promise<void> = Promise.resolve();

function importPathKey(path: string) {
  const key = path.replaceAll('\\', '/').replace(/^\/\/\?\/UNC\//i, '//').replace(/^\/\/\?\//, '');
  return /^(?:[a-z]:|\/\/)/i.test(key) ? key.toLowerCase() : key;
}

export async function openLibraryFrame(folder: string, frames: FileEntry[], path: string) {
  if (get().batchExporting) return;
  const request = ++libraryRequest;
  if (get().folder === folder && get().frames.map(f => f.path).join('\n') === frames.map(f => f.path).join('\n')) { await select(path); return; }
  if (await setLibrary(folder, frames, request) && request === libraryRequest) await select(path);
}

export async function openFolder(dir: string, options: FolderImportOptions = {}) {
  if (get().batchExporting) return;
  if (/\.(spkcatalog|spksession)[\\/]?$/i.test(dir)) { await openPaths([dir]); return; }
  const request = ++libraryRequest;
  finishFolderImport(null);
  try {
    let files = [...await platform().listImages(dir)];
    if (request !== libraryRequest) return;
    const rawOnly = options.prompt ? await chooseFolderImport(dir, files.length, files.filter((f) => isRawPath(f.path)).length)
      : options.rawOnly ?? settingsStore.getState().folderRawOnly;
    if (rawOnly === null || request !== libraryRequest) return;
    if (rawOnly) files = files.filter((f) => isRawPath(f.path));
    // An explicit folder open restores only that folder's pair recipes.
    // Single-file open below never scans the parent or revives an old roll.
    if (!rawOnly && platform().pairList) files.push(...await platform().pairList(dir));
    if (!await setLibrary(dir, files, request) || request !== libraryRequest) return;
    settingsStore.getState().set('lastFolder', dir);
    openedGroup = null;
    rememberFolder(dir, rawOnly);
    const {libraryView} = await import('./library');
    if(request !== libraryRequest)return;
    libraryView('develop');
    const first = get().frames[0];
    if (first) await select(first.path);
    else set({ status: rawOnly ? tz('No RAW files were found in this folder.', '此文件夹中没有 RAW 文件。') : tz('No photographs were found in this folder.', '此文件夹中没有照片。') });
  } catch (e) {
    if (request !== libraryRequest) return;
    noteError(tz('Opening the folder', '打开文件夹'), e);
    // A folder that is gone (moved, deleted, a drive unplugged) leaves the
    // recent list rather than failing again on every visit.
    const there = await Promise.resolve().then(() => platform().pathExists(dir)).catch(() => true);
    if (!there) {
      forgetRecentFolder(dir);
      set({ status: tf("{{n0}} is no longer there; it left Open Recent.", "{{n0}} 已不存在，已从最近打开中移除。", { n0: baseName(dir) }) });
    }
  }
}

/** One door for dropped, argv and dialog paths (`Session.dropped(files:)`). */
export async function openPaths(paths: string[], options: FolderImportOptions & { appendFiles?: boolean; keepSelection?: boolean; restore?: Extract<RecentItem, {kind:'photos'}> } = {}) {
  if (get().batchExporting || !paths.length) return;
  const request = ++libraryRequest;
  finishFolderImport(null);
  try {
    if (paths.length === 1 && /\.(spkcatalog|spksession)[\\/]?$/i.test(paths[0]!)) {
      const { libraryCall, libraryView } = await import('./library');
      await flushSave();
      if (savePending || get().externalEditConflict || request !== libraryRequest) return;
      await libraryCall('open', {path:paths[0]});
      if (request === libraryRequest) libraryView('library');
      return;
    }
    let entries = await platform().expandPaths(paths);
    if (request !== libraryRequest) return;
    if (!entries.length) {
      set(options.restore ? {missingRecent:options.restore.paths.map(baseName)} : {status:tz('Nothing there SpektraLab can open.', '没有 SpektraLab 能打开的文件。')});
      return;
    }
    // expandPaths expands only explicitly supplied directories. Opening a
    // file must not scan its parent (and recursively pull old rolls back in).
    const requested = new Set(paths.map(importPathKey));
    const explicitFiles = new Set(entries.map(f => importPathKey(f.path)).filter(key => requested.has(key)));
    const singleFile = paths.length === 1 && explicitFiles.size === 1;
    const folder = paths.length === 1 && !singleFile ? paths[0]! : dirName(entries[0]!.path);
    const hasFolders = entries.some(f => !explicitFiles.has(importPathKey(f.path)));
    const rawOnly = hasFolders && options.prompt
      ? await chooseFolderImport(paths.join('\n'), entries.length, entries.filter((f) => isRawPath(f.path)).length)
      : options.rawOnly ?? settingsStore.getState().folderRawOnly;
    if (rawOnly === null || request !== libraryRequest) return;
    if (rawOnly) entries = entries.filter((f) => explicitFiles.has(importPathKey(f.path)) || isRawPath(f.path));
    // Folder launch/drop follows the same deliberate pair discovery as the
    // folder picker. A single photo never scans its parent for old pairs.
    for (const explicit of paths) if (!options.restore && !rawOnly && !explicitFiles.has(importPathKey(explicit)) && typeof platform().pairList === 'function') {
      const listed = await platform().pairList(explicit);
      const known = new Set(entries.map((f) => f.path));
      entries.push(...listed.filter((f) => !known.has(f.path)));
    }
    let copiedPair = false;
    // External recipes are read-only. Import into the application's pair store
    // before editing; source files and the shared recipe remain untouched.
    entries = await Promise.all(entries.map(async (entry) => {
      if (!isPairPath(entry.path)) return entry;
      const pair = decodePair(await platform().pairLoad(entry.path));
      if (!pair) throw new Error(tz('The pair recipe is missing or invalid.', '半格拼接文件不存在或格式无效。'));
      const own = await platform().pairList(pair.folder);
      const samePath = (p: string) => p.replaceAll('\\', '/').toLocaleLowerCase();
      if (own.some((f) => samePath(f.path) === samePath(entry.path))) return entry;
      const saved = await platform().sidecarLoad(entry.path);
      const imported = await platform().pairCreate(pair.folder, encodePair(pair));
      if (saved) await platform().sidecarSave(imported.path, saved);
      copiedPair = true;
      return imported;
    }));
    if (request !== libraryRequest || get().batchExporting) return;
    if (!hasFolders) {
      const byKey = new Map(entries.map(f => [pathKey(f.path), f]));
      const ordered = paths.flatMap(path => byKey.get(pathKey(path)) ?? []);
      if (ordered.length === entries.length) entries = [...new Set(ordered)];
    }
    const groupPaths = options.restore?.paths ?? entries.map(f => f.path);
    const enterGroup = (target: string, paths = groupPaths) => {
      const active = paths.find(p=>pathKey(p)===pathKey(target)) ?? target;
      const entry: RecentItem = {kind:'photos', paths, active};
      openedGroup = recentKey(entry);
      rememberItem(entry);
    };
    if (options.appendFiles && !hasFolders && get().frames.length) {
      const byPath = new Map(get().frames.map(f => [importPathKey(f.path), f]));
      const added: FileEntry[] = [];
      for (const f of entries) {
        const key = importPathKey(f.path);
        if (!byPath.has(key)) { byPath.set(key, f); added.push(f); }
      }
      if (added.length) {
        set({ frames: [...get().frames, ...added] });
        queueImportPreviews();
        loadFrameGeometry(added);
      }
      const current = get().selection;
      if (options.keepSelection && current) {
        if (added.length) enterGroup(current, get().frames.map(frame => frame.path));
        return;
      }
      const target = added[0] ?? (entries[0] && byPath.get(importPathKey(entries[0].path)));
      if (target) { await select(target.path); if (request === libraryRequest && get().selection === target.path) enterGroup(target.path); }
    } else {
      if (options.appendFiles && !hasFolders) {
        entries = [...new Map(entries.map(f => [importPathKey(f.path), f])).values()];
      }
      if (!await setLibrary(folder, entries, request, !hasFolders) || request !== libraryRequest) return;
      if (hasFolders && paths.length === 1) rememberFolder(folder, rawOnly);
      const first = get().frames.find(f => options.restore && pathKey(f.path) === pathKey(options.restore.active)) ?? get().frames[0];
      if (first && (!hasFolders || paths.length > 1)) enterGroup(first.path);
      if (first) await select(first.path);
      else set({ status: tz('No RAW files were found in this folder.', '此文件夹中没有 RAW 文件。') });
    }
    if (options.restore && request === libraryRequest) {
      const present = new Set(entries.map(f => pathKey(f.path)));
      const missing = options.restore.paths.filter(p => !present.has(pathKey(p)));
      set({missingRecent:missing.map(baseName)});
    }
    const {libraryView} = await import('./library');
    if(request !== libraryRequest)return;
    libraryView('develop');
    if (copiedPair) set({ status: tz('Imported an editable copy of the pair; the shared recipe was kept.', '已导入可编辑的半格副本，原拼接文件已保留。') });
  } catch (e) {
    if (request !== libraryRequest) return;
    noteError(tz('Opening', '打开'), e);
  }
}

async function setLibrary(folder: string, files: FileEntry[], request: number, preserveOrder = false): Promise<boolean> {
  const previous = libraryCommit;
  let release!: () => void;
  libraryCommit = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    if (request !== libraryRequest) return false;
    foregroundWork();
    importPreviews.cancel();
    if (!preserveOrder) files = frameOrder.apply(folder, files);
    await flushSave();
    if (request !== libraryRequest) return false;
    if (get().externalEditConflict) throw new Error(tz('Resolve the external edit conflict before opening another folder.', '请先处理外部编辑冲突，再打开其他文件夹。'));
    if (savePending) return false;
    openedGroup = null;
    const closing = closeEngineSession();
    thumbs.reset();
    geometryLoads.clear();
    frameImages.print = null;
    frameImages.original = null;
    set({ missingRecent:undefined, folder, frames: files, selection: null, picked: [], pickAnchor: null, savedGeometry: {}, thumbVersion: get().thumbVersion + 1, imageVersion: get().imageVersion + 1, badge: null });
    await closing;
    if (request !== libraryRequest) return false;
    queueImportPreviews();
    void platform().setTitle(`SpektraLab — ${baseName(folder)}`);
    loadFrameGeometry(files);
    return true;
  } finally { release(); }
}

const geometryLoads = new Map<string, FileEntry>();
let readingGeometry = false;
function loadFrameGeometry(files: FileEntry[]) {
  for (const frame of files) geometryLoads.set(frame.path, frame);
  void readFrameGeometry();
}

// Sidecar lookups share the desktop IPC channel with the current photo.
// A large roll must not enqueue thousands before the first RAW can open.
async function readFrameGeometry() {
  if (readingGeometry) return;
  readingGeometry = true;
  try {
    while (geometryLoads.size && !get().backgroundRefinementPaused) {
      const frames = get().frames, mode = settingsStore.getState().batchLoading;
      const limit = mode === 'low' ? 2 : mode === 'balanced' ? 4 : 8;
      const batch: FileEntry[] = [];
      for (const frame of geometryLoads.values()) {
        batch.push(frame); geometryLoads.delete(frame.path);
        if (batch.length === limit) break;
      }
      const rows = await Promise.all(batch.map(async frame => {
        const raw = await platform().sidecarLoad(frame.path).catch(() => null);
        return raw ? { frame, geometry: decodeSidecar(raw).geometry } : null;
      }));
      const s = get(), geometry: Record<string, Geometry> = {};
      for (const row of rows) {
        if (row && !s.savedGeometry[row.frame.path] && (s.frames === frames || s.frames.includes(row.frame)))
          geometry[row.frame.path] = row.geometry;
      }
      if (Object.keys(geometry).length) set({ savedGeometry: { ...s.savedGeometry, ...geometry } });
      if (geometryLoads.size) await new Promise(resolve => setTimeout(resolve, mode === 'low' ? 35 : mode === 'balanced' ? 12 : 0));
    }
  } finally { readingGeometry = false; }
}

/** Move one thumbnail into the hovered slot without touching selection,
 * editor session, parameters or the selected export set. */
export function moveFrame(path: string, target: string) {
  const s = get();
  if (s.batchExporting || path === target) return;
  const from = s.frames.findIndex((f) => f.path === path), to = s.frames.findIndex((f) => f.path === target);
  if (from < 0 || to < 0) return;
  const frames = [...s.frames], [frame] = frames.splice(from, 1);
  frames.splice(to, 0, frame!);
  set({ frames });
}

export function saveFrameOrder() {
  const s = get();
  if (!s.batchExporting && s.folder) frameOrder.save(s.folder, s.frames);
}

async function closeEngineSession(keepSource = false) {
  const sid = get().engineSession;
  cancelView(liveView);
  cancelView(stripView);
  interruptFullView();
  set({ engineSession: null });
  sentParams = null;
  sentPair = null;
  savedPair = null;
  pairHoleGeneration.left++; pairHoleGeneration.right++;
  if (pairTimer) clearTimeout(pairTimer);
  pairTimer = null;
  clearLatitude();
  originalGeneration++;
  lastOriginal = null;
  warmOriginal = null;
  neutralPickGeneration++;
  neutralPreviousOriginal = null;
  sentDecode = null;
  wantedGen++;
  if (fullTimer) clearTimeout(fullTimer);
  if (decodeTimer) clearTimeout(decodeTimer);
  decodeTimer = null;
  if (sid) {
    const closing = keepSource ? host().close(sid, true) : host().close(sid);
    await closing.catch(() => {});
  }
}

/** A plain click: picks exactly this frame and opens it (`Session.click`). */
export function click(path: string, additive = false, extend = false) {
  const s = get();
  if (s.batchExporting) return;
  const next = pickRange(s.frames.map(f => f.path), s.picked, s.pickAnchor ?? s.selection, path, additive, extend);
  // Keep the currently displayed frame selected on Ctrl-toggle, as before.
  if (additive && !extend && path === s.selection && !next.picked.includes(path)) next.picked.push(path);
  set({ picked: next.picked, pickAnchor: next.anchor });
  if (!additive || extend) void select(path, { deferDecode: true }).finally(() => {
    // Restore a rejected click without undoing a newer Ctrl/Shift selection.
    if (get().selection === s.selection && path !== s.selection && get().picked === next.picked)
      set({ picked: s.picked, pickAnchor: s.pickAnchor });
  });
}

export function togglePick(path: string) {
  const s = get();
  if (s.batchExporting) return;
  if (!s.picked.includes(path)) set({ picked: [...s.picked, path] });
  else if (path !== s.selection) set({ picked: s.picked.filter((p) => p !== path) });
}

export function selectAllFrames() {
  const s = get();
  if (s.batchExporting || !s.frames.length) return;
  set({ picked: s.frames.map((f) => f.path) });
  if (!s.selection) void select(s.frames[0]!.path);
}

export function selectRelative(delta: number) {
  const s = get();
  if (s.batchExporting || !s.selection) return;
  const i = s.frames.findIndex((f) => f.path === s.selection);
  const j = clamp(i + delta, 0, s.frames.length - 1);
  if (i >= 0 && j !== i) click(s.frames[j]!.path);
}

let lastViewedStocks: NewPhotoDefaults | undefined;
sessionStore.subscribe(s => {
  if (!s.selection || !s.engineSession || s.batchExporting || s.sidecar.noFilm || isPairPath(s.selection)) return;
  const p = s.sidecar.params;
  const manualPrintStock = manualPrintStockFor(p, s.catalog);
  if (lastViewedStocks?.newPhotoFilmStock === p.filmStock && lastViewedStocks.newPhotoPrintStock === p.printStock
    && lastViewedStocks.directScan === p.scanFilm && lastViewedStocks.manualPrintStock === manualPrintStock) return;
  lastViewedStocks = { newPhotoFilmStock: p.filmStock, newPhotoPrintStock: p.printStock, manualPrintStock, directScan: p.scanFilm };
});

export function nextPhotoStocks(): NewPhotoDefaults {
  const prefs = settingsStore.getState();
  return prefs.followPreviousStock && lastViewedStocks ? lastViewedStocks : {
    newPhotoFilmStock: prefs.newPhotoFilmStock, newPhotoPrintStock: prefs.newPhotoPrintStock,
  };
}

function newEditorSidecar(path: string): Sidecar {
  // A pair recipe owns its shared look. Only an ordinary photograph without
  // a saved sidecar inherits application preferences; decoding and reset stay neutral.
  return isPairPath(path) ? newSidecar() : newPhotoSidecar(get().catalog, nextPhotoStocks());
}

/**
 * Put a frame on the canvas. **Not guarded by `batchExporting`**: it is the
 * export run's own door (AGENTS.md trap 34). Everything a person does goes
 * through `click`/`openPaths`, which are.
 */
let pendingSelection: { path: string; generation: number; task: Promise<void> } | undefined;
export function select(path: string, options: { externalReload?: boolean; deferDecode?: boolean } = {}): Promise<void> {
  if (!options.externalReload && pendingSelection?.path === path && pendingSelection.generation === openGen)
    return pendingSelection.task;
  const task = selectPhoto(path, options);
  const pending = { path, generation: openGen, task };
  pendingSelection = pending;
  const done = () => { if (pendingSelection === pending) pendingSelection = undefined; };
  void task.then(done, done);
  return task;
}
async function selectPhoto(path: string, options: { externalReload?: boolean; deferDecode?: boolean }): Promise<void> {
  const prior = get();
  if (!options.externalReload && path === prior.selection && prior.engineSession) {
    // The other click may still be reading its sidecar while this frame is on screen.
    if (pendingSelection && pendingSelection.path !== path && pendingSelection.generation === openGen) {
      ++openGen;
      openTrace = null;
      importPreviews.setCurrent(path);
      thumbs.setPaused?.(false);
      set({ developing: false });
      resumePreviewsWhenIdle();
      if (prior.badge !== 'full') scheduleFull();
    }
    return;
  }
  stopRecognition();
  interruptFullView();
  const gen = ++openGen;
  setOriginalPeek(false);
  foregroundWork();
  importPreviews.setCurrent(path);
  thumbs.setPaused?.(true);
  openTrace = { generation: gen, path, origin: 'select', started: performance.now() };
  let closing: Promise<void> | null = null;
  try {
  if (!options.externalReload) {
    await flushSave();
    if (gen !== openGen) return;
    if (savePending || get().externalEditConflict) return;
  }
  let raw: unknown;
  try { raw = await platform().sidecarLoad(path); }
  catch (e) { if (gen === openGen) noteError(tz('Reading photo edits','读取照片编辑'),e); return; }
  if (gen !== openGen) return;
  const loaded = raw ? decodeSidecar(raw) : newEditorSidecar(path);
  let sidecar = filmStageSidecar(loaded);
  let pair: HalfFramePair | null = null;
  const sources = new Map<string, Sidecar>();
  let pairDocument: string | null = null;
  if (isPairPath(path)) {
    pair = decodePair(await platform().pairLoad(path));
    if (!pair) { noteError(tz('Opening pair', '打开半格拼接'), new Error(tz('The pair recipe is missing or invalid.', '半格拼接文件不存在或格式无效。'))); return; }
    pairDocument = JSON.stringify(encodePair(pair));
    for (const side of PAIR_SIDES) {
      const hole: PairHole | null = pair[side]; if (!hole) continue;
      let ownRaw: unknown;
      try { ownRaw = await platform().sidecarLoad(hole.path); }
      catch (e) { if (gen === openGen) noteError(tz('Reading photo edits','读取照片编辑'),e); return; }
      const own: Sidecar = ownRaw ? decodeSidecar(ownRaw) : newEditorSidecar(hole.path);
      sources.set(hole.path, own);
      pair = { ...pair, [side]: { ...hole, decode: own.decode, geometry: own.geometry } };
    }
    if (gen !== openGen) return;
    pair = { ...pair, onStrip: edgeEffective(sidecar.params.filmEdge, get().gate) };
    const defaults = newSidecar().params;
    if (sidecar.params.filmFrame === defaults.filmFrame && sidecar.params.filmSide === defaults.filmSide && sidecar.params.sideLengthMM === defaults.sideLengthMM)
      sidecar = { ...sidecar, params: { ...sidecar.params, filmFrame: FILM_FRAME_CUSTOM.id, filmSide: 'long', sideLengthMM: 24 } };
    sidecar = { ...sidecar, geometry: GEOMETRY_DEFAULT, heldCrop: null,
      params: { ...sidecar.params, autoExposure: false, filmEdge: { ...sidecar.params.filmEdge, pair: true, format: '135_half' } } };
  } else if (sidecar.params.filmEdge.pair) {
    sidecar = { ...sidecar, params: { ...sidecar.params, pairSplit: 0, filmEdge: { ...sidecar.params.filmEdge, pair: false } } };
  }
  let historyError: unknown = null;
  const history = await loadHistory(path, snapshot(sidecar, pair)).catch((e: unknown) => {
    historyError=e;
    noteError(tz('Loading history', '读取历史'), e); return { undo: [], redo: [] };
  });
  if (gen !== openGen) return;
  // Read first while the old editor stays usable. An edit made during that
  // I/O wins; never close its engine or replace its snapshot with disk data.
  if (options.externalReload && (get().selection !== prior.selection || get().sidecar !== prior.sidecar || get().pair !== prior.pair || savePending)) {
    if (get().selection === prior.selection) markExternalConflict();
    return;
  }
  if (!options.externalReload && savePending) {
    await flushSave();
    if (gen !== openGen || savePending || get().externalEditConflict) return;
  }
  closing = closeEngineSession(!options.externalReload && prior.selection !== path && prior.frameKind === 'raw');
  frameImages.print = null;
  frameImages.original = null;
  savedPair = pairDocument ? { path, value: pairDocument } : null;
  savedDocument = { path, content: sidecarContent(raw) };
  pairSourceSidecars.clear(); for (const [source, own] of sources) pairSourceSidecars.set(source, own);
  savePending = false;
  pendingExternalPaths.clear();
  rememberActive(openedGroup, path);
  set({
    selection: path, redecoding:false, previewHold: undefined, limitedNeutral: undefined,
    picked: get().picked.includes(path) ? get().picked : [path],
    sidecar,
    externalEditConflict: false, lastError: null, renderIssue:null,
    pair, pairInfo: null, pairLayer: 'film', pairPlacing: false,
    nativeSize: null,
    metadata: null,
    frameKind: null,
    badge: null,
    developing: true,
    undo: history.undo,
    redo: history.redo,
    imageVersion: get().imageVersion + 1,
    view: { fit: true, zoom: 1, cx: 0.5, cy: 0.5 },
    showingOriginal: false, comparing: false, peekingOriginal: false,
    tool: 'select',
    status: tf("Opening {{n0}}…", "正在打开 {{n0}}…", { n0: baseName(path) }),
  });
  if (sidecar !== loaded) scheduleSave();
  await seedFilmEdge(path, gen);
  if (gen !== openGen) return;
  const warming = warmDisplayFromCache(path, gen).catch(() => {});
  // Display cache I/O is independent of the old host job. Engine opens remain
  // serialized so a stale decode is closed before another RAW allocates.
  const dwell = options.deferDecode && !get().batchExporting
    ? new Promise<void>((r) => setTimeout(r, 120)) : Promise.resolve();
  const task = openingTask.catch(() => {}).then(async () => {
    await closing; await dwell;
    if (gen !== openGen) return;
    // Do not hold engine work hostage to a slow disk cache. Cache warmup may
    // finish later; its generation/descriptor guards still protect the view.
    void warming;
    if (!frameImages.original && !frameImages.print) void loadOriginal(path, gen);
    if (gen !== openGen) return;
    await develop(path, gen);
  });
  openingTask = task;
  await task;
  if(historyError)noteError(tl("读取历史"),historyError);
  } finally {
    if (gen === openGen) { thumbs.setPaused?.(false); set({ developing: false }); resumePreviewsWhenIdle(); }
  }
}

async function loadOriginal(path: string, gen: number) {
  const started = performance.now();
  const publish = (img: Parameters<typeof writeDisplayCache>[1]) => {
    if (gen !== openGen || lastOriginal !== null || frameImages.original) return;
    if (openTrace?.generation === gen) openTrace.originalMs = elapsed(started);
    frameImages.original = img;
    if (!frameImages.print) noteVisible('camera-preview');
    set({ imageVersion: get().imageVersion + 1 });
  };
  try {
    const key = await displayCacheKey(cameraDescriptor(path));
    const img = await readDisplayCache(key, { retain: false });
    if (gen !== openGen || lastOriginal !== null || frameImages.original || frameImages.print) return;
    if (img) publish(img);
    else void host().thumbnail(path, 2048, isRawPath(path) && !!get().hello?.thumbnail_options?.includes('embedded-only'))
      .then((image) => { if (gen === openGen) { void writeDisplayCache(key, image, { retain: false }); publish(image); } }).catch(() => {});
  } catch {
    if (openTrace?.generation === gen) openTrace.originalMs = elapsed(started);
    /* no original to compare against; the print still shows */
  }
}

/** Current decode before film/post/crop. One bounded readback at a time; old
 * photo, decode, zoom and display requests never replace the latest result. */
function originalEdge(s: SessionState) {
  const detailed = s.peekingOriginal || s.showingOriginal || s.comparing || ['crop','guide','neutral'].includes(s.tool);
  return viewLongEdge({...s,view:detailed?s.view:{...s.view,fit:true},sidecar:{...s.sidecar,geometry:GEOMETRY_DEFAULT}});
}
function originalCovers(key: string, edge: number, limit: number) {
  const image = frameImages.original;
  return lastOriginal?.key === key && coversEdge(lastOriginal.edge, edge) && !!image && Math.max(image.width, image.height) <= limit;
}
function refreshVisibleOriginal() {
  const s = get();
  const framingNegative = s.tool === 'crop' && settingsStore.getState().cropStage === 'negative'
    && geometryInNegative(s.sidecar.params, s.gate, s.sidecar.noFilm);
  if (s.showingOriginal || s.peekingOriginal || s.comparing || framingNegative) void refreshOriginal();
}
export function peekIsReady(s: SessionState): boolean {
  const image = frameImages.original;
  if (!s.peekingOriginal || !image || s.redecoding || decodeTimer) return false;
  const decode = JSON.stringify(s.sidecar.decode), edge = originalEdge(s);
  if (s.engineSession && originalCovers(JSON.stringify([s.engineSession, decode, s.displaySpace]), edge, s.maxTextureSize ?? 16384)) return true;
  return !!warmOriginal && warmOriginal.key === image.displayCacheKey && s.view.fit &&
    warmOriginal.path === s.selection && warmOriginal.decode === decode && warmOriginal.display === s.displaySpace;
}
export function setOriginalPeek(held: boolean) {
  const s = get();
  if (s.peekingOriginal === held) return;
  if (held && (!frameImages.print || s.showingOriginal || s.comparing ||
    s.tool === 'crop' || s.pairPlacing || !s.hello?.methods?.includes('render_source') ||
    sourceGeometryFor(s.sidecar.params, s.sidecar.geometry, s.gate, s.sidecar.noFilm))) return;
  set({ peekingOriginal: held });
  if (held && s.engineSession && !peekIsReady(get())) void refreshOriginal();
}
export async function refreshOriginal(): Promise<void> {
  originalGeneration++;
  if (originalInFlight) return;
  foregroundWork();
  originalInFlight = true;
  try {
    for (;;) {
      const s = get(), sid = s.engineSession, frame = s.selection;
      if (!sid || !frame || s.batchExporting || s.redecoding || decodeTimer || !s.hello?.methods?.includes('render_source')) return;
      const gen = originalGeneration, decode = JSON.stringify(s.sidecar.decode);
      const edge = originalEdge(s);
      const key = JSON.stringify([sid, decode, s.displaySpace]);
      if (originalCovers(key, edge, s.maxTextureSize ?? 16384)) return;
      const current = () => get().engineSession === sid && get().selection === frame
        && JSON.stringify(get().sidecar.decode) === decode && get().displaySpace === s.displaySpace
        && !get().redecoding && !decodeTimer;
      try {
        const fitEdge = originalEdge({ ...s, view: { ...s.view, fit: true } });
        const descriptor = edge === fitEdge ? cachedDisplayDescriptor('original', s) : null;
        const cacheKey = descriptor ? await displayCacheKey(descriptor) : null;
        if (gen !== originalGeneration || !current()) continue;
        const visible = frameImages.original;
        const cached = cacheKey && visible?.displayCacheKey === cacheKey ? visible : peekDisplayCache(cacheKey)
          ?? (cacheKey ? await waitForDisplayCache(readDisplayCache(cacheKey, { retain: false })) : null);
        if (gen !== originalGeneration || !current()) continue;
        const image = cached ?? await host().renderSource(sid, { long_edge: edge, display: s.displaySpace, generation: gen });
        if (current() && Math.max(image.width, image.height) <= (get().maxTextureSize ?? 16384) && coversEdge(edge, originalEdge(get()))) {
          frameImages.original = cached && cacheKey ? { ...image, displayCacheKey: cacheKey } : image;
          lastOriginal = { key, edge };
          set({ imageVersion: get().imageVersion + 1 });
          if (!cached) cacheDisplay(cacheKey, image, s.nativeSize, { retain: false });
        }
      } catch (e) {
        if (gen === originalGeneration && current())
          platform().log('warn', `session: decoded source preview unavailable: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (gen === originalGeneration) return;
    }
  } finally { originalInFlight = false; resumePreviewsWhenIdle(); }
}

let maskPreviousOriginal = false;
export function startGeometryGuides() {
  if(get().batchExporting||!get().selection)return;
  maskPreviousOriginal=get().showingOriginal;setTool('guide');set({showingOriginal:true,comparing:false});void refreshOriginal();
}
export function startMaskDrawing() {
  if(get().batchExporting||!get().selection)return;
  if(get().tool==='mask')return;
  maskPreviousOriginal=get().showingOriginal;setTool('mask');
  set({showingOriginal:false,comparing:false});
}

export function canPickPrintNeutral(): boolean {
  const s=get();return !!s.engineSession && (!s.pair || (!pairTimer && JSON.stringify(pairSnapshotFor(s.pair,s.sidecar.params))===sentPair)) && !s.batchExporting && !s.developing && !s.redecoding && !inFlight && sentParams!==null && jsonEqual(sentParams,s.sidecar.params) && !!s.hello?.methods?.includes('pick_print_neutral');
}
export function startPrintNeutralPick() {
  if(!canPickPrintNeutral())return;
  setTool(get().tool==='printNeutral'?'select':'printNeutral');set({showingOriginal:false});
}
export async function pickPrintNeutralAt(x:number,y:number):Promise<void> {
  if(get().tool!=='printNeutral'||!canPickPrintNeutral())return;
  const s=get(), sid=s.engineSession!, snapshot=JSON.stringify([s.sidecar,s.pair,s.pairLayer]), gen=++neutralPickGeneration;
  const current=()=>gen===neutralPickGeneration&&get().tool==='printNeutral'&&get().engineSession===sid&&JSON.stringify([get().sidecar,get().pair,get().pairLayer])===snapshot&&!get().batchExporting;
  try {
    const answer=await host().pickPrintNeutral(sid,x,y,s.sidecar.noFilm);
    if(!current())return;
    if(![answer.temperature,answer.tint].every(v=>Number.isFinite(v)&&Math.abs(v)<=100))throw new Error('Invalid print neutral sample');
    setTool('select');lastUndoAt=0;setAdjustments(a=>({...a,...answer}));
  } catch(e){if(current())noteError(tz('Print neutral white balance','成片中性白平衡'),e);}
}

export function canPickNeutral(): boolean {
  const s = get();
  const side = pairFocus(s), raw = s.pair ? !!side && s.pairInfo?.[side]?.kind === 'raw' && s.pairInfo[side]?.available === true : isRawFrame();
  const sourceReady = s.pair ? !pairTimer && JSON.stringify(pairSnapshotFor(s.pair, s.sidecar.params)) === sentPair
    : true;
  return sourceReady && !!s.engineSession && !!s.selection && raw && !s.batchExporting && !s.developing
    && !s.redecoding && !decodeTimer && s.renderIssue !== 'decode' && !!s.hello?.methods?.includes('pick_neutral') && hostRedecodes(s.hello.methods);
}

export function startNeutralPick() {
  if (!canPickNeutral()) return;
  if (get().tool === 'neutral') { setTool('select'); return; }
  neutralPreviousOriginal = get().showingOriginal;
  neutralPairSide = pairFocus();
  set({ pairPlacing: false });
  setTool('neutral');
  set({ status: tz('Click a neutral grey or unclipped white patch in the photo.', '请点击照片中的中性灰或未过曝的白色区域。') });
}

export async function pickNeutralAt(x: number, y: number): Promise<void> {
  if (get().tool !== 'neutral' || !canPickNeutral() || ![x, y].every(Number.isFinite)
    || x < 0 || x > 1 || y < 0 || y > 1) return;
  const s = get(), sid = s.engineSession!, frame = s.selection, decode = JSON.stringify(s.sidecar.decode);
  const side = neutralPairSide, pair = JSON.stringify(s.pair);
  if (s.pair && side) {
    const rect = pairRects(s.pair)[side];
    if (x < rect.x || y < rect.y || x > rect.x + rect.width || y > rect.y + rect.height) {
      set({ status: tz('Pick a neutral area inside the selected frame.', '请在当前选中的半格内吸取中性灰。') }); return;
    }
  }
  const gen = ++neutralPickGeneration;
  const current = () => gen === neutralPickGeneration && get().engineSession === sid && get().selection === frame
    && get().tool === 'neutral' && JSON.stringify(get().sidecar.decode) === decode && JSON.stringify(get().pair) === pair && neutralPairSide === side;
  set({ status: tz('Measuring neutral white balance…', '正在测量中性白平衡…') });
  try {
    const wb = side ? await host().pickNeutral(sid, x, y, side) : await host().pickNeutral(sid, x, y);
    if (!current()) return;
    if (!Number.isFinite(wb.temperature_k) || !Number.isFinite(wb.tint)
      || wb.temperature_k < 2000 || wb.temperature_k > 50000 || Math.abs(wb.tint) > 150)
      throw new Error(tz('The neutral measurement is outside the supported white balance range.', '中性区域测量超出了白平衡支持范围。'));
    setTool('select');
    lastUndoAt = 0;
    setDecode((d) => ({ ...d, whiteBalance: 'Custom', temperature: wb.temperature_k, tint: wb.tint }));
    set({
      limitedNeutral: wb.limited ? { side, temperature: wb.temperature_k, tint: wb.tint } : undefined,
      lastError: null,
      status: wb.limited ? tz('White balance set at the control limit.', '已取样，白平衡已设到可调范围边界。')
        : tz('Input white balance sampled.', '已吸取输入白平衡。'),
    });
  } catch (e) {
    if (!current()) return;
    if (e instanceof HostCallError && e.code === 'bad_request') {
      set({status: hostMessage(e.message), lastError: null});
    } else {
      noteError(tz('Neutral white balance', '中性白平衡'), e);
    }
  }
}

async function develop(path: string, gen: number) {
  if (get().hostState.phase !== 'ready') {
    set({ status: tz('Waiting for the engine…', '正在等待引擎…') });
    return;
  }
  set({ developing: true, lastError: null });
  try {
    const t0 = performance.now();
    if (openTrace?.generation !== gen || openTrace.path !== path)
      openTrace = { generation: gen, path, origin: 'develop', started: t0 };
    openTrace.developStarted = t0;
    // Also covers a frame selected before the catalog loaded, and host
    // restarts. Repair old sidecars before the very first open payload.
    const sidecar = filmStageSidecar(get().sidecar);
    if (sidecar !== get().sidecar) {
      set({ sidecar });
      scheduleSave();
    }
    const params = get().sidecar.params;
    const openingPair = get().pair ? pairSnapshotFor(get().pair!, params) : null;
    const decode = decodeWire(get().sidecar.decode, isRawPath(path));
    const openStarted = performance.now();
    let r;
    try {
      if (openingPair) {
        if (!get().hello?.methods?.includes('open_pair')) throw new Error(tz('This engine does not support half-frame pairs.', '此引擎不支持半格拼接。'));
        r = await host().openPair(path, wireParams(params), openingPair);
      } else r = await host().open(path, wireParams(params), decode);
    } catch (e) {
      // A host without R2 refuses the decode key: open with the camera's own.
      if (!(decode && e instanceof HostCallError && e.code === 'unsupported')) throw e;
      r = await host().open(path, wireParams(params));
    }
    if (gen !== openGen) {
      await host().close(r.session).catch(() => {});
      return;
    }
    sentParams = params;
    sentPair = openingPair ? JSON.stringify(pairWithMeterReadings(openingPair, openingPair, r.pair_info, params.autoExposureMethod)) : null;
    if (openingPair) adoptPairMeterReadings(openingPair, r.pair_info, params.autoExposureMethod);
    sentDecode = JSON.stringify(decode);
    set({ engineSession: r.session, nativeSize: { width: r.width, height: r.height }, metadata: r.metadata, pairInfo: r.pair_info ?? null, frameKind: r.kind ?? (isRawPath(path) ? 'raw' : null) });
    if (openingPair) notePairExposure(get());
    if (openTrace?.generation === gen) {
      openTrace.session = r.session;
      openTrace.openCallMs = elapsed(openStarted);
    }
    noteAsShot();
    resolveCurrentFilmEdge();
    platform().log(
      'info',
      `session: open ${JSON.stringify({ call_ms: elapsed(openStarted), develop_ms: elapsed(t0),
        host_decode_ms: r.timings_ms?.decode, host_upload_ms: r.timings_ms?.open,
        source_reused: r.timings_ms?.source_reused, raw: r.timings_ms?.raw,
        queue_transport_ms: r.timings_ms?.decode !== undefined && r.timings_ms?.open !== undefined
          ? Math.max(0, Math.round((elapsed(openStarted) - r.timings_ms.decode - r.timings_ms.open) * 10) / 10) : null,
        original_thumbnail_ms: openTrace?.originalMs ?? null,
        core: get().hello?.capabilities?.backend?.render_core })}`,
    );
    recomputeFilmFormat();
    // `recomputeFilmFormat` may have queued a render already.
    if (!inFlight) await requestPrint(true);
    if (gen !== openGen) return;
    refreshVisibleOriginal();
    const sc = get().sidecar;
    if (sc.state === 'unprocessed' && frameImages.print && !get().renderIssue) {
      set({ sidecar: { ...sc, state: 'processed' } });
      scheduleSave();
    }
  } catch (e) {
    if (gen === openGen) noteError(tf("Opening {{n0}}", "打开 {{n0}}", { n0: baseName(path) }), e);
  } finally {
    if (gen === openGen) set({ developing: false });
  }
}

/** Process: auto-exposure and the enlarger's filter pack for this paper. */
export async function solveNow() {
  const s = get();
  if (!s.engineSession || s.developing) return;
  const generation=openGen;
  const samePhoto=()=>openGen===generation && get().engineSession===s.engineSession;
  set({ developing: true, status: tz('Solving…', '正在配光…') });
  try {
    await host().solve(s.engineSession, 'both');
    if(!samePhoto() || get().pairLayer!==s.pairLayer)return;
    // The selected enlarger's manual shifts return to the material's neutral pack.
    sentParams = null;
    const current=enlargerParams(get());
    if(current.yFilterShift || current.mFilterShift)setEnlarger(p=>({...p,yFilterShift:0,mFilterShift:0}));
    else void requestPrint();
    set({ status: tz('Solved.', '配光完成。') });
  } catch (e) {
    if(samePhoto())noteError(tz('Process', '配光'), e);
  } finally {
    if(samePhoto())set({ developing: false });
  }
}

export function resetParams() {
  const s = get();
  if (s.batchExporting || !s.selection) return;
  const defaults = newSidecar();
  lastUndoAt = 0;
  pushUndo();
  // One undo entry for the full capture setup; crop and Post-Dev stay put.
  restore({ ...s.sidecar, pair: s.pair, params: defaults.params, decode: defaults.decode, placementNeedsFit: false });
  recomputeFilmFormat();
}
export function resetAdjustments() {
  setAdjustments(() => ({ ...ADJUSTMENTS_DEFAULT }));
}
export function resetCrop(stage: 'negative' | 'print') {
  setGeometry(g => stage === 'print' ? { ...g, printCrop: undefined }
    : { ...GEOMETRY_DEFAULT, printCrop: g.printCrop });
}

// ---------------------------------------------------------------- clipboard

export function copySettings() {
  const s = get();
  if (!s.selection || !s.clipboardGroups.length) return;
  set({
    clipboard: { groups: s.clipboardGroups, settings: s.sidecar, sourceName: baseName(s.selection) },
    status: tf("Copied {{n0}} groups from {{n1}}.", "已从 {{n1}} 拷贝 {{n0}} 组设置。", { n0: s.clipboardGroups.length, n1: baseName(s.selection) }),
  });
}

async function resolveClip(clip:SettingsClip,path:string,base:Sidecar,activeSession?:string|null){
  let next=applyClip(clip,base);const adaptive=clip.groups.includes('adaptiveMasks')&&(clip.groups.includes('sceneMasks')||clip.groups.includes('printMasks'));
  const copyCrop=clip.groups.includes('crop')&&!isPairPath(path);
  if(!adaptive&&!copyCrop)return next;
  const s=get();let sid=activeSession??null,owned=false;
  try{
    if(adaptive&&(!sid||!jsonEqual(next.decode,base.decode))){
      const pair=isPairPath(path)?decodePair(await platform().pairLoad(path)):null;
      const opened=pair?await host().openPair(path,wireParams(next.params),pair):await host().open(path,wireParams(next.params),decodeWire(next.decode,isRawPath(path)));
      sid=opened.session;owned=true;
    }
    if(copyCrop){
      const size=path===s.selection&&s.nativeSize?s.nativeSize:await host().probe(path);
      let g=constrained({...next.geometry,intendedSize:null},size);
      if(edgeEffective(next.params.filmEdge,s.gate)&&!next.noFilm)g=gateFramed(g,next.params.filmEdge,size,(next.geometry.lockedRatio??1)>=1);
      if(g.printCrop){const printSize=sourceGeometryFor(next.params,g,s.gate,next.noFilm)&&path===s.selection?frameImages.print?.nativeSize:undefined;
        g={...g,printCrop:constrained({...g.printCrop,intendedSize:null},printSize??outputSize({...g,printCrop:undefined},size))};}
      next={...next,geometry:g};
    }
    if(adaptive&&sid){
      if(clip.groups.includes('sceneMasks'))next={...next,params:{...next.params,sceneMasks:await adaptLayers(next.params.sceneMasks,sid,base.params.sceneMasks)}};
      if(clip.groups.includes('printMasks'))next={...next,adjustments:{...next.adjustments,masks:await adaptLayers(next.adjustments.masks,sid,base.adjustments.masks)}};
    }
    return next;
  }finally{if(owned&&sid)await host().close(sid);}
}
async function pasteOffline(clip: SettingsClip, path: string): Promise<boolean> {
  const raw = await platform().sidecarLoad(path);
  const target = raw ? decodeSidecar(raw) : newEditorSidecar(path);
  const applied = await resolveClip(clip,path,target);
  const next = filmStageSidecar(applied);
  if(next===applied&&jsonEqual(target,next))return false;
  const takesTime=clip.groups.includes('adaptiveMasks')||clip.groups.includes('crop');
  const pair=isPairPath(path)?decodePair(await platform().pairLoad(path)):null;
  const before=snapshot(target,pair),history=await loadHistory(path,before);
  const updated = encodeHistory(snapshot(next, pair), [...history.undo, before], [], { current: before, ...history });
  const name = await historyName(path);
  if ((takesTime && !jsonEqual(raw, await platform().sidecarLoad(path))) || get().selection === path)
    throw Error('这张照片在处理期间发生变化，请重试。');
  if(clip.groups.includes('adaptiveMasks'))checkAdaptiveCancel();
  await platform().sidecarSave(path, encodeSidecar({ ...next, state: pastedFrameState(target, next) }),
    { name, value: updated });
  thumbs.invalidate(path);
  return true;
}

function pastedFrameState(before: Sidecar, next: Sidecar): Sidecar['state'] {
  const filmChanged = !jsonEqual([before.params, before.decode, before.placementNeedsFit], [next.params, next.decode, next.placementNeedsFit]);
  return filmChanged && next.state === 'processed' ? 'stale' : next.state;
}

/** Clipboard and presets use the same edit door; the active edit is committed
 * before awaiting background writes, so a later selection cannot receive it. */
export async function applySettingsClip(clip: SettingsClip, selectedTargets?: readonly string[]) {
  const s = get();
  if (!s.selection || s.batchExporting) return;
  const targets = [...new Set(selectedTargets ?? (s.picked.length ? s.picked : [s.selection]))];
  let written = 0;
  const adaptive=clip.groups.includes('adaptiveMasks'),jobs=useAdaptiveJobs;
  if(jobs.getState().running)return;
  const failed:{path:string;reason:string}[]=[];
  if(adaptive)jobs.setState({running:true,cancelled:false,completed:[],clip,failed:[],done:0,total:targets.length});
  try{
  if(targets.includes(s.selection)){try{
  const applied = adaptive||clip.groups.includes('crop')?await resolveClip(clip,s.selection,s.sidecar,s.engineSession):applyClip(clip,s.sidecar);
  const next = filmStageSidecar(applied);
  if(adaptive)checkAdaptiveCancel();
  if(get().selection!==s.selection||!jsonEqual(get().sidecar,s.sidecar))throw Error('处理时照片或设置已改变，请重试。');
  if (!jsonEqual(next,s.sidecar)) {
    // Commit the target's intent and decode atomically before any render/probe.
    // Copying only white balance or a pending fit must still save and undo.
    lastUndoAt = Number.NEGATIVE_INFINITY;
    pushUndo();
    const decodeMoved = !jsonEqual(next.decode, s.sidecar.decode);
    set({ sidecar: { ...next, state: pastedFrameState(s.sidecar, next) } });
    if(clip.groups.includes('crop'))resolveCurrentFilmEdge();
    scheduleSave();
    if (decodeMoved && !get().pair) scheduleRedecode();
    else void requestPrint();
    written++;
  }
  if(adaptive)jobs.setState(q=>({completed:[...q.completed,s.selection!]}));
  }catch(e){if(!adaptive)throw e;failed.push({path:s.selection,reason:String(e)});}if(adaptive)jobs.setState({done:1,failed:[...failed]});}
  for(const p of targets)if(p!==s.selection){try{if(adaptive)checkAdaptiveCancel();if(await pasteOffline(clip,p))written++;if(adaptive)jobs.setState(q=>({completed:[...q.completed,p]}));}catch(e){if(!adaptive)throw e;failed.push({path:p,reason:String(e)});}if(adaptive)jobs.setState(q=>({done:q.done+1,failed:[...failed]}));}
  if(adaptive){set({status:'自适应设置 · 已处理 '+(targets.length-failed.length)+'/'+targets.length+' 张，失败 '+failed.length+' 张'});return;}
  set({
    status:
      written === 0
        ? tz('Nothing to paste — the frames already have these settings.', '无需粘贴——这些照片已经是这些设置。')
        : tf("Pasted {{n0}} groups onto {{n1}} frames.", "已将 {{n0}} 组设置粘贴到 {{n1}} 张照片。", { n0: clip.groups.length, n1: written }),
  });
  }finally{if(adaptive)jobs.setState({running:false,failed});}
}

export async function pasteSettings() {
  const clip = get().clipboard;
  try { if (clip) await applySettingsClip(clip); }
  catch (e) { noteError(tz('Pasting settings', '粘贴设置'), e); }
}

export async function syncSettings() {
  const s = get();
  if (s.batchExporting || !s.selection) return;
  const clip = { groups: s.clipboardGroups, settings: s.sidecar, sourceName: baseName(s.selection) };
  if(clip.groups.includes('adaptiveMasks')||clip.groups.includes('crop')){await applySettingsClip(clip,s.picked.filter(p=>p!==s.selection));return;}
  let written = 0;
  try { for (const p of s.picked) if (p !== s.selection && (await pasteOffline(clip, p))) written++; }
  catch (e) { noteError(tz('Syncing settings', '同步设置'), e); return; }
  set({ status: tf("Synced to {{n0}} frames.", "已同步到 {{n0}} 张照片。", { n0: written }) });
}

// --------------------------------------------------------------------- view

export { ZOOM_STEPS } from '../canvas/zoom';

export function setView(v: Partial<ViewState>) {
  const before = displayEdge(get());
  set({ view: { ...get().view, ...v } });
  const s = get(), after = displayEdge(s), displayed = frameImages.print?.displayLongEdge;
  if (hostViews() && !s.batchExporting && !coversEdge(before, after) &&
      !(s.badge === 'full' && displayed !== undefined && coversEdge(displayed, after))) void requestPrint();
  refreshVisibleOriginal();
}
export function zoomToFit() {
  setView({ fit: true, cx: 0.5, cy: 0.5, freePan: false });
}
export function zoomTo(zoom: number) {
  setView({ fit: false, zoom: clampZoom(zoom, currentFitZoom) });
}
/** `fitZoom` is the zoom the fit currently implies (the canvas knows it). */
export function zoomStep(dir: 1 | -1, fitZoom: number) {
  const cur = get().view.fit ? fitZoom : get().view.zoom;
  const next = steppedZoom(cur, dir, fitZoom);
  if (next !== cur) setView({ fit: false, zoom: next });
}
export let currentFitZoom = 1;
export function noteCanvasPx(width: number, height: number) {
  const c = get().canvasPx;
  if (c.width !== width || c.height !== height) {
    const before = displayEdge(get());
    set({ canvasPx: { width, height } });
    viewportSizeChanged(before);
  }
}
export function noteFitZoom(z: number) {
  currentFitZoom = z;
  if (Math.abs(get().fitZoom - z) > 1e-4) set({ fitZoom: z });
}

function revealCropControls(negative: boolean) {
  const ui = settingsStore.getState();
  if (negative && ui.cropStage !== 'negative') ui.set('cropStage','negative');
  if (ui.rightModule !== 'crop') ui.set('rightModule','crop');
  if (ui.rightCollapsed) ui.set('rightCollapsed',false);
}
let cropEntry: {path: string|null; generation: number; geometry: Geometry; undo: SessionState['undo']; redo: SessionState['redo']; sidecar: Sidecar} | null = null;
export function cancelCrop() {
  const s=get(), entry=cropEntry;
  if(s.tool!=='crop')return;
  if(entry && entry.path===s.selection && !jsonEqual(entry.geometry,s.sidecar.geometry)){
    // Other controls remain usable in the crop workspace. Preserve their edits and history.
    const onlyCrop=jsonEqual({...s.sidecar,geometry:entry.geometry},entry.sidecar);
    setGeometry(()=>entry.geometry,{coalesce:true});
    if(onlyCrop)set({undo:entry.undo,redo:entry.redo});
  }
  setTool('select');
}
export function editCanvasCrop(fn:(g:Geometry)=>Geometry, opts:{coalesce?:boolean}={}) {
  const ui = settingsStore.getState();
  if ((get().tool === 'crop' || ui.rightModule === 'crop') && ui.cropStage === 'print')
    setGeometry(g=>({...g,printCrop:fn(g.printCrop??GEOMETRY_DEFAULT)}),opts);
  else setGeometry(fn,opts);
}
export function setTool(tool: Tool, stage?: 'negative'|'print') {
  const entry = cropEntry, previousStage = settingsStore.getState().cropStage;
  if (tool === 'hand' && get().pairPlacing) togglePairPlacing();
  if (tool === 'crop' || tool === 'guide') {
    revealCropControls(tool==='guide' || stage==='negative');
    if(stage==='print')settingsStore.getState().set('cropStage','print');
  }
  if (tool === 'crop' && get().pair) { togglePairPlacing(); return; }
  if (tool === 'select' && get().pairPlacing) { togglePairPlacing(); return; }
  const previous = get().tool;
  if(tool==='crop' && previous!=='crop'){
    const s=get();cropEntry={path:s.selection,generation:wantedGen,geometry:s.sidecar.geometry,undo:s.undo,redo:s.redo,sidecar:s.sidecar};
  } else if(tool!=='crop')cropEntry=null;
  if((previous==='mask'||previous==='guide')&&tool!==previous)set({showingOriginal:maskPreviousOriginal});
  if (previous === 'neutral' && tool !== 'neutral') {
    neutralPickGeneration++;
    neutralPairSide = null;
    if (neutralPreviousOriginal !== null) set({ showingOriginal: neutralPreviousOriginal, status: '' });
    neutralPreviousOriginal = null;
  }
  set({ tool });
  if (tool === 'crop') refreshVisibleOriginal();
  const s = get(), cropChanged = previous !== tool || previousStage !== settingsStore.getState().cropStage;
  if (cropChanged && (previous === 'crop' || tool === 'crop') && hostViews() && !s.batchExporting) {
    // Draft edits can change the sidecar without dispatching any render until exit.
    const untouched = previous !== 'crop' || (entry?.path === s.selection && entry.generation === wantedGen && entry.sidecar === s.sidecar);
    const shown = frameImages.print?.processedGeometry, wanted = printViewGeometry(s);
    if (untouched && s.badge && !s.renderIssue && displayedSizeFits(s) && shown &&
        (jsonEqual(shown, wanted) || (isIdentity(shown) && isIdentity(wanted)))) {
      if (tool !== 'crop' && s.badge === 'preview') scheduleFull();
    } else void requestPrint(true);
  }
}
export function setOriginal(on: boolean) {
  if (on && sourceGeometryFor(get().sidecar.params, get().sidecar.geometry, get().gate, get().sidecar.noFilm)) return;
  set({ showingOriginal: on, peekingOriginal: false });
  if (on) void refreshOriginal();
}
export function setCanvasMode(mode: 'print' | 'original' | 'split') {
  const s = get();
  if (mode !== 'print' && sourceGeometryFor(s.sidecar.params, s.sidecar.geometry, s.gate, s.sidecar.noFilm)) return;
  set({ showingOriginal: mode === 'original', comparing: mode === 'split', peekingOriginal: false });
  if (mode !== 'print') void refreshOriginal();
}
export function toggleCompare() {
  setCanvasMode(get().comparing && !get().showingOriginal ? 'print' : 'split');
}
export function setComparePosition(p: number) {
  const v = clamp(p, 0, 1);
  if (v !== get().comparePosition) set({ comparePosition: v });
}

export function setPages(p: Partial<Pick<SessionState, 'exportTargets' | 'exportOpen' | 'settingsOpen' | 'aboutOpen' | 'batchExporting' | 'clipboardGroups'>>) {
  if(p.batchExporting||p.exportOpen)stopRecognition();
  if (p.exportOpen && !pairComplete()) { set({ status: tz('Fill both frames before exporting this pair.', '请先在两格中都放入照片，再导出拼接。') }); return; }
  set(p.exportOpen === false ? { ...p, exportTargets: undefined } : p);
  if (get().batchExporting || get().exportOpen) foregroundWork(); else resumePreviewsWhenIdle();
}
export function setStatus(status: string) {
  set({ status });
}

// --------------------------------------------------------------------- boot

let lastReadyHello: unknown = null;

function takeHostState(st: HostState) {
  // The host answers but its engine could not start (no Vulkan device): the
  // files still list and thumbnail, nothing develops. Shown as a failure with
  // the host's own words.
  if (st.phase === 'ready' && st.hello.backend?.available === false) {
    set({
      hello: st.hello,
      hostState: { phase: 'failed', reason: st.hello.backend.error || tz('The engine has no GPU device to render on.', '引擎没有可用于渲染的 GPU 设备。'), detail: st.hello.build_info },
    });
    return;
  }
  set({ hostState: st });
  if (st.phase === 'ready') {
    const unsupported = (st.hello.capabilities?.backend?.unsupported_features as string[] | undefined) ?? [];
    set({
      hello: st.hello,
      unsupported,
      gate: featureGate(unsupported, settingsStore.getState().diBlueCompensation, st.hello.view_options?.includes('no_film') ?? false),
    });
    queueImportPreviews();
    // A new host (first start or a restart): re-open the frame from its sidecar.
    if (lastReadyHello !== st.hello) {
      lastReadyHello = st.hello;
      const sel = get().selection;
      if (sel && !get().engineSession) {
        const gen = ++openGen;
        void develop(sel, gen);
      } else if (sel) {
        set({ engineSession: null });
        sentParams = null;
        const gen = ++openGen;
        void develop(sel, gen);
      }
    }
  } else if (st.phase === 'restarting' || st.phase === 'failed') {
    set({ engineSession: null, status: st.phase === 'failed' ? st.reason : tz('Restarting the engine…', '正在重启引擎…') });
    sentParams = null;
  }
}

export async function boot() {
  // A second launch or Explorer drop can arrive while the catalogue/host is starting.
  // Subscribe immediately, then replay whole open gestures in arrival order.
  let readyForOpens!: () => void;
  let incoming = new Promise<void>(resolve => { readyForOpens = resolve; });
  const enqueueOpen = (paths: string[], appendFiles: boolean) => {
    if (!get().batchExporting) incoming = incoming.then(() => openPaths(paths, {prompt:true, appendFiles}));
  };
  platform().onOpenPaths(paths => enqueueOpen(paths,false));
  platform().onDrop(paths => enqueueOpen(paths,true));
  // Polarity must be known before a ready notification opens a sidecar.
  // An empty, still-loading catalog is not evidence that a film is negative.
  set({ catalog: await loadCatalog() });
  let stateEvents = 0;
  host().onState((st) => {
    stateEvents++;
    takeHostState(st);
  });
  try {
    const initial = await host().state();
    // Events delivered while this request was in flight are newer than its
    // snapshot. A late "starting" reply must never undo a ready notification.
    if (stateEvents === 0) takeHostState(initial);
    platform().log('info', `session: startup host state ${get().hostState.phase}`);
  } catch (error) {
    const reason = `${tz('Could not connect to the engine', '无法连接引擎')}: ${String(error)}`;
    if (stateEvents === 0) takeHostState({ phase: 'failed', reason });
    platform().log('error', reason);
  }
  try {
    const launch = await platform().takeLaunchPaths();
    if (launch.length) await openPaths(launch);
  } finally { readyForOpens(); }
  window.addEventListener('beforeunload', () => void flushSave());
  if (platform().kind === 'tauri' && !agentPollTimer) {
    void pollAgentChanges();
    agentPollTimer = setInterval(() => void pollAgentChanges(), 2000);
    window.addEventListener('focus', () => void pollAgentChanges());
  }
}

/** For tests and the export run. */
export function _internals() {
  return { get, set };
}

/** Upstream menu actions use the native view path and its cache invalidation. */
export const pickFilmStock = selectFilmStock;
export const noFilmShown = (s: Pick<SessionState, 'sidecar' | 'pair'>) => s.sidecar.noFilm && !s.pair;
export function setNoFilm(on: boolean) { if (get().sidecar.noFilm !== on) toggleNoFilm(); }
export function resetFilmStock() {
  if (get().batchExporting) return;
  lastUndoAt = 0;
  setParams((p) => ({ ...p, filmStock: 'kodak_portra_400' }));
}

/** A native window close must finish its pending write before the process exits. */
export async function saveBeforeClosing(): Promise<boolean> {
  if (get().batchExporting) { set({ status: tz('Wait for export to finish before closing.', '请等待导出结束后再关闭。') }); return false; }
  await flushSave();
  return !savePending && !get().externalEditConflict;
}

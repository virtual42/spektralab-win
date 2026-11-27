import { cropGuideLines } from '../shared/cropGuides';
import { effectiveAdjustments } from '../shared/adjustmentGroups';
import { targetDown,useColourTarget } from '../state/colourTarget';
import { tf } from '../i18n';
import type { DisplayDetail } from '../state/displayCache';
// Canvas.tsx — the picture: WebGL2 draw, fit / 100 % / zoom / pan, the crop
// tool's overlay, the before/after split, the histogram and the tier badge.
//
// Gestures (Capture One's, as the Mac app has them): wheel zooms about the
// pointer; drag pans with the Hand tool (H), with the middle button, or with
// the Select tool while zoomed in; Space held shows the original. Zoom is in
// *native* pixels per device pixel, so "100 %" is the frame's own pixels
// whatever tier is on the canvas (§7.3: zoom selects no tier).

import { maskCoordinates } from '../shared/maskCoordinates';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { finishPerspectiveGuide, usePerspectiveTool } from '../state/perspectiveTools';
import { PointRangeOverlay } from './PointRangeOverlay';
import { MaskOverlay } from './MaskOverlay';
import { finishMaskStroke, useMaskTool } from '../state/maskTools';
import { openDialog, openFilesDialog } from '../windows/actions';
import {
  type Geometry,
  type Point,
  GEOMETRY_DEFAULT,
  cropEditGeometry,
  handleAt,
  moved,
  outputPoint,
  outputSize,
  resized,
  sourcePoint,
  type CropHandle,
  handlePosition,
  CROP_HANDLES,
  isCorner,
  unrotated,
  straightened,
  straightenAngle,
} from '@shared/geometry';
import { clamp } from '@shared/params';
import { canvasGeometryFor, geometryInNegative, sourceGeometryFor } from '@shared/filmEdge';
import { draggedPlacement, pairAspect, pairRects, PAIR_SIDES, PLACEMENT_DEFAULT, zoomedPlacement, type PairPlacement, type PairRect, type PairSide } from '@shared/pair';
import { GLRenderer, type DrawState } from './glRenderer';
import { frameImages } from '../state/frames';
import {
  beginGesture,
  choosePairHole,
  click,
  commitPairPlacement,
  pairCanvasRects,
  setPairHole,
  setPairLayer,
  setPairPlacement,
  togglePairPlacing,
  noteFitZoom, readVisibleDetail, usesDetailGrid,
  noteCanvasPx,
  noteDisplaySpace,
  noteTextureLimit,
  notePreviewDrawn,
  peekIsReady,
  type ViewState,
  pickNeutralAt, pickPrintNeutralAt,
  sessionStore,
  setComparePosition,
  editCanvasCrop,
  setOriginal,
  setView,
  useSession,
} from '../state/session';
import { HistogramOverlay, histogramOf, type Histogram } from './histogram';
import { visibleNativeBounds, type Bounds } from '../state/nativeDetail';
import { publishOutput, useOutput } from './output';
import { useI18n } from '../i18n';
import { settingsStore, useSettings } from '../state/settings';
import { resolveDisplaySpace } from './colorSpace';
import { inTauri } from '../host/transport';
import { onFrameDrop } from '../windows/frameDrag';
import { clampZoom } from './zoom';



export interface Layout {
  viewport: { width: number; height: number };
  offset: { x: number; y: number };
  outSize: { width: number; height: number };
  out: { width: number; height: number };
  zoom: number;
  fitZoom: number;
  display: Geometry;
  native: { width: number; height: number };
}

export function computeLayout(
  viewport: { width: number; height: number },
  native: { width: number; height: number },
  g: Geometry,
  cropping: boolean,
  view: ViewState,
  margin: number | {x:number; y:number},
): Layout {
  const display = cropping ? cropEditGeometry(g, native) : g;
  const out = outputSize(display, native);
  const inset = typeof margin === 'number' ? {x:margin, y:margin} : margin;
  const fitZoom = Math.min(Math.max(1,viewport.width-2*inset.x)/out.width, Math.max(1,viewport.height-2*inset.y)/out.height);
  const zoom = view.fit || cropping ? fitZoom : view.zoom;
  const outSize = { width: out.width * zoom, height: out.height * zoom };
  const cx = view.fit || cropping ? 0.5 : view.cx;
  const cy = view.fit || cropping ? 0.5 : view.cy;
  let ox = viewport.width / 2 - cx * outSize.width;
  let oy = viewport.height / 2 - cy * outSize.height;
  if (!view.freePan || view.fit || cropping) {
    if (outSize.width <= viewport.width) ox = (viewport.width - outSize.width) / 2;
    if (outSize.height <= viewport.height) oy = (viewport.height - outSize.height) / 2;
  }
  return { viewport, offset: { x: ox, y: oy }, outSize, out, zoom, fitZoom, display, native };
}

export function Canvas() {
  const { tz } = useI18n();
  const perspectiveTool=usePerspectiveTool();
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const gl = useRef<GLRenderer | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0, dpr: 1 });
  const [glError, setGlError] = useState<string | null>(null);
  const gamutCheck=useSession(s=>s.gamutCheck);
  const transparency = useSettings(s => s.histogramTransparency);
  const [histogramOpen,setHistogramOpen] = useState(false);
  const [histogram, setHistogram] = useState<Histogram | null>(null);
  const output = useOutput();
  const histogramSample = useRef<{ data: Uint8Array; bins: Promise<Histogram> } | undefined>(undefined);
  useEffect(() => {
    if (!histogramOpen || !output) { setHistogram(null); return; }
    if (histogramSample.current?.data !== output.data)
      histogramSample.current = { data: output.data, bins: histogramOf(output.data) };
    let current = true;
    void histogramSample.current.bins.then(bins => { if (current) setHistogram(bins); });
    return () => { current = false; };
  }, [histogramOpen, output]);
  const [straightenLine, setStraightenLine] = useState<{ from: Point; to: Point } | null>(null);
  const [pairMenu, setPairMenu] = useState<{ x: number; y: number; side: PairSide } | null>(null);
  const [detail,setDetail]=useState<DisplayDetail|null>(null);
  const uploadedDetail=useRef<DisplayDetail|null>(null);
  const uploaded = useRef({ print: null as unknown, original: null as unknown });

  const imageVersion = useSession((s) => s.imageVersion);
  const documentGeometry = useSession((s) => s.sidecar.geometry);
  const cropStage=useSettings(s=>s.cropStage);
  const params = useSession((s) => s.sidecar.params);
  const noFilm = useSession((s) => s.sidecar.noFilm);
  const gate = useSession((s) => s.gate);
  const storedAdjustments=useSession(s=>s.sidecar.adjustments);
  const adjustments=useMemo(()=>effectiveAdjustments(storedAdjustments),[storedAdjustments]);
  const nativeSize = useSession((s) => s.nativeSize);
  const view = useSession((s) => s.view);
  const tool = useSession((s) => s.tool);
  const comparing = useSession((s) => s.comparing);
  const comparePosition = useSession((s) => s.comparePosition);
  const persistentOriginal = useSession((s) => s.showingOriginal);
  const peek = useSession(peekIsReady);
  const showingOriginal = persistentOriginal || peek;
  const renderIssue = useSession(s=>s.renderIssue);
  const selection = useSession((s) => s.selection);
  const batch = useSession((s) => s.batchExporting);
  const exportOpen = useSession((s) => s.exportOpen);
  const displaySpace = useSession((s) => s.displaySpace);
  const maxTextureSize = useSession((s) => s.maxTextureSize);
  const SURROUND=useSettings(s=>s.canvasBackground);
  const previewGamut = useSettings((s) => s.previewGamut);
  const originalFallback = !frameImages.print && !!frameImages.original;
  const cropping = tool === 'crop' && !originalFallback;
  const printFraming=cropping && cropStage==='print';
  const geometry = useMemo(() => {
    if (printFraming) return documentGeometry.printCrop ?? GEOMETRY_DEFAULT;
    if (cropping && documentGeometry.printCrop) return { ...documentGeometry, printCrop: undefined };
    return documentGeometry;
  }, [documentGeometry, cropping, printFraming]);
  const pair = useSession((s) => s.pair), pairLayer = useSession((s) => s.pairLayer), pairPlacing = useSession((s) => s.pairPlacing), pairInfo = useSession((s) => s.pairInfo);
  const pairGates = showingOriginal && pair ? pairRects(pair) : pairCanvasRects();
  const framing = cropping && !printFraming && geometryInNegative(params, gate, noFilm);
  const filmCanvas = !originalFallback && !cropping && !showingOriginal && !!sourceGeometryFor(params, geometry, gate, noFilm);
  // A retained frame already contains a particular crop. Using the rejected
  // geometry here would map its pixels a second time and can hide the image.
  const retainedFrame = !cropping && !showingOriginal && (renderIssue==='previous'||renderIssue==='uncropped'||renderIssue==='decode') ? frameImages.print : null;
  const canvasGeometry = useMemo(() => retainedFrame?.processedGeometry ??
    (originalFallback ? GEOMETRY_DEFAULT : filmCanvas ? canvasGeometryFor(params, geometry, gate, noFilm) : geometry),
    [retainedFrame, originalFallback, filmCanvas, params, geometry, gate, noFilm]);

  useEffect(() => {
    if (!canvas.current) return;
    try {
      gl.current = new GLRenderer(canvas.current);
      noteTextureLimit(gl.current.maxTexture);
    } catch (e) {
      setGlError((e as Error).message);
    }
  }, []);

  // The browser owns the final monitor ICC conversion. Re-evaluate when the
  // window moves between displays; a requested P3 mode is used only when the
  // actual WebGL drawing buffer accepts it. Auto also requires a wide display.
  useEffect(() => {
    const renderer = gl.current;
    if (!renderer) return;
    const gamut = window.matchMedia('(color-gamut: p3)');
    const p3 = renderer.supportsP3();
    const refresh = () => {
      noteDisplaySpace(renderer.setDisplaySpace(resolveDisplaySpace(previewGamut, p3, gamut.matches)));
      const rect = wrap.current?.getBoundingClientRect();
      if (rect) setSize((old) => {
        const dpr = window.devicePixelRatio || 1;
        return old.width === rect.width && old.height === rect.height && old.dpr === dpr ? old
          : { width: rect.width, height: rect.height, dpr };
      });
    };
    refresh();
    gamut.addEventListener('change', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('resize', refresh);
    let active = true;
    const unlisten: (() => void)[] = [];
    if (inTauri()) void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      for (const subscribe of [() => win.onMoved(refresh), () => win.onScaleChanged(refresh)]) {
        const off = await subscribe();
        if (active) unlisten.push(off);
        else off();
      }
    }).catch(() => { /* Media, focus and resize remain available on older hosts. */ });
    return () => {
      active = false;
      gamut.removeEventListener('change', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('resize', refresh);
      for (const off of unlisten) off();
    };
  }, [previewGamut]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ width: r.width, height: r.height, dpr: window.devicePixelRatio || 1 });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // A film carrier is already the input to print cropping. Otherwise the
  // negative framing maps this stage back to the raw or to a cached host view.
  const printSource = useMemo(() => printFraming && nativeSize && !sourceGeometryFor(params,documentGeometry,gate,noFilm)
    ? { geometry: { ...documentGeometry, printCrop: undefined }, size: nativeSize } : undefined,
  [printFraming, nativeSize, params, documentGeometry, gate, noFilm]);
  const printBase = printFraming && nativeSize
    ? (printSource ? outputSize(printSource.geometry,nativeSize) : frameImages.print?.nativeSize ?? nativeSize) : null;
  const native = printBase ?? retainedFrame?.nativeSize ?? (originalFallback ? (frameImages.original!.nativeSize ?? { width: frameImages.original!.width, height: frameImages.original!.height })
    : (filmCanvas ? frameImages.print?.nativeSize : nativeSize) ?? (frameImages.print ? { width: frameImages.print.width, height: frameImages.print.height } : null));
  const layout =
    native && size.width > 0
      ? computeLayout(
          { width: Math.round(size.width * size.dpr), height: Math.round(size.height * size.dpr) },
          native,
          canvasGeometry,
          cropping,
          view,
          {x:24*size.dpr, y:(cropping ? 24 : 16)*size.dpr},
        )
      : null;
  useEffect(() => {
    if (layout) {
      noteFitZoom(layout.fitZoom);
      noteCanvasPx(layout.viewport.width, layout.viewport.height);
    }
  });

  const materialFrame=(!showingOriginal&&!originalFallback) ? frameImages.print?.maskFrame : undefined;
  const sourceWidth=native?.width,sourceHeight=native?.height;
  const maskMap=useMemo(()=>sourceWidth&&sourceHeight ? maskCoordinates(canvasGeometry,{width:sourceWidth,height:sourceHeight},materialFrame) : null,
    [canvasGeometry,sourceWidth,sourceHeight,materialFrame]);

  const visibleBounds: Bounds | null = layout ? [
    Math.max(0,(-layout.offset.x-8)/layout.outSize.width),
    Math.max(0,(-layout.offset.y-8)/layout.outSize.height),
    Math.min(1,(layout.viewport.width-layout.offset.x+8)/layout.outSize.width),
    Math.min(1,(layout.viewport.height-layout.offset.y+8)/layout.outSize.height),
  ] : null;
  const tiled = useSession(usesDetailGrid);
  const overview = frameImages.print;
  const region = visibleBounds && layout && overview && !view.fit
    ? (tiled ? visibleNativeBounds(visibleBounds, layout.out, layout.outSize, overview, maxTextureSize ?? 16384) : visibleBounds) : null;
  const detailBounds = region ? JSON.stringify(region) : null;
  const detailWidth=layout?.out.width, detailHeight=layout?.out.height;
  const detailSession=useSession(s=>s.engineSession);
  const detailReady=useSession(s=>s.badge==='full' && !s.developing && !s.backgroundRefinementPaused);
  const previousOverview=useRef<typeof overview>(null);
  const coveredCells = useRef<Bounds | null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    if (previousOverview.current !== overview) { setDetail(null); coveredCells.current = null; }
    previousOverview.current = overview;
    if(!overview || !detailBounds || !detailWidth || !detailHeight || view.fit || cropping || renderIssue ||
        showingOriginal || !detailReady || tool==='mask' || exportOpen) {
      coveredCells.current = null;
      setDetail(null); sessionStore.setState({detailStatus:null});return;
    }
    const bounds: Bounds = JSON.parse(detailBounds);
    const prior = coveredCells.current;
    if (tiled && prior && prior[0] <= bounds[0] && prior[1] <= bounds[1] && prior[2] >= bounds[2] && prior[3] >= bounds[3]) {
      sessionStore.setState({detailStatus:'ready'});return;
    }
    const timer=setTimeout(()=>{
      void readVisibleDetail(bounds,{width:detailWidth,height:detailHeight},controller.signal)
        .then(value=>{if(!controller.signal.aborted){
          coveredCells.current=tiled && value ? bounds : null;
          setDetail(value);sessionStore.setState({detailStatus:tiled&&value?'ready':null});
        }})
        .catch(()=>{if(!controller.signal.aborted && tiled)sessionStore.setState({detailStatus:'failed'});});
    },80);
    return()=>{controller.abort();clearTimeout(timer);sessionStore.setState({detailStatus:null});};
  },[detailBounds,detailWidth,detailHeight,view.fit,cropping,renderIssue,overview,params,geometry,adjustments,noFilm,
    selection,displaySpace,pair,tool,detailSession,detailReady,showingOriginal,exportOpen,tiled]);

  // The frame's textures, uploaded once per image. Both the draw and the
  // output (navigator, histogram) need them; the output must not depend on the
  // draw having run first, which it has not while the canvas is unmeasured --
  // a histogram computed from no image then never came back.
  const ensureUploaded = useCallback((r: GLRenderer, withDetail = true) => {
    if(withDetail && uploadedDetail.current!==detail){r.setDetail(detail);uploadedDetail.current=detail;}
    if (uploaded.current.print !== frameImages.print) {
      r.setImage(frameImages.print);
      uploaded.current.print = frameImages.print;
    }
    if (uploaded.current.original !== frameImages.original) {
      r.setOriginal(frameImages.original);
      uploaded.current.original = frameImages.original;
    }
  },[detail]);

  // Draw.
  const lastCanvasDraw = useRef<DrawState | null>(null);
  useEffect(() => {
    const r = gl.current;
    const c = canvas.current;
    if (!r || !c || size.width === 0) return;
    const vw = Math.round(size.width * size.dpr);
    const vh = Math.round(size.height * size.dpr);
    if (c.width !== vw || c.height !== vh) {
      c.width = vw;
      c.height = vh;
    }
    ensureUploaded(r);
    if (!layout) {
      lastCanvasDraw.current = null;
      const g = r.gl;
      g.viewport(0, 0, vw, vh);
      g.clearColor(SURROUND, SURROUND, SURROUND, 1);
      g.clear(g.COLOR_BUFFER_BIT);
      return;
    }
    const state: DrawState = {
      viewport: layout.viewport,
      offset: layout.offset,
      outSize: layout.outSize,
      display: layout.display,
      editingCrop: cropping ? geometry : null,
      printSource,
      sourceSize: layout.native,
      adjustments,
      compare: originalFallback || framing || showingOriginal ? 2 : comparing ? 1 : 0,
      split: comparePosition,
      surround: SURROUND,
    };
    lastCanvasDraw.current = state;
    r.draw(state);
    notePreviewDrawn();
  }, [SURROUND, ensureUploaded, detail, imageVersion, displaySpace, layout?.zoom, layout?.offset.x, layout?.offset.y, size, geometry, adjustments, cropping, printSource, framing, comparing, comparePosition, showingOriginal, originalFallback, layout]);

  // The output, small: navigator and histogram (the canvas's frame, trap 33).
  useEffect(() => {
    const r = gl.current;
    if (!r || !native || (!frameImages.print && !originalFallback)) {
      publishOutput(null);
      return;
    }
    const t = setTimeout(() => {
      const outputGeometry = framing ? geometry : canvasGeometry;
      const out = outputSize(outputGeometry, native);
      // The file proof has its own colour-managed output. Inspector samples stay small.
      const k = 256 / Math.max(out.width, out.height);
      const w = Math.max(1, Math.round(out.width * k));
      const h = Math.max(1, Math.round(out.height * k));
      const state: DrawState = {
        viewport: { width: w, height: h },
        offset: { x: 0, y: 0 },
        outSize: { width: w, height: h },
        display: outputGeometry,
        editingCrop: null,
        printSource,
        sourceSize: native,
        adjustments,
        compare: originalFallback || framing ? 2 : 0,
        split: 0.5,
        surround: SURROUND,
      };
      ensureUploaded(r, false);
      const px = r.renderOutput(state, w, h);
      publishOutput(px ? { width: w, height: h, data: px, colorSpace: r.displaySpace } : null);
      // The hand or comparison button can change the viewport during the timer.
      if (lastCanvasDraw.current) r.draw(lastCanvasDraw.current);
    }, 60);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageVersion, displaySpace, geometry, adjustments, native?.width, native?.height, framing, filmCanvas, printSource,canvasGeometry]);

  // ---- pointer
  const [panning, setPanning] = useState(false);
  const drag = useRef<
    | null
    | { kind: 'pan'; x: number; y: number; cx: number; cy: number; zoom: number; freePan: boolean; pointer: number }
    | { kind: 'crop'; handle: CropHandle; start: Point; g: Geometry }
    | { kind: 'straighten'; start: Point; g: Geometry }
    | { kind: 'pair'; start: Point; side: PairSide; placement: PairPlacement; source: { width: number; height: number }; rect: PairRect }
    | { kind: 'guide'; start: Point; end: Point }
    | { kind: 'mask'; erase?:boolean; points: Point[] }
    | { kind: 'split' }
  >(null);
  useEffect(() => { useColourTarget.setState({action:undefined,drag:undefined});drag.current = null; setPanning(false); useMaskTool.setState({ draft: [] }); setStraightenLine(null); setPairMenu(null); }, [tool, selection]);

  const toSource = useCallback(
    (clientX: number, clientY: number): Point | null => {
      if (!layout || !wrap.current) return null;
      const rect = wrap.current.getBoundingClientRect();
      const px = (clientX - rect.left) * size.dpr;
      const py = (clientY - rect.top) * size.dpr;
      const ouv = { x: (px - layout.offset.x) / layout.outSize.width, y: (py - layout.offset.y) / layout.outSize.height };
      if((tool==='mask'||(tool==='neutral'&&!showingOriginal&&!pair))&&maskMap)return maskMap.source(ouv);
      // Crop handles live on the perspective-corrected source plane.
      const display = cropping ? { ...layout.display, vertical: 0, horizontal: 0 } : layout.display;
      return sourcePoint(display, ouv, layout.native);
    },
    [layout, size.dpr, cropping, tool, maskMap, showingOriginal,pair],
  );

  useEffect(() => wrap.current ? onFrameDrop(wrap.current, ({ path, clientX, clientY }) => {
    if (!pair || !pairGates || !path || batch) return false;
    const point = toSource(clientX, clientY);
    const side = point && PAIR_SIDES.find((s) => { const r = pairGates[s]; return point.x >= r.x && point.y >= r.y && point.x <= r.x + r.width && point.y <= r.y + r.height; });
    if (!side) return false;
    void setPairHole(side, path);
    return true;
  }) : undefined, [pair, pairGates, batch, toSource]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!layout || batch || !e.isPrimary || (e.button !== 0 && e.button !== 1)) return;
    setPairMenu(null);
    if(e.button===0&&wrap.current&&useColourTarget.getState().action){
      const rect=wrap.current.getBoundingClientRect();
      if(targetDown(((e.clientX-rect.left)*size.dpr-layout.offset.x)/layout.outSize.width,((e.clientY-rect.top)*size.dpr-layout.offset.y)/layout.outSize.height,e.clientY)){
        e.currentTarget.setPointerCapture(e.pointerId);return;
      }
    }
    if ((tool === 'neutral' || tool === 'printNeutral') && e.button === 0) {
      const p = toSource(e.clientX, e.clientY);
      if (p && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1) void (tool === 'neutral' ? pickNeutralAt(p.x, p.y) : pickPrintNeutralAt(p.x,p.y));
      return;
    }
    (e.target as Element).setPointerCapture?.(e.pointerId);
    if(tool==='guide'&&e.button===0){const p=toSource(e.clientX,e.clientY);if(p){drag.current={kind:'guide',start:p,end:p};usePerspectiveTool.setState({draft:[p,p]});}return;}
    if(tool==='mask'&&e.button===0){
      const maskTool=useMaskTool.getState();if(!maskTool.drawing&&!maskTool.addSample)return;
      const p=toSource(e.clientX,e.clientY);if(!p||p.x<0||p.y<0||p.x>1||p.y>1)return;
      const mask=useMaskTool.getState(), erase=mask.kind==='brush' && (mask.eraser||e.altKey);
      drag.current={kind:'mask',points:[p],erase};useMaskTool.setState({draft:[p],draftErase:erase});return;
    }
    if (pair && pairGates && e.button === 0 && tool === 'select') {
      const point = toSource(e.clientX, e.clientY);
      const hit = point && PAIR_SIDES.find((side) => { const r = pairGates[side]; return point.x >= r.x && point.y >= r.y && point.x <= r.x + r.width && point.y <= r.y + r.height; });
      if (!hit) setPairLayer('film');
      else {
        const hole = pair[hit], info = pairInfo?.[hit];
        if (pairPlacing && pairLayer === hit && hole && info?.available) {
          beginGesture(); drag.current = { kind: 'pair', start: point!, side: hit, placement: hole.placement, source: outputSize(hole.geometry, info), rect: pairGates[hit] }; return;
        }
        setPairLayer(hit);
        if (!hole) { void choosePairHole(hit); return; }
      }
    }
    if (cropping && e.button === 0) {
      const s = toSource(e.clientX, e.clientY);
      if (!s) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        drag.current = { kind: 'straighten', start: s, g: geometry };
        setStraightenLine({ from: s, to: s });
        return;
      }
      const tol = (12 * size.dpr) / layout.zoom;
      const h = handleAt(geometry, s, layout.native, tol);
      if (h) {
        beginGesture();
        drag.current = { kind: 'crop', handle: h, start: s, g: geometry };
      }
      return;
    }
    const zoomedIn = layout.outSize.width > layout.viewport.width + 1 || layout.outSize.height > layout.viewport.height + 1;
    if (e.button === 1 || tool === 'hand' || (tool === 'select' && zoomedIn)) {
      const cx = (layout.viewport.width / 2 - layout.offset.x) / layout.outSize.width;
      const cy = (layout.viewport.height / 2 - layout.offset.y) / layout.outSize.height;
      drag.current = { kind: 'pan', x: e.clientX, y: e.clientY, cx, cy, zoom: layout.zoom,
        freePan: tool === 'hand' || e.button === 1 || !!view.freePan, pointer: e.pointerId };
      setPanning(true);
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const colour=useColourTarget.getState();if(colour.drag){colour.drag(e.clientY);return;}
    const d = drag.current;
    if (!d || !layout) return;
    if(d.kind==='guide'){const p=toSource(e.clientX,e.clientY);if(p){d.end=p;usePerspectiveTool.setState({draft:[d.start,p]});}}
    else if(d.kind==='mask'){
      const p=toSource(e.clientX,e.clientY);if(!p)return;
      p.x=clamp(p.x,0,1);p.y=clamp(p.y,0,1);const t=useMaskTool.getState();
      if(t.kind==='brush'||t.kind==='objectStroke'){const last=d.points.at(-1)!;if(Math.hypot(p.x-last.x,p.y-last.y)>.001&&d.points.length<8192)d.points.push(p);}
      else d.points=[d.points[0]!,p];
      useMaskTool.setState({draft:[...d.points]});
    } else if (d.kind === 'pair') {
      const point = toSource(e.clientX, e.clientY);
      if (point && pair) setPairPlacement(d.side, () => draggedPlacement(d.placement,
        { x: (point.x - d.start.x) / d.rect.width, y: (point.y - d.start.y) / d.rect.height }, d.source, pairAspect(pair)), true, true);
    } else if (d.kind === 'pan') {
      if (d.pointer !== e.pointerId || (e.clientX === d.x && e.clientY === d.y && view.fit)) return;
      const dx = ((e.clientX - d.x) * size.dpr) / layout.outSize.width;
      const dy = ((e.clientY - d.y) * size.dpr) / layout.outSize.height;
      setView({ fit: false, zoom: d.zoom, freePan: d.freePan, cx: clamp(d.cx - dx, 0, 1), cy: clamp(d.cy - dy, 0, 1) });
    } else if (d.kind === 'straighten') {
      const to = toSource(e.clientX, e.clientY);
      if (to) setStraightenLine({ from: d.start, to });
    } else if (d.kind === 'crop') {
      const s = toSource(e.clientX, e.clientY);
      if (!s) return;
      if (d.handle === 'body') {
        editCanvasCrop(() => moved(d.g, { x: s.x - d.start.x, y: s.y - d.start.y }, layout.native), { coalesce: true });
      } else {
        editCanvasCrop(() => resized(d.g, d.handle, unrotated(d.g, s, layout.native), layout.native), { coalesce: true });
      }
    } else if (d.kind === 'split' && wrap.current) {
      const rect = wrap.current.getBoundingClientRect();
      const px = (e.clientX - rect.left) * size.dpr;
      setComparePosition((px - layout.offset.x) / layout.outSize.width);
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if(useColourTarget.getState().drag){useColourTarget.setState({drag:undefined});return;}
    const d = drag.current;
    if (d?.kind === 'pan') {
      if (d.pointer !== e.pointerId) return;
      setPanning(false);
    }
    if(d?.kind==='guide')finishPerspectiveGuide(d.start,d.end);
    if(d?.kind==='mask')finishMaskStroke(d.points,d.erase);
    if (d?.kind === 'pair') commitPairPlacement();
    if (d?.kind === 'straighten' && layout) {
      const to = toSource(e.clientX, e.clientY);
      // The inverse view map already removed the previous display rotation.
      const angle = to ? straightenAngle(d.start, to, layout.native) : null;
      if (angle !== null) {
        beginGesture();
        editCanvasCrop(() => straightened(d.g, angle, layout.native), { coalesce: true });
      }
    }
    drag.current = null;
    setStraightenLine(null);
  };

  const onWheel = (e: React.WheelEvent) => {
    if (!layout || cropping || !wrap.current) return;
    if (pair && pairPlacing && pairLayer !== 'film' && pairGates) {
      const hole = pair[pairLayer], info = pairInfo?.[pairLayer], point = toSource(e.clientX, e.clientY), r = pairGates[pairLayer];
      if (hole && info?.available) setPairPlacement(pairLayer, (p) => zoomedPlacement(p, Math.exp(-e.deltaY * (e.ctrlKey ? .01 : .0015)),
        point && point.x >= r.x && point.x <= r.x + r.width && point.y >= r.y && point.y <= r.y + r.height
          ? { x: (point.x - r.x) / r.width, y: (point.y - r.y) / r.height } : { x: .5, y: .5 }, outputSize(hole.geometry, info), pairAspect(pair)));
      return;
    }
    const rect = wrap.current.getBoundingClientRect();
    const px = (e.clientX - rect.left) * size.dpr;
    const py = (e.clientY - rect.top) * size.dpr;
    const ou = { x: (px - layout.offset.x) / layout.outSize.width, y: (py - layout.offset.y) / layout.outSize.height };
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    const zoom = clampZoom(layout.zoom * factor, layout.fitZoom);
    const outW = layout.out.width * zoom;
    const outH = layout.out.height * zoom;
    // Keep the output point under the pointer where it is.
    const cx = clamp(ou.x - (px - layout.viewport.width / 2) / outW, 0, 1);
    const cy = clamp(ou.y - (py - layout.viewport.height / 2) / outH, 0, 1);
    setView({ fit: false, zoom, cx, cy });
  };

  // Space held: the original (one draw).
  useEffect(() => {
    let priorOriginal: boolean | undefined;
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !isTyping(e.target)) {
        if (e.target instanceof HTMLElement && e.target.closest('button,[role="button"]')) return;
        e.preventDefault();
        const original = sessionStore.getState().showingOriginal;
        if (settingsStore.getState().spaceCompare === 'hold') priorOriginal = original;
        setOriginal(priorOriginal === undefined ? !original : true);
      }
    };
    const release = () => {
      if (priorOriginal === undefined) return;
      setOriginal(priorOriginal);
      priorOriginal = undefined;
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') release();
    };
    window.addEventListener('blur',release);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('blur',release);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  const cursor = panning ? 'grabbing' : cropping || tool === 'neutral' || tool === 'printNeutral' || tool === 'mask' || tool==='guide' ? 'crosshair' : tool === 'hand' || pairPlacing ? 'grab' : 'default';
  const css = (v: number) => v / size.dpr;
  const textureLimited = maxTextureSize !== null && layout && !view.fit && !cropping && view.zoom >= 1
    && Math.max(layout.out.width, layout.out.height) > maxTextureSize;

  return (
    <div className="canvas-workspace"><div
      ref={wrap}
      className="canvas-wrap"
      style={{ cursor }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => { useColourTarget.setState({drag:undefined});drag.current = null; setPanning(false); useMaskTool.setState({draft:[]}); setStraightenLine(null); }}
      onLostPointerCapture={e => {
        if (drag.current?.kind === 'pan' && drag.current.pointer === e.pointerId) { drag.current = null; setPanning(false); }
      }}
      onWheel={onWheel}
      onContextMenu={(e) => {
        if (!pair || !pairGates || batch) return;
        const point = toSource(e.clientX, e.clientY), r = wrap.current?.getBoundingClientRect();
        const side = point && PAIR_SIDES.find((s) => { const g = pairGates[s]; return point.x >= g.x && point.y >= g.y && point.x <= g.x + g.width && point.y <= g.y + g.height; });
        if (!side || !r) return;
        e.preventDefault(); setPairLayer(side); setPairMenu({ side, x: e.clientX - r.left, y: e.clientY - r.top });
      }}
      data-testid="canvas"
    >
      <canvas ref={canvas} className="canvas-gl" />
      {layout && tool==='guide' && <svg className="crop-overlay" width="100%" height="100%" data-testid="perspective-guides">
        {[perspectiveTool.points,perspectiveTool.draft].map((points,i)=><polyline key={i} fill="none" stroke="var(--accent)" strokeWidth="2" points={points.map(p=>{const q=outputPoint(layout.display,p,layout.native);return `${css(layout.offset.x+q.x*layout.outSize.width)},${css(layout.offset.y+q.y*layout.outSize.height)}`;}).join(' ')} />)}
      </svg>}
      {layout && maskMap && tool==='mask' && <MaskOverlay viewport={layout.viewport} mapping={maskMap} offset={layout.offset} outSize={layout.outSize} dpr={size.dpr} />}
      {layout && maskMap && !showingOriginal && <PointRangeOverlay mapping={maskMap} style={{left:layout.offset.x/size.dpr,top:layout.offset.y/size.dpr,width:layout.outSize.width/size.dpr,height:layout.outSize.height/size.dpr}}/>}
      {pair && pairGates && layout && <svg className="crop-overlay" width="100%" height="100%" data-testid="pair-overlay">
        {PAIR_SIDES.map((side) => {
          const r = pairGates[side], x = css(layout.offset.x + r.x * layout.outSize.width), y = css(layout.offset.y + r.y * layout.outSize.height);
          const width = css(r.width * layout.outSize.width), height = css(r.height * layout.outSize.height);
          return <g key={side}><rect x={x} y={y} width={width} height={height} fill="none" stroke={side === pairLayer ? 'var(--accent)' : 'transparent'} strokeWidth={pairPlacing ? 2 : 1} />
            {!pair[side] && <text x={x + width / 2} y={y + height / 2} fill="var(--text)" fontSize={36} textAnchor="middle">+</text>}</g>;
        })}
      </svg>}
      {pairMenu && pair && <div role="menu" className="menu pair-context" style={{ left: pairMenu.x, top: pairMenu.y }} onPointerDown={(e) => e.stopPropagation()}>
        <button role="menuitem" onClick={() => { void choosePairHole(pairMenu.side); setPairMenu(null); }}>{tz('Replace frame…', '替换照片…')}</button>
        {pair[pairMenu.side] && <>
          <button role="menuitem" onClick={() => { togglePairPlacing(); setPairMenu(null); }}>{tz('Crop this frame', '裁剪这一格')}</button>
          <button role="menuitem" onClick={() => { setPairPlacement(pairMenu.side, () => ({ ...PLACEMENT_DEFAULT }), false); setPairMenu(null); }}>{tz('Reset crop', '重置裁剪')}</button>
          <button role="menuitem" onClick={() => { click(pair[pairMenu.side]!.path); setPairMenu(null); }}>{tz('Open frame alone', '单独打开照片')}</button>
          <button role="menuitem" onClick={() => { void setPairHole(pairMenu.side, null); setPairMenu(null); }}>{tz('Remove frame', '移除照片')}</button>
        </>}
      </div>}
      {glError && <div className="canvas-message">{tz('This display cannot draw the picture (WebGL2): ', '此显示无法绘制画面（WebGL2）：') + glError}</div>}
      {!selection && !glError && <div className="canvas-message canvas-empty" data-testid="canvas-empty">
        <div className="canvas-empty-actions" onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => { if (e.code === 'Space') e.stopPropagation(); }}>
          <button className="btn primary" disabled={batch} onClick={() => void openDialog()} title="Ctrl+O">
            {tz('Open folder…', '打开文件夹…')}
          </button>
          <button className="btn" disabled={batch} onClick={() => void openFilesDialog()} title="Ctrl+Shift+O">
            {tz('Open photographs…', '打开图片…')}
          </button>
        </div>
        <span>{tz('You can also drag photographs or a folder here.', '也可以将图片或文件夹拖到这里。')}</span>
      </div>}
      {layout && cropping && <CropOverlay layout={layout} geometry={geometry} dpr={size.dpr} line={straightenLine} />}
      {layout && comparing && !showingOriginal && !cropping && (
        <div
          className="compare-line"
          style={{ left: css(layout.offset.x + layout.outSize.width * comparePosition), top: Math.max(0, css(layout.offset.y)), height: Math.min(size.height, css(layout.outSize.height)) }}
          onPointerDown={(e) => {
            e.stopPropagation();
            (e.target as Element).setPointerCapture?.(e.pointerId);
            drag.current = { kind: 'split' };
          }}
        >
          <span className="compare-label left">{tz('Before', '之前')}</span>
          <span className="compare-label right">{tz('After', '之后')}</span>
          <span className="compare-handle" />
        </div>
      )}
      <div className="canvas-corner">
        {textureLimited && <span className="caption" data-testid="preview-limit" style={{ maxWidth: 280 }}>
          {tf("Display detail is limited to {{n0}} pixels. Export keeps the chosen resolution.", "当前显示最多 {{n0}} 像素；导出仍使用所选分辨率。", { n0: maxTextureSize })}
        </span>}
      </div>
    </div>
    {selection && <aside className="histogram-drawer" data-open={histogramOpen} style={{ backgroundColor: `rgb(24 25 26 / ${100 - transparency}%)` }}>
      <button type="button" data-testid="histogram-toggle" aria-expanded={histogramOpen} aria-label={tz('RGB histogram','RGB 直方图')} title={tz('RGB histogram','RGB 直方图')} onClick={()=>setHistogramOpen(v=>!v)}><svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16"><path d="M1 2v11h14M2 11l3-5 2 3 3-7 3 8h2" fill="none" stroke="currentColor" strokeWidth="1.3"/></svg><span aria-hidden="true">{histogramOpen?'›':'‹'}</span></button>
      {histogramOpen && <div className="histogram-content">
        <div className="histogram-title">
          <strong>{tz('Histogram', '直方图')}</strong>
          <label title={tz('Background transparency', '背景透明度')}>
            <input type="range" min="0" max="100" step="1" value={transparency}
              aria-label={tz('Histogram background transparency', '直方图背景透明度')}
              onKeyDown={e => { if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(e.key)) e.stopPropagation(); }}
              onChange={e => settingsStore.getState().set('histogramTransparency', e.currentTarget.valueAsNumber)} />
            <output>{transparency}%</output>
          </label>
        </div>
        {histogram && gamutCheck === 'none' && <HistogramOverlay h={histogram} width={250} height={100}/>}
      </div>}
    </aside>}
    </div>
  );
}

export function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'range', 'submit'].includes(type);
  }
  return false;
}

function CropOverlay({ layout, geometry, dpr, line }: { layout: Layout; geometry: Geometry; dpr: number; line: { from: Point; to: Point } | null }) {
  // Both transforms use the same perspective. Work in the corrected plane
  // for the frame, the drawn straighten line and the pointer hit tests.
  const display = { ...layout.display, vertical: 0, horizontal: 0 };
  const stage = { ...geometry, vertical: 0, horizontal: 0 };
  const toView = (p: Point) => {
    const uv = outputPoint(display, p, layout.native);
    return { x: (layout.offset.x + uv.x * layout.outSize.width) / dpr,
      y: (layout.offset.y + uv.y * layout.outSize.height) / dpr };
  };
  const tl = toView(sourcePoint(stage, {x:0, y:0}, layout.native));
  const br = toView(sourcePoint(stage, {x:1, y:1}, layout.native));
  const width = br.x - tl.x, height = br.y - tl.y;
  const at = (x: number, y: number) => ({ x: tl.x + x * width, y: tl.y + y * height });
  const corners = [tl, at(1, 0), br, at(0, 1)];
  const guideName = useSettings(s=>s.cropGuide), corner = useSettings(s=>s.guideCorner);
  const lines = cropGuideLines(guideName, corner, width, height);
  const guide = line ? [toView(line.from), toView(line.to)] as const : null;
  return (
    <svg className="crop-overlay" width="100%" height="100%">
      <polygon points={corners.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke="var(--selection-frame)" strokeWidth={1} />
      <g data-testid="crop-guides" data-guide={guideName} data-corner={corner} stroke="var(--selection-frame)" strokeOpacity={0.65} strokeWidth={0.85} fill="none">
        {lines.map((points,i)=><polyline key={i} points={points.map(p=>{const v=at(p.x,p.y);return v.x+','+v.y;}).join(' ')}/>)}
      </g>
      {CROP_HANDLES.map((h) => {
        const pos = handlePosition(h);
        const p = at(pos.x, pos.y);
        const horiz = pos.y !== 0.5 && !isCorner(h);
        const w = isCorner(h) ? 11 : horiz ? 22 : 4;
        const hh = isCorner(h) ? 11 : horiz ? 4 : 22;
        return <rect key={h} x={p.x - w / 2} y={p.y - hh / 2} width={w} height={hh} fill="var(--selection-frame)" />;
      })}
      {guide && <g data-testid="straighten-line" stroke="var(--accent)" strokeWidth={1.5}>
        <line x1={guide[0].x} y1={guide[0].y} x2={guide[1].x} y2={guide[1].y} />
        {guide.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={3} fill="var(--card)" />)}
      </g>}
    </svg>
  );
}

import { tl } from '../i18n';
import { captureExportFrames, type FrameToExport } from '../export/exporter';
import { sessionStore, flushSave, nextPhotoStocks } from './session';
import { settingsStore } from './settings';
import { libraryStore } from './library';
import { host } from '../host/client';
import { fullDelta } from '@shared/params';
import { decodeWire, isRawPath } from '@shared/whiteBalance';
import type { StockCatalog } from '@shared/stocks';
import { applyLatitudeFit, type LatitudeReply } from '@shared/latitude';
import type { LibraryReply, LightTable } from '@shared/library';
import { platform } from '../platform';

export function tableRenderSnapshot(f: FrameToExport, catalog: StockCatalog): Record<string, unknown> {
  return { source_path: f.path, params: fullDelta(f.params, f.gate, catalog), decode: decodeWire(f.decode, isRawPath(f.path)) ?? undefined,
    adjustments: f.adjustments, geometry: f.geometry, source_geometry: f.sourceGeometry, pair: f.pair,
    scene_placement: f.scenePlacement, scene_placement_side: f.scenePlacementSide, ...(f.noFilm ? { no_film: true } : {}) };
}
export async function tableFrames(table: LightTable, lib: LibraryReply | null = libraryStore.getState().library, cancelled = () => false) {
  await flushSave();
  const s = sessionStore.getState();
  const assets = [...new Set(table.placements.map(p => p.asset))].map(id => {
    if (!lib) return {id, path:id};
    const a = lib.document.assets.find(a => a.id === id);
    if (!a || a.offline) throw new Error(tl("观片台引用的照片无法打开") + ' · ' + (a?.name ?? id));
    return a;
  });
  const frames = await captureExportFrames(assets.map(a => a.path), s.selection ? { path: s.selection, sidecar: s.sidecar, native: s.nativeSize ?? undefined, metadata: s.metadata, pair: s.pair, pairInfo: s.pairInfo ?? undefined } : null,
    s.catalog, s.gate, settingsStore.getState().recalculateEffectsAfterCrop, cancelled, nextPhotoStocks());
  return new Map(assets.map((a, i) => { const prepared = frames[i]; if (!prepared || 'error' in prepared) throw new Error(prepared?.error ?? tl("照片无法准备")); return [a.id, { frame: prepared.frame, render: tableRenderSnapshot(prepared.frame, s.catalog) }]; }));
}
// Use an independent live session. The file export still uses compose_sheet at the requested DPI.
export async function tablePreview(f: FrameToExport, catalog: StockCatalog, signal: AbortSignal) {
  const client = host(), edge = 960;
  const params = {...fullDelta(f.params, f.gate, catalog), preview_long_edge:edge};
  signal.throwIfAborted();
  const opened = f.pair ? await client.openPair(f.path, params, f.pair) :
    await client.open(f.path, params, decodeWire(f.decode, isRawPath(f.path)));
  const id = crypto.randomUUID();
  const cancel = () => { void client.cancel(opened.session, id).catch(() => {}); };
  signal.addEventListener('abort', cancel, {once:true});
  try {
    signal.throwIfAborted();
    if (!f.noFilm && f.scenePlacement) {
      const measure = await client.sceneLatitude(opened.session, f.scenePlacement, {source_geometry:f.sourceGeometry}) as unknown as LatitudeReply;
      const field = (f.scenePlacementSide === 'right') === f.params.placementIsRight ? 'sceneLatitude' : 'sceneLatitudeOther';
      const fit = applyLatitudeFit(f.params[field], measure.fit);
      if (!fit) throw new Error(tl("场景置位无法拟合"));
      await client.setParams(opened.session, fullDelta({...f.params, [field]:fit}, f.gate, catalog));
    }
    signal.throwIfAborted();
    return await client.renderView(opened.session, 'live', {progress_id:id, display:'srgb', long_edge:edge, generation:0,
      adjustments:f.adjustments, geometry:f.geometry, source_geometry:f.sourceGeometry, ...(f.noFilm ? {no_film:true} : {})});
  } finally { signal.removeEventListener('abort', cancel); await client.close(opened.session); }
}
export async function exportTable(table: LightTable, path: string, format: string, dpi: number, signal?:AbortSignal, lib = libraryStore.getState().library) {
  const frozen = structuredClone(table), lease = await platform().workspaceBegin();
  const progressId=crypto.randomUUID();
  const cancel=()=>{void host().cancel('',progressId).catch(()=>{});};
  signal?.addEventListener('abort',cancel,{once:true});
  sessionStore.setState({ batchExporting: true });
  try {
    if(signal?.aborted)throw new Error('Export cancelled');
    const frames = await tableFrames(frozen, lib, () => signal?.aborted === true);
    if(signal?.aborted)throw new Error('Export cancelled');
    return await host().composeSheet({ progress_id:progressId,path, format, dpi, width_mm: frozen.width, height_mm: frozen.height, background: frozen.background,
      items: frozen.placements.map(p => ({ placement: p, render: frames.get(p.asset)!.render })) });
  } finally { signal?.removeEventListener('abort',cancel);sessionStore.setState({ batchExporting: false }); await platform().workspaceEnd(lease); }
}

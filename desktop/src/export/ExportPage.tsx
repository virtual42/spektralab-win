import { tf } from '../i18n';
import { tl } from '../i18n';
import { estimateFileBytes, filmExportRefusal } from './recipes';
// ExportPage.tsx — the export page (`Export/ExportPage.swift`, drawn to
// `reference_layout/Export_Page`): recipes on the left, the frame in the
// middle, the batch (the picked frames) on the right.
//
// The batch freezes settings before its first export and leaves the editor
// on the same photograph. The host opens private frames one at a time.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Checkbox, NumberField, ParameterReset, PillMenu, ScrubSlider, Section, SectionList } from '../controls/controls';
import { t, tz } from '../i18n';
import { platform, baseName } from '../platform';
import { sessionStore, setPages, useSession, select, nextPhotoStocks } from '../state/session';
import { settingsStore } from '../state/settings';
import { host, type ProofReply } from '../host/client';
import { hostMessage } from '../host/messages';
import { Thumb } from '../windows/Filmstrip';
import { GEOMETRY_DEFAULT } from '@shared/geometry';
import { isPairPath } from '@shared/pair';
import { paintOutput } from '../canvas/colorSpace';
import { type ExportRecipe, editRecipe, recipeSummary, DEFAULT_RECIPES, NAME_TOKENS, EXPORT_SPACES, type NameToken, decodeRecipes, extensionOf } from './recipes';
import { captureExportFrames, exportCaptureDate, exportCube, exportFrame, renderProof, hostWrites, outputFor, targetFor, type ExportJob, type ExportOutcome } from './exporter';

const TOKEN_LABEL: Record<NameToken, () => string> = {
  originalName: () => tz('Org. Name', '原文件名'),
  filmStock: () => tz('Film', '胶片'),
  printStock: () => tz('Print', '相纸'),
  date: () => tz('Date', '日期'),
};

export interface ExportProgress {
  done: number;
  total: number;
  /** The active job's fraction and stage, from the host's progress events. */
  fraction: number;
  stage: string | null;
  /** Stopped by the person: the bar is at rest and no stage is under way. */
  stopped?: boolean;
}

const STAGE_LABEL: Record<string, () => string> = {
  render: () => tz('rendering', '渲染中'),
  transform: () => tz('encoding', '编码中'),
  encode: () => tz('encoding', '编码中'),
  done: () => tz('done', '完成'),
};

/** Whole-batch completion in percent: finished frames plus the active one. */
export function progressPercent(p: ExportProgress): number {
  const frames = Math.min(p.total, p.done + (p.stage === 'done' ? 1 : p.fraction));
  return Math.round((100 * frames) / Math.max(1, p.total));
}

export function progressText(p: ExportProgress): string {
  const base = tf("{{n0}} of {{n1}} processed", "已处理 {{n0}} / {{n1}}", { n0: p.done, n1: p.total });
  if (p.stopped) return `${base} · ${tz('stopped', '已停止')}`;
  if (p.done >= p.total || !p.stage) return base;
  return `${base} · ${(STAGE_LABEL[p.stage] ?? (() => p.stage!))()} ${Math.round(p.fraction * 100)}%`;
}

function resultText(outcomes: readonly ExportOutcome[], total: number, stopped: boolean) {
  const counts = {written:0, skipped:0, failed:0, cancelled:0};
  for (const o of outcomes) counts[o.kind]++;
  if (stopped) counts.cancelled = Math.max(counts.cancelled, total-counts.written-counts.skipped-counts.failed);
  const summary = tf('{{written}} written, {{skipped}} skipped, {{failed}} failed, {{cancelled}} cancelled',
    '写入 {{written}} 张，跳过 {{skipped}} 张，失败 {{failed}} 张，取消 {{cancelled}} 张', counts);
  const remaining = total - counts.written - counts.skipped - counts.failed - counts.cancelled;
  return remaining > 0 ? summary + tf(' · {{n}} not started',' · {{n}} 张未开始',{n:remaining}) : summary;
}

export function ExportPage() {
  const open = useSession((s) => s.exportOpen);
  const picked = useSession((s) => s.exportTargets ?? s.picked);
  const selection = useSession((s) => s.selection);
  const batch = useSession((s) => s.batchExporting);
  const catalog = useSession((s) => s.catalog);
  const hello = useSession((s) => s.hello);
  const sidecar = useSession((s) => s.sidecar);
  const { params, geometry } = sidecar;
  const engineSession = useSession((s) => s.engineSession);
  const developing = useSession((s) => s.developing || s.redecoding);
  const display = useSession((s) => s.displaySpace);
  const metadata = useSession((s) => s.metadata);
  const pair = useSession((s) => s.pair);
  const pairInfo = useSession((s) => s.pairInfo);
  const gate = useSession((s) => s.gate);
  const native = useSession((s) => s.nativeSize);
  const saved = useSession((s) => s.savedGeometry);
  const [proofResult, setProofResult] = useState<{ path: string; format: ExportRecipe['format']; noFilm: boolean; image: ProofReply } | null>(null);
  const [proofStatus, setProofStatus] = useState('');
  const [proofBusy, setProofBusy] = useState(false);
  const [proofEdge, setProofEdge] = useState(2048);
  const proofGeneration = useRef(0);
  const lastProof = useRef<{ key:string; image:ProofReply } | null>(null);
  const [recipes, setRecipes] = useState<ExportRecipe[]>(DEFAULT_RECIPES);
  const [recipesReady, setRecipesReady] = useState(false);
  const [savingRecipe, setSavingRecipe] = useState(false);
  const [recipeError, setRecipeError] = useState('');
  const savedRecipes = useRef(recipes);
  const recipeWrites = useRef(Promise.resolve());
  const recipeRevision = useRef(0);
  const [current, setCurrent] = useState(0);
  const [log, setLog] = useState<{ name: string; outcome: ExportOutcome }[]>([]);
  const [result, setResult] = useState<string | null>(null);
  const [pulse, setPulse] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const fallbackDate = useMemo(() => open ? new Date() : undefined, [open]);
  const [viewMode, setViewMode] = useState<'viewer'|'grid'>('viewer');
  const stop = useRef(false);
  const active = useRef<ExportJob | null>(null);
  const proof = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let present = true;
    setRecipesReady(false);
    if (open) void recipeWrites.current.then(async () => {
      try {
        const stored = decodeRecipes(await platform().storeRead('Export', 'recipes.json'));
        if (present) { savedRecipes.current = stored; setRecipes(stored); setRecipeError(''); setRecipesReady(true); }
      } catch (e) {
        if (present) setRecipeError(tz('Could not read export recipes.', '无法读取导出配方。') + ' ' + String(e));
      }
    });
    return () => { present = false; };
  }, [open]);

  // A page opened anew starts clean: the previous batch's bar text and log
  // belong to that batch. (The page cannot be closed while one runs.)
  useEffect(() => {
    if (open && !sessionStore.getState().batchExporting) setProgress(null);
  }, [open]);

  const r = recipes[Math.min(current, recipes.length - 1)] ?? DEFAULT_RECIPES[0]!;
  // These are the recipe fields consumed by renderProof. Names, destination,
  // collision policy and lossless packing cannot change its pixels; JPEG
  // compression is deliberately not simulated by the proof service.
  const proofRecipe = useMemo<ExportRecipe>(() => ({ ...DEFAULT_RECIPES[0]!,
    format: r.format, bitDepth: r.bitDepth, colorSpace: r.colorSpace, longEdge: r.longEdge, sizeMode:r.sizeMode,
  }), [r.format, r.bitDepth, r.colorSpace, r.longEdge,r.sizeMode]);
  const proofNoFilm = proofRecipe.format !== 'di' && sidecar.noFilm === true;
  const bypassRefusal = filmExportRefusal(r, sidecar.noFilm === true) ?? (!proofNoFilm ? null
    : pair || (selection && isPairPath(selection)) || params.filmEdge.pair
      ? tz('Export without film simulation is unavailable for half-frame pairs. Enable film simulation.', '半格拼接不能关闭胶片模拟，请启用胶片模拟后导出。')
      : !gate.noFilm
        ? tz('This engine cannot export without film simulation. Update the engine or enable film simulation.', '此引擎不支持不应用胶片模拟的导出。请更新引擎或启用胶片模拟。')
        : null);
  // A pending recipe may keep the same photograph and film mode's last
  // proof. Neither a new photograph nor a bypass toggle inherits old pixels.
  const proofImage = proofResult?.path === selection && proofResult.noFilm === proofNoFilm ? proofResult.image : null;
  const save = (next: ExportRecipe[]) => {
    if (!recipesReady) return;
    const revision = ++recipeRevision.current;
    setRecipes(next);
    setSavingRecipe(true);
    recipeWrites.current = recipeWrites.current.then(async () => {
      try {
        await platform().storeWrite('Export', 'recipes.json', next);
        savedRecipes.current = next;
        if (revision === recipeRevision.current) setRecipeError('');
      } catch (e) {
        if (revision !== recipeRevision.current) return;
        setRecipes(savedRecipes.current);
        setCurrent(i => Math.min(i, savedRecipes.current.length - 1));
        setRecipeError(tz('Could not save the export recipe.', '导出配方保存失败。') + ' ' + String(e));
      } finally {
        if (revision === recipeRevision.current) setSavingRecipe(false);
      }
    });
  };
  const edit = (patch: Partial<ExportRecipe>) => {
    const next = editRecipe(recipes, current, patch);
    save(next.recipes);
    setCurrent(next.current);
  };

  const dateTaken = exportCaptureDate(metadata, pair ? pairInfo : null);
  const sample = selection ? `${targetFor(r, { path: selection, params, dateTaken }, catalog, fallbackDate).base}.${extensionOf(r)}` : '';

  useLayoutEffect(() => {
    const c = proof.current;
    if (viewMode==='viewer' && c && proofImage) paintOutput(c, proofImage);
  }, [proofImage, open, viewMode]);

  useEffect(() => {
    const pane = proof.current?.parentElement;
    if (!open || !pane || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const edge = Math.max(entry.contentRect.width, entry.contentRect.height) * (window.devicePixelRatio || 1);
      if (edge > 0) setProofEdge(Math.max(1, Math.min(4096, Math.ceil(edge))));
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [open,viewMode]);

  useEffect(() => {
    const generation = ++proofGeneration.current;
    setProofResult((previous) => open && previous?.path === selection && previous.noFilm === proofNoFilm ? previous : null);
    setProofBusy(false);
    if (bypassRefusal) {
      setProofResult(null); setProofStatus(bypassRefusal); return;
    }
    if (!open || viewMode!=='viewer' || !selection || batch || developing || !engineSession) {
      setProofStatus(open && selection ? tz('Waiting for the image…', '正在等待照片…') : '');
      return;
    }
    if (!hello?.methods?.includes('render_proof') || (proofRecipe.format === 'di' && !hello.methods.includes('export_cineon'))) {
      setProofResult(null);
      setProofStatus(proofRecipe.format === 'di'
        ? tz('Digital Intermediate proofing is unavailable.', '数字中间片软打样尚不可用。')
        : tz('Update the engine to use export soft proofing.', '请更新引擎以使用导出软打样。'));
      return;
    }
    let obsolete = false;
    let job: ExportJob | null = null;
    const selected = { path: selection, session: engineSession, sidecar: structuredClone(sidecar), native: native ?? undefined, metadata, pair, pairInfo };
    const recipe = structuredClone(proofRecipe);
    setProofBusy(true);
    setProofStatus('');
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const [item] = await captureExportFrames([selection], selected, catalog, gate,
            settingsStore.getState().recalculateEffectsAfterCrop, () => obsolete, settingsStore.getState());
          if (obsolete || !item) return;
          if ('error' in item) throw new Error(item.error);
          const key=JSON.stringify([engineSession,item.frame,recipe,display,proofEdge,hello.frame_options]);
          const result = lastProof.current?.key===key ? lastProof.current.image : await renderProof(recipe, item.frame, catalog, hello.methods, display ?? 'srgb', proofEdge, generation,
            { frameOptions: hello.frame_options, cancelled: () => obsolete, active: (value) => { job = value; } });
          if (!obsolete && generation === proofGeneration.current && result) {
            lastProof.current={key,image:result};
            setProofResult({ path: selection, format: recipe.format, noFilm: proofNoFilm, image: result });
            setProofBusy(false); setProofStatus('');
          }
        } catch (e) {
          if (!obsolete) { setProofBusy(false); setProofStatus(e instanceof Error ? e.message : String(e)); }
        }
      })();
    }, 200);
    return () => {
      obsolete = true; clearTimeout(timer);
      if (job) void host().cancel(job.session, job.progressId).catch(() => {});
    };
  }, [open, viewMode, selection, batch, developing, engineSession, sidecar, native, metadata, pair, pairInfo, proofRecipe, proofNoFilm, bypassRefusal, hello, catalog, gate, display, proofEdge]);

  if (!open) return null;
  const frames = picked.length ? picked : selection ? [selection] : [];
  const writesEdits = hostWrites(hello?.methods as string[] | undefined);
  const spaceSupported = ['sRGB', 'display-p3', 'prophoto'].includes(r.colorSpace) || !!hello?.export_spaces?.includes(r.colorSpace);
  const selectedTargetRefusal = selection && frames.includes(selection) ? bypassRefusal : null;
  const codecRefusal = (r.hdr || r.format === 'heif') && !hello?.hdr_formats?.includes(r.format)
    ? tz('This engine does not have the codec for this recipe.', '此引擎缺少所选配方的编解码器。') : null;
  const supported = !selectedTargetRefusal && !codecRefusal && (r.format === 'di' ? gate.digitalIntermediate && !!hello?.methods?.includes('export_cineon') : writesEdits && spaceSupported);
  const finishedProof = !proofBusy && !proofStatus && proofResult?.format === r.format ? proofImage?.proof : null;
  const size = finishedProof
    ? { width: finishedProof.file_width, height: finishedProof.file_height }
    : native ? outputFor(r, geometry, native) : null;
  const estimated=size?estimateFileBytes(r,size).map(n=>(n/1024**2).toFixed(1)).join('–'):null;
  const proofMessage = proofBusy
    ? proofImage ? tz('Updating export proof…', '正在更新导出软打样…') : tz('Preparing export proof…', '正在生成导出软打样…')
    : proofStatus;

  const run = async () => {
    if (sessionStore.getState().batchExporting) return;
    // This snapshot includes unsaved edits to the selected photo. No later
    // state read supplies parameters to an already-started batch.
    const state = sessionStore.getState();
    const recipe = structuredClone(r);
    const paths = [...frames];
    const defaults = nextPhotoStocks(), recalculate = settingsStore.getState().recalculateEffectsAfterCrop;
    const methods = state.hello?.methods ? [...state.hello.methods] : undefined;
    const selected = state.selection ? {
      path: state.selection, sidecar: structuredClone(state.sidecar),
      session: !state.developing && !state.redecoding ? state.engineSession ?? undefined : undefined,
      native: state.nativeSize ?? undefined, dateTaken: state.metadata?.datetime_original, metadata: state.metadata,
      pair: state.pair, pairInfo: state.pairInfo,
    } : null;
    stop.current = false;
    setResult(null); setPulse(false); setLog([]);
    setProgress({ done: 0, total: paths.length, fraction: 0, stage: null });
    sessionStore.setState({ batchExporting: true });
    let done = 0;
    let lease: number | null = null;
    const outcomes: ExportOutcome[] = [];
    // The host reports a private job's progress under its progress id
    // (HOST-PROTOCOL.md, Events). Only the active job moves the bar.
    const unsubscribe = host().onEvent((e) => {
      const job = active.current;
      if (!job || e.event !== 'progress' || e.progress_id !== job.progressId) return;
      const fraction = Number(e.fraction);
      setProgress((p) => p && {
        ...p,
        fraction: Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : p.fraction,
        stage: typeof e.stage === 'string' ? e.stage : p.stage,
      });
    });
    try {
      // Keep the native workspace lease between frames as well as during
      // each host call, so an external editor cannot change this batch's inputs.
      lease = await platform().workspaceBegin();
      const prepared = await captureExportFrames(paths, selected, state.catalog, state.gate,
        recalculate, () => stop.current, defaults);
      // Check the frozen state of every target before writing the first HDR file.
      const incompatible = prepared.flatMap(item => {
        const reason = 'frame' in item && recipe.hdr && filmExportRefusal(recipe, item.frame.noFilm);
        return reason ? [{ name: baseName(item.path), outcome: { kind: 'failed' as const, message: reason } }] : [];
      });
      if (incompatible.length) {
        setLog(incompatible);
        outcomes.push(...incompatible.map(item => item.outcome));
      } else {
        const sources = new Set(paths);
        for (const item of prepared) {
          if ('frame' in item && item.frame.pair) {
            for (const hole of [item.frame.pair.left, item.frame.pair.right]) if (hole) sources.add(hole.path);
          }
        }
        const protectedSources = [...sources];
        const nextSuffix = new Map<string, number>();
        for (const item of prepared) {
          if (stop.current) break;
          const outcome: ExportOutcome = 'error' in item ? { kind: 'failed', message: item.error }
            : await exportFrame(recipe, item.frame, state.catalog, methods, {
              protectedSources, nextSuffix, fallbackDate,
              tiffOptions: state.hello?.tiff_options,
              frameOptions: state.hello?.frame_options,
              cancelled: () => stop.current, active: (job) => { active.current = job; },
            });
          platform().log(outcome.kind === 'failed' ? 'error' : 'info', `export ${baseName(item.path)}: ${JSON.stringify(outcome)}`);
          setLog((l) => [...l, { name: baseName(item.path), outcome }]);
          outcomes.push(outcome);
          if (outcome.kind === 'cancelled') break;
          setProgress({ done: ++done, total: paths.length, fraction: 0, stage: null });
        }
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      platform().log('error', `export batch: ${message}`);
      setLog((l) => [...l, { name: tz('Batch', '批量导出'), outcome: { kind: 'failed', message } }]);
      // A batch-level error has no per-file outcome. Its message remains in the summary.
    } finally {
      unsubscribe();
      active.current = null;
      if (lease !== null) await platform().workspaceEnd(lease).catch((e) => platform().log('error', `export lease: ${String(e)}`));
      sessionStore.setState({ batchExporting: false });
      // No stage outlives the batch, whether it finished, failed or was
      // stopped: the bar rests on the frames that were processed.
      setProgress((p) => p && { ...p, fraction: 0, stage: null, ...(stop.current ? { stopped: true } : {}) });
    }
    setResult(resultText(outcomes,paths.length,stop.current));
    setPulse(true);
  };

  const cancel = () => {
    stop.current = true;
    const job = active.current;
    if (job) void host().cancel(job.session, job.progressId).catch((e) => platform().log('error', `export cancel: ${String(e)}`));
  };

  return (
    <div className="export-page" data-testid="export-page">
      <div className="topbar">
        <span style={{ fontWeight: 700, fontSize: 'var(--fs-rail-title)' }}>{t('helpExport')}</span>
        <span className="bar-status" data-testid="export-status">
          {progress && batch ? progressText(progress) : ''}
        </span>
        <span className="pill-menu" style={{ marginRight: 12 }}>
          {tf("{{n0}} image{{n1}}", "{{n0}} 张", { n0: frames.length, n1: frames.length === 1 ? '' : 's' })}
        </span>
        {batch ? (
          <button className="btn" onClick={cancel}>
            {tz('Stop', '停止')}
          </button>
        ) : (
          <>
            <button className="btn" onClick={() => setPages({ exportOpen: false })} style={{ marginRight: 8 }}>
              {tz('Close', '关闭')}
            </button>
            <button className="btn primary" disabled={!frames.length || !supported || !recipesReady || savingRecipe} onClick={() => void run()} data-testid="export-run">
              {tz('Export', '导出')}
            </button>
          </>
        )}
      </div>
      {progress && batch && (
        <div className="export-progress" role="progressbar" aria-label={tz('Export progress', '导出进度')}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent(progress)} data-testid="export-progress">
          <div className="export-progress-fill" style={{ width: `${progressPercent(progress)}%` }} />
        </div>
      )}
      {recipeError && <p role="alert" className="caption">{recipeError}</p>}
      <div className="export-body">
        <aside className="rail left" style={{ pointerEvents: batch ? 'none' : undefined }}>
          <div className="rail-scroll" inert={!recipesReady}><SectionList scope="export">
            <Section
              id="exp-recipes"
              title={tz('Export Formula', '导出配方')}
              menu={[
                { label: tz('Restore the built-in recipes', '恢复内置配方'), onSelect: () => { save(DEFAULT_RECIPES); setCurrent(0); } },
                {
                  label: tz('Export the print as a .cube LUT…', '将相纸导出为 .cube LUT…'),
                  onSelect: () => void exportCube(params.printStock, `${params.printStock}.cube`).catch((e) => platform().message('SpektraLab', String(e), 'error')),
                },
              ]}
            >
              <div className="recipe-list">
                {recipes.map((x, i) => (
                  <div key={x.id} className={'stock-row' + (i === current ? ' selected' : '')} onClick={() => setCurrent(i)}>
                    <span className="name" title={recipeSummary(x)}>{x.name}</span>
                  </div>
                ))}
              </div>
              <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                <button className="icon-btn" title={tz('Add a recipe', '新建配方')} onClick={() => save([...recipes, { ...r, id: 'r' + Date.now(), name: r.name + ' ' + tz('copy', '副本') }])}>
                  +
                </button>
                <button className="icon-btn" title={tz('Remove this recipe', '删除此配方')} disabled={recipes.length <= 1} onClick={() => { save(recipes.filter((_, i) => i !== current)); setCurrent(0); }}>
                  −
                </button>
              </div>
              <div className="row">
                <span className="row-label">{tz('Name', '名称')}</span>
                <input className="unit-field" style={{ flex: 1, textAlign: 'left', padding: '0 6px' }} value={r.name} onChange={(e) => edit({ name: e.target.value })} />
              </div>
            </Section>
            <Section id="exp-location" title={tz('Location', '位置')}>
              <div className="row">
                <span className="row-label">{tz('Folder', '文件夹')}</span>
                <button
                  className="pill-menu fill"
                  title={r.folder.kind === 'fixed' ? r.folder.path : undefined}
                  onClick={async () => {
                    const p = await platform().pickFolder(tz('Export to…', '导出到…'));
                    if (p) edit({ folder: { kind: 'fixed', path: p } });
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.folder.kind === 'fixed' ? r.folder.path : tz('Beside the original', '原图旁')}</span>
                </button>
                {r.folder.kind === 'fixed' && (
                  <button className="icon-btn" title={tz('Beside the original', '原图旁')} onClick={() => edit({ folder: { kind: 'besideOriginal' } })}>
                    ×
                  </button>
                )}
              </div>
              <div className="row">
                <span className="row-label">{tz('Subfolder', '子文件夹')}</span>
                <input className="unit-field" style={{ flex: 1, textAlign: 'left', padding: '0 6px' }} value={r.subfolder} onChange={(e) => edit({ subfolder: e.target.value.replace(/[\\/:]/g, '-') })} />
              </div>
              <PillMenu
                label={tz('Existing File', '已有文件')}
                value={r.existing}
                fill
                options={[
                  { value: 'addSuffix', label: tz('Add a number', '添加后缀') },
                  { value: 'overwrite', label: tz('Overwrite', '覆盖') },
                  { value: 'skip', label: tz('Keep (skip)', '跳过') },
                ]}
                onChange={(v) => edit({ existing: v })}
              />
            </Section>
            <Section id="exp-naming" title={tz('Naming', '命名')}>
              <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
                <span className="row-label">{tz('Format', '格式')}</span>
                {r.naming.order.map((tok, i) => (
                  <button
                    key={tok}
                    className={'chip' + (r.naming.tokens.includes(tok) ? ' on' : '')}
                    title={tz('Click to include; Alt-click to move left', '点击加入；按住 Alt 点击左移')}
                    onClick={(e) => {
                      if (e.altKey && i > 0) {
                        const order = [...r.naming.order];
                        [order[i - 1], order[i]] = [order[i]!, order[i - 1]!];
                        edit({ naming: { ...r.naming, order } });
                        return;
                      }
                      const on = r.naming.tokens.includes(tok) ? r.naming.tokens.filter((x) => x !== tok) : [...r.naming.tokens, tok];
                      if (on.length) edit({ naming: { ...r.naming, tokens: NAME_TOKENS.filter((x) => on.includes(x)) } });
                    }}
                  >
                    {TOKEN_LABEL[tok]()}
                  </button>
                ))}
              </div>
              <div className="row">
                <span className="row-label">{tz('Sample', '示例')}</span>
                <span className="caption" style={{ userSelect: 'text' }} data-testid="export-sample">
                  {sample}
                </span>
              </div>
            </Section>
            <Section id="exp-format" title={tz('Format and Size', '格式与尺寸')}>
              <div className="caption" data-testid="recipe-summary">{recipeSummary(r)}</div>
              <div className="row">
                <span className="row-label">{tz('Format', '格式')}</span>
                <PillMenu
                  value={r.format}
                  options={[
                    { value: 'jpeg', label: 'JPEG' },
                    { value: 'heif', label: 'HEIF', disabled: !hello?.hdr_formats?.includes('heif') },
                    { value: 'png', label: 'PNG' },
                    { value: 'tiff', label: 'TIFF' },
                    { value: 'di', label: tz('Digital Intermediate', '数字中间片'), disabled: !sessionStore.getState().gate.digitalIntermediate },
                  ]}
                  onChange={(v) => edit({ format: v, bitDepth: v === 'jpeg' || v === 'png' || v === 'heif' ? 8 : r.bitDepth, hdr: (v==='jpeg'||v==='heif')&&r.hdr, ...((v==='heif'||r.hdr)&&!['sRGB','display-p3'].includes(r.colorSpace)?{colorSpace:'display-p3' as const}:{}) })}
                />
                <PillMenu
                  value={r.bitDepth}
                  disabled={r.format !== 'tiff'}
                  reason={tz('JPEG and PNG are 8-bit on this host.', '此处 JPEG 与 PNG 为 8 位。')}
                  options={[
                    { value: 8, label: tz('8 bit', '8 位') },
                    { value: 16, label: tz('16 bit', '16 位') },
                  ]}
                  onChange={(v) => edit({ bitDepth: v })}
                />
              </div>
              <PillMenu
                label={tz('Color Space', '色彩空间')}
                value={r.colorSpace}
                fill
                disabled={r.format === 'di'}
                options={r.hdr || r.format==='heif' ? EXPORT_SPACES.filter(x=>x.value==='sRGB'||x.value==='display-p3') : EXPORT_SPACES}
                onChange={(v) => edit({ colorSpace: v })}
              />
              <ScrubSlider label={tz('Quality', '质量')} value={r.quality} range={[10, 100]} zero={92} snap={5} format={(v) => v.toFixed(0)} disabled={r.format !== 'jpeg' && r.format !== 'heif'} onChange={(v) => edit({ quality: Math.round(v) })} />
              {(r.format==='jpeg'||r.format==='heif') && <>
                <Checkbox label={tl("HDR 增益图")} on={!!r.hdr} disabled={!r.hdr && (!hello?.hdr_formats?.includes(r.format) || proofNoFilm)} onChange={hdr=>edit({hdr,...(hdr&&!['sRGB','display-p3'].includes(r.colorSpace)?{colorSpace:'display-p3' as const}:{})})}/>
                {r.hdr&&<><ScrubSlider label={tl("HDR 峰值倍率")} value={r.hdrHeadroom??4} range={[1.1,16]} zero={4} snap={.1} format={v=>`${v.toFixed(1)}×`} onChange={v=>edit({hdrHeadroom:v})}/><div className="caption">{tl("软打样显示 SDR 基础图。兼容查看器可读取 ISO 增益图；与旧 EDR 互斥。")}</div></>}
              </>}
              {(r.format === 'tiff' || r.format === 'di') && <>
                <PillMenu label={tz('Compression', '压缩')} value={r.tiffCompression ?? 'none'}
                  options={[{ value: 'none', label: tz('None', '无压缩') }, { value: 'lzw', label: tz('LZW (lossless)', 'LZW（无损）'), disabled: !hello?.tiff_options?.includes('lzw') }]}
                  onChange={(v) => edit({ tiffCompression: v })} />
                <Checkbox label={tz('Embed preview page', '嵌入预览页')} on={r.format === 'di' || !!r.embedsPreview}
                  disabled={r.format === 'di' || !hello?.tiff_options?.includes('preview-page')}
                  onChange={(v) => edit({ embedsPreview: v })} />
              </>}
              <div className="row">
                <select disabled={r.format === 'di'} aria-label={tz('Output sizing','输出尺寸模式')} value={r.format === 'di' ? 'longEdge' : r.sizeMode??'longEdge'} onChange={e=>edit({sizeMode:e.target.value as ExportRecipe['sizeMode'],longEdge:e.target.value==='megapixels'?12:3000})}>
                  <option value="longEdge">{tz('Long edge','长边')}</option><option value="shortEdge">{tz('Short edge','短边')}</option><option value="megapixels">{tz('Megapixels','百万像素')}</option>
                </select>
                <Checkbox disabled={r.format === 'di'} on={r.format === 'di' || r.longEdge === 0} label={tz('Original size', '原始尺寸')} onChange={(v) => edit({ longEdge: v ? 0 : r.sizeMode==='megapixels'?12:3000 })} />
                <span className="caption">{tz('Original', '原始')}</span>
                {r.format !== 'di' && r.longEdge > 0 && <><ParameterReset label={tz('Output size','输出尺寸')} onReset={()=>edit({longEdge:0})}/><NumberField label={tz('Output size','输出尺寸')} value={r.longEdge} decimals={r.sizeMode==='megapixels'?1:0} onCommit={(v) => edit({ longEdge: r.sizeMode==='megapixels'?Math.min(256,Math.max(.1,v)):Math.min(65536,Math.max(16,Math.round(v))) })} /></>}
                <button className="btn" disabled={r.format === 'di'} onClick={()=>edit({sizeMode:'megapixels',longEdge:12})}>12 MP</button>
                <span className="caption num">{size ? `${size.width} × ${size.height}` : ''}</span>
              </div>
              {estimated&&<p className="caption">{tz('Estimated per file','每张估算')} {estimated} MiB · {r.format === 'di' ? tz('Two shared view LUTs add about 14.1 MiB per output folder.', '每个输出目录另需约 14.1 MiB 存放两份共享 LUT。') : tz('Varies with image content','实际体积取决于画面内容')}</p>}
            </Section>

          </SectionList></div>
          <div className={'export-summary-dock'+(pulse?' pulse':'')} onAnimationEnd={e => {
            if (e.target === e.currentTarget) setPulse(false);
          }}>
            <Section id="exp-summary" title={tz('Summary', '摘要')} trailing={result && <span role="status" data-testid="export-result" title={result}>{result}</span>}>
              {!spaceSupported && <div className="caption">{tz('Update the engine to export this colour space.', '请更新引擎以导出此色彩空间。')}</div>}
              {(selectedTargetRefusal || codecRefusal) && <div className="caption">{selectedTargetRefusal || codecRefusal}</div>}
              <div className="caption">
                {r.format === 'di'
                  ? tz('Cineon log, 16-bit, untagged. Includes crop and rotation; Post-Dev is excluded. A view preview and both view LUTs accompany the file.', 'Cineon 对数、16 位、不嵌入 ICC。保留裁剪和旋转，不包含显影后调整；文件附带视图预览和两个显示 LUT。')
                  : sidecar.noFilm
                  ? tz('The decoded photograph is exported with Post-Dev, crop and output colour conversion. Film simulation, Film Edge and Date Back do not apply.', '导出解码后的照片，保留显影后调整、裁剪和输出色彩转换，不应用胶片模拟、片边和日期后背。')
                  : writesEdits
                  ? tz('The file is the canvas’s frame: crop, rotation and Post-Dev included.', '文件即画布上的画面：包含裁剪、旋转与显影后调整。')
                  : tz('This engine cannot export the complete frame. Update the engine to export.', '此引擎不支持完整画面导出，请更新引擎后再导出。')}
              </div>
              {log.map((l, i) => (
                <div key={i} className="caption mono" style={{ color: l.outcome.kind === 'failed' ? 'var(--hist-r)' : undefined }}>
                  {l.name}: {l.outcome.kind === 'written' ? `→ ${l.outcome.path}` : l.outcome.kind === 'skipped' ? tf("skipped ({{n0}} exists)", "已跳过（{{n0}} 已存在）", { n0: l.outcome.path }) : l.outcome.kind === 'cancelled' ? tz('cancelled', '已取消') : hostMessage(l.outcome.message)}
                </div>
              ))}
              {log.some((l) => l.outcome.kind === 'written') && (
                <button
                  className="btn"
                  onClick={() => {
                    const w = log.find((l) => l.outcome.kind === 'written');
                    if (w && w.outcome.kind === 'written') void platform().reveal(w.outcome.path);
                  }}
                >
                  {tz('Show in folder', '在文件夹中显示')}
                </button>
              )}
            </Section>
          </div>
        </aside>
        <main className="export-proof" style={{ flexDirection: 'column' }}>
          <div className="row" style={{width:'100%',flexShrink:0,justifyContent:'center'}}>
            <button className="btn" aria-pressed={viewMode==='viewer'} onClick={()=>setViewMode('viewer')}>{tz('Viewer','查看器')}</button>
            <button className="btn" aria-pressed={viewMode==='grid'} onClick={()=>setViewMode('grid')}>{tz('Grid','网格')}</button>
            <button className="btn" aria-label={tz('Previous','上一张')} disabled={batch||frames.indexOf(selection??'')<=0} onClick={()=>void select(frames[frames.indexOf(selection??'')-1]!)}>←</button>
            <span className="caption">{selection?baseName(selection):''}</span>
            <button className="btn" aria-label={tz('Next','下一张')} disabled={batch||frames.indexOf(selection??'')>=frames.length-1} onClick={()=>void select(frames[frames.indexOf(selection??'')+1]!)}>→</button>
          </div>
          {viewMode==='grid'&&<div data-testid="export-grid" style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(170px,1fr))',gap:12,width:'100%',overflow:'auto'}}>
            {frames.map(p=><button key={p} className={'export-cell'+(p===selection?' open':'')} disabled={batch} aria-pressed={p===selection} onClick={()=>void select(p)} onDoubleClick={()=>setViewMode('viewer')}>
              <Thumb path={p} geometry={p===selection?geometry:saved[p]??GEOMETRY_DEFAULT} height={160}/><span>{baseName(p)}</span>
            </button>)}
          </div>}
          <canvas ref={proof} data-testid="export-proof" style={{ display: proofImage&&viewMode==='viewer' ? undefined : 'none' }} />
          {proofMessage && <div className="caption" role="status">{proofMessage}</div>}
          {viewMode==='viewer' && proofImage && <div className="caption" data-testid="proof-stats">
            {tz('Export proof', '导出软打样')} · {proofImage.proof.file_width} × {proofImage.proof.file_height} · {proofImage.proof.color_space} · {proofImage.proof.bit_depth} bit<br />
            {proofImage.proof.encoding === 'cineon'
              ? tz('Cineon shown through the supplied DI view LUT; the file retains its untagged log codes.', '使用配套 DI 视图 LUT 显示；文件保留未标记色彩空间的对数码值。')
              : <>{tz('Outside target gamut', '超出目标色域')} {(100 * proofImage.proof.stats.outside_fraction).toFixed(2)}% · {tz('Gamut mapping applied', '色域映射作用')} {(100 * proofImage.proof.stats.moved_fraction).toFixed(2)}% · {tz('Clipped', '夹限')} {(100 * proofImage.proof.stats.clipped_fraction).toFixed(2)}%</>}
            {proofResult?.format === 'jpeg' && <><br />{tz('Before JPEG compression; compression artifacts are not simulated.', '显示 JPEG 压缩前的结果，不模拟压缩伪影。')}</>}
          </div>}
        </main>
        <aside className="export-strip">
          {frames.map((p) => (
            <button key={p} className={'export-cell' + (p === selection ? ' open' : '')} disabled={batch} aria-pressed={p===selection} onClick={()=>void select(p)}>
              {/* The whole photograph, turned, the crop under a mask — as the filmstrip (§7.7). */}
              <Thumb path={p} geometry={p === selection ? geometry : (saved[p] ?? GEOMETRY_DEFAULT)} height={120} />
              <span>{baseName(p)}</span>
            </button>
          ))}
        </aside>
      </div>
    </div>
  );
}

import { tf, tl, tz } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { libraryCall, useLibrary } from '../state/library';
import { exportTable, tableFrames, tablePreview } from '../state/lightTable';
import { outputSize } from '@shared/geometry';
import { imageData } from '../canvas/colorSpace';
import { contactSheet, newPlacement, scattered } from '@shared/lightTable';
import type { LightTable, TablePlacement } from '@shared/library';
import { platform, joinPath, baseName } from '../platform';
import { pauseFullView, sessionStore, useSession } from '../state/session';
import { ParameterReset } from '../controls/controls';
import './library.css';

import { displayCacheKey } from '../state/displayCache';
import { tablePictures } from '../state/encodedPreviews';
const DEFAULT_DPI = 300;
let looseDraft: LightTable | null = null;
const looseFile = 'light-tables.json';

export function LightTablePage() {
  const fromLibrary = useLibrary(s => s.tableFrom === 'library');
  const lib = useLibrary(s => fromLibrary ? s.library : null), selected = useLibrary(s => s.selected);
  const picked = useSession(s => s.picked), files = useSession(s => s.frames), current = useSession(s => s.selection);
  const candidates = lib ? lib.document.assets.filter(a => selected.includes(a.id)).map(a => ({id:a.id, path:a.path})) :
    files.filter(f => picked.length ? picked.includes(f.path) : f.path === current).map(f => ({id:f.path, path:f.path}));
  const libraryError = useLibrary(s => fromLibrary ? s.error : null);
  const [saved, setSaved] = useState<LightTable[]>([]), [loaded,setLoaded] = useState(false);
  const [table, setTable] = useState<LightTable | null>(lib ? lib.document.tables[0] ?? null : looseDraft), [active, setActive] = useState('');
  const layouts = lib?.document.tables ?? saved;
  useEffect(()=>pauseFullView(), []);
  const [images, setImages] = useState<Record<string, string>>({}), [status, setStatus] = useState(''), [busy, setBusy] = useState(false);
  const [dpi, setDpi] = useState(DEFAULT_DPI), [format, setFormat] = useState('tiff16'), [zoom, setZoom] = useState(0), [loupe, setLoupe] = useState(false);
  const exportAbort=useRef<AbortController|null>(null);
  const [cursor, setCursor] = useState({ x: 0, y: 0 });
  const svg = useRef<SVGSVGElement>(null), latest = useRef(table), drag = useRef<{ id: string; x: number; y: number; px: number; py: number } | null>(null);
  const methods = useSession(s => s.hello?.methods ?? []);
  latest.current = table;
  const report = (p: Promise<unknown>) => void p.catch(e => setStatus(String(e)));
  useEffect(() => {
    if (lib) return;
    let keep = true;
    void platform().storeRead('Library', looseFile).then(value => {
      if (keep) { setSaved(Array.isArray(value) ? value : []); setLoaded(true); }
    }).catch(e => { if (keep) setStatus(String(e)); });
    return () => { keep = false; };
  }, [lib]);
  const save = (next: LightTable) => {
    setTable(next);
    if (lib) report(libraryCall('table_save', { path:lib.path, table:next }));
    else looseDraft = next;
  };
  async function persist() {
    if (!table || !loaded) return;
    const next = [table, ...saved.filter(t => t.id !== table.id)];
    await platform().storeWrite('Library', looseFile, next);
    setSaved(next); setStatus(tz('Layout saved', '版式已保存'));
  }
  const assetsKey = JSON.stringify([...new Set(table?.placements.map(p => p.asset))]);
  useEffect(() => {
    if (!table?.placements.length) { setImages({}); return; }
    const stop = new AbortController(), urls: string[] = [], errors: string[] = [];
    setImages({}); setStatus(tl("准备成片预览…"));
    void (async () => {
      for (const asset of new Set(table.placements.map(p => p.asset))) {
        if (stop.signal.aborted) return;
        try {
          const frames = await tableFrames({...table, placements:[table.placements.find(p => p.asset === asset)!]}, lib, () => stop.signal.aborted);
          const {frame,render}=frames.get(asset)!;
          const sources=[frame.path,...[frame.pair?.left?.path,frame.pair?.right?.path].filter((path):path is string=>!!path)];
          const key=await displayCacheKey({kind:'print',sources,configuration:{surface:'table-960-v1',render}});
          if(stop.signal.aborted)return;
          let blob=key?tablePictures.get(key):null;
          if(!blob){
            const reply=await tablePreview(frame,sessionStore.getState().catalog,stop.signal);
            if(stop.signal.aborted)return;
            const canvas=document.createElement('canvas');canvas.width=reply.width;canvas.height=reply.height;
            canvas.getContext('2d')!.putImageData(imageData(reply),0,0);
            blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/png'));
            if(blob&&key&&!stop.signal.aborted)tablePictures.set(key,blob);
          }
          if (blob && !stop.signal.aborted) { const url = URL.createObjectURL(blob); urls.push(url); setImages(old => ({...old, [asset]:url})); }
        } catch(e) { if (!stop.signal.aborted) errors.push((lib?.document.assets.find(a=>a.id===asset)?.name ?? baseName(asset)) + ' · ' + String(e)); }
      }
      if (!stop.signal.aborted) setStatus(errors.length ? errors.join(' / ') : tl("拖动照片移动；下方数值以毫米计。"));
    })();
    return () => { stop.abort(); urls.forEach(URL.revokeObjectURL); };
    // Placement changes reuse the prints. Re-entering refreshes the photo edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetsKey, lib?.path]);
  // The original slot depends on paper size, layout and photograph aspect. Keep
  // the geometry from opening the layout or adding the photograph for this session.
  const initialSlots = useRef(new Map<string, TablePlacement>());
  useEffect(() => {
    for (const slot of table?.placements ?? []) {
      if (!initialSlots.current.has(slot.id)) initialSlots.current.set(slot.id, slot);
    }
  }, [table]);
  const placement = table?.placements.find(p => p.id === active);
  const initialSlot = initialSlots.current.get(active);
  const coordinate = (e: React.PointerEvent) => {
    const m = svg.current?.getScreenCTM(); if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse()); return { x: p.x, y: p.y };
  };
  async function addSelected(create = false) {
    const base = create || !table ? {id:crypto.randomUUID(), name:tl("观片台 {{n0}}", {n0:layouts.length+1}), width:297, height:210, background:'#ffffff', placements:[]} : table;
    if (base.placements.length + candidates.length > 200) throw new Error(tl("单张观片台最多 200 张照片"));
    const drafts = candidates.map((a,i) => newPlacement(a.id, base.width/2+i*4, base.height/2+i*4, 36, 24));
    // Missing/offline photographs retain a place on the layout and report a per-photo preview error.
    const placements = [];
    for (const p of drafts) {
      try {
        const frames = await tableFrames({...base, placements:[p]}, lib), f = frames.get(p.asset)!.frame;
        const {width,height} = outputSize(f.geometry, f.native ?? {width:3,height:2});
        placements.push({...p, width:36*width/Math.max(width,height), height:36*height/Math.max(width,height)});
      } catch { placements.push(p); }
    }
    const next = {...base, placements:[...base.placements,...placements]};
    save(create ? contactSheet(next) : next);
  }
  async function exportFile() {
    if (!table) return;
    const extension = format === 'tiff16' ? 'tif' : format === 'jpeg' ? 'jpg' : 'png';
    const path = await platform().pickSave(tl("导出观片台 / 接触印样"), joinPath(lib ? joinPath(lib.path, 'Output') : joinPath((await platform().appPaths()).appData,'Export'), `${table.name}.${extension}`), extension);
    if (!path) return;
    setBusy(true);exportAbort.current=new AbortController(); setStatus(tl("正在从完整成片生成版面…"));
    try { const written = await exportTable(table, path, format, dpi,exportAbort.current.signal,lib); setStatus(tl("已导出 {{n0}} × {{n1}} 像素", { n0: written.width, n1: written.height })); }
    finally { setBusy(false);exportAbort.current=null; }
  }
  const updatePlacement = (patch: Partial<TablePlacement>) => { if (table) save({ ...table, placements: table.placements.map(p => p.id === active ? { ...p, ...patch } : p) }); };
  const pictures = table?.placements.map(p => <g key={p.id} transform={`translate(${p.x} ${p.y}) rotate(${p.angle})`}>
    {images[p.asset] ? <image href={images[p.asset]} x={-p.width / 2} y={-p.height / 2} width={p.width} height={p.height} preserveAspectRatio="xMidYMid meet" />
      : <rect x={-p.width / 2} y={-p.height / 2} width={p.width} height={p.height} fill="#888" />}
    <rect x={-p.width / 2} y={-p.height / 2} width={p.width} height={p.height} fill="transparent" stroke={p.id === active ? '#b88e3e' : 'none'} strokeWidth="0.5"
      onPointerDown={e => { if (busy) return; e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); setActive(p.id); const point = coordinate(e); drag.current = { id: p.id, x: point.x, y: point.y, px: p.x, py: p.y }; }}
      onPointerMove={e => { if (!drag.current || drag.current.id !== p.id || !latest.current) return; const point = coordinate(e), d = drag.current; setTable({ ...latest.current, placements: latest.current.placements.map(v => v.id === d.id ? { ...v, x: d.px + point.x - d.x, y: d.py + point.y - d.y } : v) }); }}
      onPointerCancel={()=>{const d=drag.current;drag.current=null;if(d&&latest.current)setTable({...latest.current,placements:latest.current.placements.map(p=>p.id===d.id?{...p,x:d.px,y:d.py}:p)});}}
      onLostPointerCapture={()=>{const d=drag.current;drag.current=null;if(d&&latest.current)setTable({...latest.current,placements:latest.current.placements.map(p=>p.id===d.id?{...p,x:d.px,y:d.py}:p)});}}
      onPointerUp={e => { if (!drag.current) return; drag.current = null; e.currentTarget.releasePointerCapture(e.pointerId); if (latest.current) save(latest.current); }} />
  </g>);
  return <div className="library-page light-table-page" data-testid="light-table">
    <div className="library-toolbar"><strong>{tl("观片台")}</strong>{busy&&<button style={{pointerEvents:'auto'}} onClick={()=>exportAbort.current?.abort()}>{tz('Cancel','取消')}</button>}
      <button disabled={busy} onClick={() => save({id:crypto.randomUUID(), name:tl("观片台 {{n0}}",{n0:layouts.length+1}), width:297,height:210,background:'#ffffff',placements:[]})}>{tl("新建版式")}</button>
      <select aria-label={tl("选择观片台")} value={table?.id ?? ''} onChange={e => { const t=layouts.find(v=>v.id===e.target.value); if(t){setTable(t);setActive('');if(!lib)looseDraft=t;} }}>
        <option value="">{tl("选择版式…")}</option>{table&&!layouts.some(t=>t.id===table.id)&&<option value={table.id}>{table.name}</option>}
        {layouts.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select>
      <button data-testid="table-from-selection" disabled={!candidates.length || busy} onClick={() => report(addSelected(true))}>{tf("Create light table from {{n0}} selected","用所选 {{n0}} 张建立观片台",{n0:candidates.length})}</button>
      <button disabled={!table || !candidates.length || busy} onClick={() => report(addSelected())}>{lib ? tl("加入图库所选") : tz('Add filmstrip selection','加入胶片条所选')}</button>
      {!lib && <button disabled={!loaded||!table||busy} onClick={()=>report(persist())}>{tz('Save layout','保存版式')}</button>}
      <button disabled={!table?.placements.length || busy} onClick={() => table && save(contactSheet(table))}>{tl("整理为接触印样")}</button>
      <button disabled={!table?.placements.length || busy} onClick={() => table && save(scattered(table))}>{tl("散布")}</button>
      <select aria-label={tl("观片台缩放")} value={zoom} onChange={e => setZoom(+e.target.value)}><option value={0}>{tl("适合窗口")}</option><option value={.5}>50%</option><option value={1}>100%</option><option value={2}>200%</option><option value={4}>400%</option></select>
      <label><input type="checkbox" checked={loupe} onChange={e => setLoupe(e.target.checked)} />{tl("放大镜")}</label>
    </div>
    {!table ? <div className="library-empty">{tz('Select photographs in the library or filmstrip, or open a saved layout.','在图库或胶片条选择照片即可建立观片台，也可以打开已保存的版式。')}</div> : <>
      <div className="library-filters">
        <label>{tl("名称")}<input aria-label={tl("版式名称")} value={table.name} onChange={e => save({ ...table, name: e.target.value })} /></label>
        <label>{tl("纸张")}<select aria-label={tl("纸张尺寸")} value={`${table.width}x${table.height}`} onChange={e => { const [width, height] = e.target.value.split('x').map(Number); if (width && height) save({ ...table, width, height }); }}><option value="297x210">{tl("A4 横向")}</option><option value="210x297">{tl("A4 纵向")}</option><option value="420x297">{tl("A3 横向")}</option><option value="600x400">600 × 400 mm</option></select></label>
        <label>{tl("背景")}<input aria-label={tl("纸张背景")} type="color" value={table.background} onChange={e => save({ ...table, background: e.target.value })} /></label>
        <select aria-label={tl("版面导出格式")} value={format} onChange={e => setFormat(e.target.value)}><option value="tiff16">{tl("16 位 TIFF")}</option><option value="png">PNG</option><option value="jpeg">JPEG</option></select>
        <span className="inline-parameter"><ParameterReset label={tl("版面 DPI")} disabled={dpi===DEFAULT_DPI} onReset={()=>setDpi(DEFAULT_DPI)}/><label>DPI<input aria-label={tl("版面 DPI")} type="number" min={36} max={1200} value={dpi} onChange={e => setDpi(+e.target.value)} style={{ width: 70 }} /></label></span>
        <button disabled={busy || !table.placements.length || !methods.includes('compose_sheet')} onClick={() => report(exportFile())}>{tl("导出海报 / 接触印样")}</button>
      </div>
      <div className="light-table-stage" onPointerMove={e => setCursor(coordinate(e))}>
        <svg ref={svg} viewBox={`0 0 ${table.width} ${table.height}`} style={zoom ? { width: table.width * 96 / 25.4 * zoom, height: table.height * 96 / 25.4 * zoom, maxWidth: 'none' } : {}} onPointerDown={() => setActive('')}>
          <rect width={table.width} height={table.height} fill={table.background} />{pictures}
        </svg>
        {loupe && <svg className="light-table-loupe" viewBox={`${cursor.x - 12} ${cursor.y - 12} 24 24`}><rect x={0} y={0} width={table.width} height={table.height} fill={table.background} />{pictures}</svg>}
      </div>
      {placement && <div className="library-toolbar"><span>{tl("照片布局 · mm")}</span>{(['x', 'y', 'width', 'height', 'angle'] as const).map(k => {
        const label = {x:tl("横向"), y:tl("纵向"), width:tl("宽"), height:tl("高"), angle:tl("角度")}[k];
        return <span className="inline-parameter" key={k}>
          <ParameterReset label={label} disabled={!initialSlot || initialSlot[k]===placement[k]}
            onReset={()=>{if(initialSlot)updatePlacement({[k]:initialSlot[k]});}}/>
          <label>{label}<input aria-label={tl("照片{{n0}}", { n0: k })} type="number" step="0.1" value={Math.round(placement[k] * 10) / 10}
            onChange={e => updatePlacement({ [k]: +e.target.value })} style={{ width: 75 }} /></label>
        </span>;
      })}
        <button onClick={() => { if (table) save({ ...table, placements: [...table.placements.filter(p => p.id !== active), placement] }); }}>{tl("移到最上层")}</button>
        <button onClick={() => { if (table) save({ ...table, placements: table.placements.filter(p => p.id !== active) }); setActive(''); }}>{tl("移出版面")}</button>
      </div>}
    </>}
    <div className="library-selection" role="status">{status || tl("{{n0}} 张照片", { n0: table?.placements.length ?? 0 })}</div>
    {libraryError && <div className="library-error">{libraryError}</div>}
  </div>;
}

import { tl } from '../i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import { libraryCall, libraryPick, libraryFilter, libraryStore, libraryView, readLibraryMetadata, cancelMetadataRead, useLibrary } from '../state/library';
import { libraryAssets, LABEL_COLORS, LABEL_NAMES, LIBRARY_FILTER, imageExtension, type LibraryAsset, type LibraryNode } from '@shared/library';
import { platform, joinPath, baseName, type FileEntry } from '../platform';
import { flushSave, openLibraryFrame, sessionStore, setPages, useSession } from '../state/session';
import { GEOMETRY_DEFAULT } from '@shared/geometry';
import { Thumb } from './Filmstrip';
import './library.css';

const safely = (work: Promise<unknown>) => void work.catch(e => libraryStore.setState({ error: String(e) }));

export function LibraryPage() {
  const state = useLibrary(s => s), lib = state.library, doc = lib?.document;
  const [form, setForm] = useState<{ op: string; kind: string; parent?: string } | null>(null), [name, setName] = useState('');
  const [imports, setImports] = useState<FileEntry[] | null>(null), [importSelected, setImportSelected] = useState<string[]>([]), [mode, setMode] = useState('reference');
  const [dedupContent, setDedupContent] = useState(false);
  const [captureMode, setCaptureMode] = useState('reference');
  const [keywords, setKeywords] = useState(''), [page, setPage] = useState(0);
  const frames = useSession(s => s.frames), saved = useSession(s => s.savedGeometry);
  const visible = useMemo(() => doc ? libraryAssets(doc, state.filter) : [], [doc, state.filter]);
  const selected = doc?.assets.filter(a => state.selected.includes(a.id)) ?? [];
  useEffect(() => { safely(libraryCall('recent')); }, []);
  useEffect(() => { setPage(0); }, [state.filter]);
  const first = selected[0];
  useEffect(() => { setKeywords(first?.keywords.join(', ') ?? ''); }, [first?.id, first?.keywords]);
  async function collect(paths: string[]) {
    if (!paths.length) return;
    const entries = await platform().expandPaths(paths);
    setImports(entries); setImportSelected(entries.filter(e => !doc?.assets.some(a => a.source.toLowerCase() === e.path.toLowerCase())).map(e => e.path));
  }
  async function create() {
    if (!form || !name.trim()) return;
    if (form.op === 'create') {
      if (/[<>:"/\\|?*]/.test(name) || [...name].some(c => c.charCodeAt(0) < 32) || /[. ]$/.test(name)) throw new Error(tl("名称中包含 Windows 不支持的字符"));
      const parent = await platform().pickFolder(tl("选择新图库的保存位置")); if (!parent) return;
      await libraryCall('create', { path: joinPath(parent, `${name}.${form.kind}`) });
    } else await libraryCall('node_add', { name: name.trim(), kind: form.kind, parent: form.parent ?? null });
    setForm(null); setName(''); safely(libraryCall('recent'));
  }
  async function edit(asset: LibraryAsset) {
    if (!lib || asset.offline) return;
    cancelMetadataRead(); await openLibraryFrame(lib.path, visible, asset.path); libraryView('develop');
  }
  async function exportSelected() {
    if (!lib || !selected.length || selected.some(a=>a.offline) || sessionStore.getState().batchExporting) return;
    cancelMetadataRead();
    // Filtering does not clear the library selection (it is also used to
    // add photos to albums). Export every selected photo, including hidden
    // selections, in visible order followed by the remaining selected files.
    const visibleIds=new Set(visible.map(a=>a.id));
    const files=[...visible,...selected.filter(a=>!visibleIds.has(a.id))];
    const ordered=files.filter(a=>state.selected.includes(a.id));
    if (!ordered.length) return;
    await openLibraryFrame(lib.path,files,ordered[0]!.path);
    if (sessionStore.getState().folder !== lib.path) return;
    sessionStore.setState({picked:ordered.map(a=>a.path),pickAnchor:ordered[0]!.path});
    libraryView('develop'); setPages({exportOpen:true});
  }
  async function patchSelected(patch: Record<string, unknown>) {
    for (const a of selected) await libraryCall('asset_update', { id: a.id, patch });
  }
  async function variant() {
    if (!first) return;
    await flushSave();
    const reply = await libraryCall('variant', { id: first.id, name: tl("{{n0}} · 变体 {{n1}}", { n0: first.name, n1: 1 + (doc?.assets.filter(a => a.variantOf === (first.variantOf ?? first.id)).length ?? 0) }) });
    const added = reply?.document.assets.at(-1);
    if (added) libraryStore.setState({ selected: [added.id] });
  }
  const begin = (op: string, kind: string) => { setName(''); setForm({ op, kind, ...(state.filter.node ? { parent: state.filter.node } : {}) }); };
  const node = doc?.nodes.find(n => n.id === state.filter.node);
  function nodeRows(parent: string | null, depth = 0): React.ReactNode {
    if (!doc || depth > 32) return null;
    return doc.nodes.filter(n => n.parent === parent).map(n => <div key={n.id}>
      <button className={state.filter.node === n.id ? 'active' : ''} style={{ paddingLeft: 10 + 12 * depth }}
        onClick={() => libraryFilter({ node: n.id, folder: '', importId: '', favorite: false })}>
        {n.kind === 'album' ? '▣ ' : n.kind === 'project' ? '▤ ' : '▸ '}{n.name}{n.favorite ? ' ★' : ''}
      </button>{nodeRows(n.id, depth + 1)}
    </div>);
  }
  const favoriteNodes = doc?.nodes.filter(n => n.favorite) ?? [];
  function pickNode(n: LibraryNode) { libraryFilter({ ...LIBRARY_FILTER, node: n.id }); }
  return <div className="library-page" data-testid="library-page" aria-busy={state.busy}>
    <header className="library-toolbar">
      <strong>{doc?.name ?? tl("图库")}</strong>
      <button onClick={() => begin('create', 'spkcatalog')} disabled={state.busy}>{tl("新建目录")}</button>
      <button onClick={() => begin('create', 'spksession')} disabled={state.busy}>{tl("新建会话")}</button>
      <button disabled={state.busy} onClick={() => safely(platform().pickFolder(tl("打开 .spkcatalog / .spksession 文件夹")).then(p => p ? libraryCall('open', { path: p }) : null))}>{tl("打开图库")}</button>
      <select aria-label={tl("最近图库")} value="" onChange={e => safely(libraryCall('open', { path: e.target.value }))}>
        <option value="">{tl("最近图库…")}</option>{state.recent.map(p => <option key={p} value={p}>{baseName(p)}</option>)}
      </select>
      {state.busy && <span role="status">{tl("处理中…")}</span>}
    </header>
    {state.error && <div className="library-error" role="alert">{state.error}<button onClick={() => libraryStore.setState({ error: null })}>{tl("关闭")}</button></div>}
    {form && <form className="library-form" onSubmit={e => { e.preventDefault(); safely(create()); }}>
      <label>{form.op === 'create' ? tl("图库名称") : tl("集合名称")}<input autoFocus value={name} maxLength={80} onChange={e => setName(e.target.value)} /></label>
      <button disabled={state.busy || !name.trim()}>{tl("创建")}</button><button type="button" onClick={() => setForm(null)}>{tl("取消")}</button>
    </form>}
    {!doc ? <div className="library-empty">{tl("创建或打开图库以管理照片、变体、收藏及观片台。照片可按原位置引用，或在导入时复制到图库。")}</div> : <>
      <div className="library-importbar">
        <button disabled={state.busy} onClick={() => safely(platform().pickFiles(tl("选择要导入的照片")).then(collect))}>{tl("导入照片")}</button>
        <button disabled={state.busy} onClick={() => safely(platform().pickFolder(tl("选择导入文件夹")).then(p => collect(p ? [p] : [])))}>{tl("导入文件夹")}</button>
        <button disabled={state.busy || !frames.length} onClick={() => { setImports(frames); setImportSelected(frames.map(f => f.path)); }}>{tl("导入当前列表")}</button>
        <button disabled={state.busy} onClick={() => safely(platform().pickFolder(tl("关联文件夹（只引用原件）")).then(p => p ? libraryCall('folder_add', { folder: p }) : null))}>{tl("关联文件夹")}</button>
        <button disabled={state.busy} onClick={() => safely(libraryCall('sync'))}>{tl("同步来源")}</button>
        <button disabled={state.busy} onClick={() => safely(readLibraryMetadata())}>{tl("读取拍摄信息")}</button>
        <button onClick={cancelMetadataRead}>{tl("停止读取")}</button>
        <select aria-label={tl("Capture One 导入方式")} value={captureMode} onChange={e => setCaptureMode(e.target.value)}><option value="reference">{tl("Capture One：引用原件")}</option><option value="copy">{tl("Capture One：复制原件")}</option></select>
        <button disabled={state.busy} onClick={() => safely(platform().pickFolder(tl("选择 Capture One 目录文件夹")).then(p => p ? libraryCall('capture_one', { source: p, mode: captureMode }) : null))}>{tl("读取 C1 目录")}</button>
        <button disabled={state.busy} onClick={() => safely(platform().pickFolder(tl("选择 Capture One 会话文件夹")).then(p => p ? libraryCall('capture_one_session', { source: p, mode: captureMode }) : null))}>{tl("读取 C1 会话")}</button>
      </div>
      {imports && <div className="library-import-dialog" role="dialog" aria-label={tl("导入照片")}>
        <h3>{tl("选择导入 ·")}{importSelected.length} / {imports.length}</h3>
        <label>{tl("导入方式")}<select value={mode} onChange={e => setMode(e.target.value)}><option value="reference">{tl("引用原位置")}</option><option value="copy">{tl("复制到图库")}</option></select></label>
        <p>{tl("已导入的相同来源会跳过；已有文件不会被覆盖。")}</p>
        <label><input type="checkbox" checked={dedupContent} onChange={e => setDedupContent(e.target.checked)} />{tl("按文件内容查重（读取完整文件）")}</label>
        <div className="library-import-list">{imports.map(e => <label key={e.path}><input type="checkbox" checked={importSelected.includes(e.path)}
          onChange={v => setImportSelected(old => v.target.checked ? [...old, e.path] : old.filter(p => p !== e.path))} />{e.name}</label>)}</div>
        <button onClick={() => setImportSelected(imports.map(e => e.path))}>{tl("全选")}</button><button onClick={() => setImportSelected([])}>{tl("全不选")}</button>
        <button disabled={state.busy || !importSelected.length} onClick={() => safely(libraryCall('import', { files: importSelected, mode, dedupContent }).then(() => { setImports(null); }))}>{tl("开始导入")}</button>
        <button disabled={state.busy} onClick={() => setImports(null)}>{tl("取消")}</button>
      </div>}
      <div className="library-body">
        <nav className="library-tree" aria-label={tl("图库集合")}>
          <button className={!state.filter.node && !state.filter.folder && !state.filter.favorite && !state.filter.importId ? 'active' : ''} onClick={() => libraryFilter({ ...LIBRARY_FILTER })}>{tl("全部照片 ·")}{doc.assets.length}</button>
          <button onClick={() => libraryFilter({ ...LIBRARY_FILTER, favorite: true })}>{tl("★ 收藏照片")}</button>
          <button onClick={() => libraryFilter({ ...LIBRARY_FILTER, offline: true })}>{tl("离线照片")}</button>
          {favoriteNodes.map(n => <button key={n.id} onClick={() => pickNode(n)}>★ {n.name}</button>)}
          <div className="library-small-actions"><button disabled={state.busy} onClick={() => begin('node_add', 'project')}>{tl("+项目")}</button><button disabled={state.busy} onClick={() => begin('node_add', 'group')}>{tl("+分组")}</button><button disabled={state.busy} onClick={() => begin('node_add', 'album')}>{tl("+相册")}</button></div>
          {nodeRows(null)}
          {node && <><button disabled={state.busy} onClick={() => safely(libraryCall('node_update', { id: node.id, favorite: !node.favorite }))}>{node.favorite ? tl("取消集合收藏") : tl("收藏此集合")}</button>
            {node.kind === 'album' && <button disabled={!selected.length || state.busy} onClick={() => safely(libraryCall('node_update', { id: node.id, assets: [...new Set([...node.assets, ...state.selected])] }))}>{tl("将所选加入此相册")}</button>}</>}
          <h4>{tl("来源文件夹")}</h4>{doc.folders.map(f => <button key={f.id} onClick={() => libraryFilter({ ...LIBRARY_FILTER, folder: f.id })}>{f.name}</button>)}
          <h4>{tl("最近导入")}</h4>{doc.imports.slice(-12).reverse().map(i => <button key={i.id} onClick={() => libraryFilter({ ...LIBRARY_FILTER, importId: i.id })}>{i.mode} · {i.count} {tl("张")}</button>)}
          {!!doc.captureOneSources?.length && <h4>{tl("Capture One（只读）")}</h4>}{doc.captureOneSources?.map(c => <button key={c.uuid} disabled={state.busy} onClick={() => safely(libraryCall(c.kind === 'session' ? 'capture_one_session' : 'capture_one', { source: c.source, mode: c.mode }))}>{tl("更新 ·")}{baseName(c.source)}</button>)}
        </nav>
        <section className="library-content">
          <div className="library-filters">
            <input aria-label={tl("搜索照片")} placeholder={tl("名称、关键词、相机或镜头")} value={state.filter.search} onChange={e => libraryFilter({ search: e.target.value })} />
            <select aria-label={tl("最低评级")} value={state.filter.rating} onChange={e => libraryFilter({ rating: +e.target.value })}>{[0, 1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n ? tl("{{n0}} 星及以上", { n0: n }) : tl("所有评级")}</option>)}</select>
            <select aria-label={tl("筛选色标")} value={state.filter.color} onChange={e => libraryFilter({ color: e.target.value as typeof state.filter.color })}><option value="">{tl("所有色标")}</option>{LABEL_COLORS.map((c, i) => <option key={c} value={c}>{tl(LABEL_NAMES[i]!)}</option>)}</select>
            <select aria-label={tl("相机筛选")} value={state.filter.camera} onChange={e => libraryFilter({ camera: e.target.value })}><option value="">{tl("所有相机")}</option>{[...new Set(doc.assets.map(a => a.metadata.model).filter(Boolean))].map(v => <option key={v}>{v}</option>)}</select>
            <select aria-label={tl("镜头筛选")} value={state.filter.lens} onChange={e => libraryFilter({ lens: e.target.value })}><option value="">{tl("所有镜头")}</option>{[...new Set(doc.assets.map(a => a.metadata.lens).filter(Boolean))].map(v => <option key={v}>{v}</option>)}</select>
            <select aria-label={tl("类型筛选")} value={state.filter.type} onChange={e => libraryFilter({ type: e.target.value })}><option value="">{tl("所有类型")}</option>{[...new Set(doc.assets.map(imageExtension))].map(v => <option key={v}>{v}</option>)}</select>
            <input aria-label={tl("起始日期")} type="date" value={state.filter.after} onChange={e => libraryFilter({ after: e.target.value })} /><input aria-label={tl("截止日期")} type="date" value={state.filter.before} onChange={e => libraryFilter({ before: e.target.value })} />
            <select aria-label={tl("排序")} value={state.filter.sort} onChange={e => libraryFilter({ sort: e.target.value as typeof state.filter.sort })}><option value="name">{tl("名称")}</option><option value="rating">{tl("评级")}</option><option value="date">{tl("拍摄日期")}</option><option value="import">{tl("导入顺序")}</option></select>
            <button onClick={() => libraryFilter({ descending: !state.filter.descending })}>{state.filter.descending ? tl("降序 ↓") : tl("升序 ↑")}</button>
          </div>
          <div className="library-selection"><span>{visible.length} {tl("张 · 已选")}{selected.length} {tl("张")}</span><button onClick={() => libraryStore.setState({ selected: visible.map(a => a.id) })}>{tl("全选结果")}</button><button onClick={() => libraryStore.setState({ selected: [] })}>{tl("清除选择")}</button></div>
          <div className="library-grid">{visible.slice(page * 120, page * 120 + 120).map(a => <LibraryCard key={a.id} asset={a} selected={state.selected.includes(a.id)} geometry={saved[a.path] ?? GEOMETRY_DEFAULT}
            onPick={(multi, shift) => libraryPick(visible.map(v => v.id), a.id, multi, shift)}
            onEdit={() => safely(edit(a))} />)}</div>
          <div className="library-pager"><button disabled={page === 0} onClick={() => setPage(p => p - 1)}>{tl("上一页")}</button><span>{page + 1} / {Math.max(1, Math.ceil(visible.length / 120))}</span><button disabled={(page + 1) * 120 >= visible.length} onClick={() => setPage(p => p + 1)}>{tl("下一页")}</button></div>
        </section>
        <aside className="library-inspector">
          <h4>{first?.name ?? tl("选择照片")}</h4>
          <label>{tl("评级")}<select aria-label={tl("评级")} disabled={!selected.length || state.busy} value={first?.rating ?? 0} onChange={e => safely(patchSelected({ rating: +e.target.value }))}>{[0, 1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n} {tl("星")}</option>)}</select></label>
          <label>{tl("色标")}<select aria-label={tl("色标")} disabled={!selected.length || state.busy} value={first?.color ?? 'none'} onChange={e => safely(patchSelected({ color: e.target.value }))}>{LABEL_COLORS.map((c, i) => <option key={c} value={c}>{tl(LABEL_NAMES[i]!)}</option>)}</select></label>
          <label>{tl("关键词")}<input disabled={!selected.length || state.busy} value={keywords} onChange={e => setKeywords(e.target.value)} placeholder={tl("以逗号分隔")} /></label>
          <button disabled={!selected.length || state.busy} onClick={() => safely(patchSelected({ keywords: [...new Set(keywords.split(/[,，]/).map(s => s.trim()).filter(Boolean))] }))}>{tl("保存关键词")}</button>
          <button disabled={!selected.length || state.busy} onClick={() => safely(patchSelected({ favorite: !first?.favorite }))}>{first?.favorite ? tl("取消收藏") : tl("收藏所选")}</button>
          <button disabled={!selected.length || selected.some(a=>a.offline) || state.busy} onClick={() => safely(exportSelected())}>{tl("导出所选")}</button>
          <button disabled={selected.length !== 1 || state.busy || first?.offline} onClick={() => safely(variant())}>{tl("创建独立变体")}</button>
          <button disabled={selected.length !== 1 || first?.offline} onClick={() => first && safely(edit(first))}>{tl("打开编辑")}</button>
          <button disabled={selected.length !== 1 || state.busy} onClick={() => safely(platform().pickFiles(tl("重新关联原件（保留编辑）")).then(p => p[0] && first ? libraryCall('relink', { id: first.id, source: p[0] }) : null))}>{tl("重新关联原件")}</button>
          <button disabled={selected.length !== 1} onClick={() => first && safely(platform().reveal(first.source))}>{tl("定位原件")}</button>
          {first?.variantOf && <p>{tl("变体共用原件，编辑与历史独立。")}</p>}
          <p>{first?.metadata.model}<br />{first?.metadata.lens}<br />{first?.metadata.datetime_original}</p>
          <button disabled={!selected.length || state.busy} onClick={() => safely((async () => { for (const a of selected) await libraryCall('asset_remove', { id: a.id }); libraryStore.setState({ selected: [] }); })())}>{tl("移出图库（保留文件）")}</button>
        </aside>
      </div>
    </>}
  </div>;
}

function LibraryCard({ asset, selected, geometry, onPick, onEdit }: { asset: LibraryAsset; selected: boolean; geometry: typeof GEOMETRY_DEFAULT; onPick(multi: boolean, shift: boolean): void; onEdit(): void }) {
  const ref = useRef<HTMLButtonElement>(null), [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => setVisible(entries.some(e => e.isIntersecting)), { rootMargin: '150px' });
    observer.observe(ref.current); return () => observer.disconnect();
  }, []);
  return <button ref={ref} className={`library-card ${selected ? 'selected' : ''}`} onClick={e => onPick(e.ctrlKey || e.metaKey, e.shiftKey)} onDoubleClick={onEdit} aria-label={asset.name}>
    <div className="library-thumb">{asset.offline ? <span>{tl("原件离线")}</span> : visible && <Thumb path={asset.path} geometry={geometry} height={140} />}</div>
    <span className="library-filename">{asset.name}</span><small><i style={{ background: asset.color === 'none' ? 'transparent' : asset.color }} />{'★'.repeat(asset.rating)}{asset.favorite ? ' ♥' : ''}{asset.variantOf ? ' · V' : ''}</small>
  </button>;
}

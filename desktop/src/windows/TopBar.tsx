import { frameImages } from '../state/frames';
import { tl } from '../i18n';
// TopBar.tsx — the canvas's own bar (`Windows/TopBar.swift`, v4):
// Import, export, editor tools, canvas view, display settings and render status.
// before/after · [zoom %] · zoom out · zoom in · ◨
// Selection is orange, not grey (Capture One's convention).

import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Cursor, Export, Import, Hand, Layers, MenuChevron, OpenFolder, PairFrames, SidebarLeft, SidebarRight, ZoomIn, ZoomOut } from '../controls/icons';
import { OriginalPeekButton } from './OriginalPeekButton';
import { t, tz } from '../i18n';
import { canMakePair, makePair, currentFitZoom, pairComplete, reloadExternalEdits, setCanvasMode, setPages, setTool, retryCurrentRender, sessionStore, useSession, zoomStep, zoomTo, zoomToFit } from '../state/session';
import { forgetRecentFolders, settingsStore, useSettings } from '../state/settings';
import { recentLabel, recentKey } from '../state/recent';
import { importPhotos, openRecent, openDialog } from './actions';
import { baseName } from '../platform';
import type { PreviewGamut } from '../canvas/colorSpace';
import { sourceGeometryFor } from '@shared/filmEdge';
import { libraryView, useLibrary } from '../state/library';

export function TopBar() {
  const libraryMode = useLibrary(s => s.view);
  const leftCollapsed = useSettings((s) => s.leftCollapsed);
  const rightCollapsed = useSettings((s) => s.rightCollapsed);
  const recent = useSettings((s) => s.recentItems);
  const previewGamut = useSettings((s) => s.previewGamut);
  const displaySpace = useSession((s) => s.displaySpace);
  const tool = useSession((s) => s.tool);
  const selection = useSession((s) => s.selection);
  const batchExporting = useSession(s => s.batchExporting);
  const developing = useSession((s) => s.developing);
  const original = useSession((s) => s.showingOriginal);
  const comparing = useSession((s) => s.comparing);
  const filmCanvas = useSession((s) => !!sourceGeometryFor(s.sidecar.params, s.sidecar.geometry, s.gate, s.sidecar.noFilm));
  const pairPlacing = useSession((s) => s.pairPlacing);
  const exportReady = useSession((s) => pairComplete(s));
  const pairReady = useSession(() => canMakePair());
  const missingRecent=useSession(s=>s.missingRecent);
  const status = useSession((s) => s.status);
  const externalConflict = useSession((s) => s.externalEditConflict);
  const view = useSession((s) => s.view);
  const native = useSession((s) => s.nativeSize);
  const hello = useSession((s) => s.hello);
  const zoomLocked = tool === 'crop';
  const fitZoom = useSession((s) => s.fitZoom);
  const pct = Math.round((view.fit ? fitZoom : view.zoom) * 100);
  const displayLabel = displaySpace === 'display-p3' ? 'Display P3' : 'sRGB';
  const previewLabel = previewGamut === 'display-p3' && displaySpace !== 'display-p3' ? 'P3 → sRGB' : displayLabel;
  const previewHelp = tz(
    'Preview gamut only. Internal working space: ProPhoto RGB. Export uses its own recipe. Display P3 requires browser support; visible colours depend on the display. Unsupported previews use sRGB.',
    '仅切换窗口预览色域。内部工作空间：ProPhoto RGB。导出色域由导出预设决定。Display P3 需要浏览器支持，可见色域取决于显示器；不支持时回退为 sRGB。',
  );
  const badge=useSession(s=>s.badge), issue=useSession(s=>s.renderIssue), error=useSession(s=>s.lastError);
  const camera=useSession(()=>!frameImages.print && !!frameImages.original);
  const cachedPrint=useSession(()=>!!frameImages.print?.fromCache);
  const redecoding=useSession(s=>s.redecoding), hold=useSession(s=>s.previewHold);
  const detailStatus=useSession(s=>s.detailStatus);
  const hasPrint=useSession(s=>!!frameImages.print && !s.redecoding);
  const backgroundPaused=useSession(s=>s.backgroundRefinementPaused);
  const processing = detailStatus==='loading' ? tz('Loading native detail…','正在加载原尺寸细节…') :
    detailStatus==='failed' ? tz('Native detail unavailable · preview retained','原尺寸细节暂不可用 · 已保留预览') :
    detailStatus==='ready' ? tz('Native detail ready','原尺寸细节已就绪') : tool==='crop' ? tz('Framing preview','取景预览') : hold ? tz('Temporary preview','临时预览') :
    badge==='full' && !redecoding ? tz('Print ready','成片就绪') :
    developing || redecoding || !badge ? tz('Processing…','正在处理…') : backgroundPaused ? tz('Refinement paused','细化已暂停') : tz('Refining preview…','正在细化预览…');
  const recovery = issue==='decode' ? tz('Input decode failed · showing the last preview','输入解码失败 · 保留上次预览') : issue==='full' ? tz('Film preview · full resolution unavailable','胶片预览 · 全尺寸暂不可用') :
    issue==='previous' ? tz('Showing the last successful preview','显示上一次成功的预览') :
    issue==='uncropped' ? tz('Uncropped film preview · check the crop','未裁剪的胶片预览 · 请检查裁剪') : tz('Film preview unavailable','胶片预览暂不可用');
  const info = selection
    ? [baseName(selection), native ? `${native.width}×${native.height}` : ''].filter(Boolean).join(' · ')
    : '';
  const tier = badge === 'full' ? 'full' : 'preview';
  const showOpeningStatus = !selection || !developing || !status.includes(baseName(selection));
  const quality = tier==='full' ? tz('Full-quality print','全质量成片') : tz('Preview resolution','预览分辨率');
  const renderDetail = [badge && quality, cachedPrint && tz('Loaded from print cache','已使用成片缓存')].filter(Boolean).join(' · ');
  return (
    <div className="topbar editor-topbar" data-testid="topbar">
      <div className="topbar-controls">
        <nav className="topbar-group workspace-nav" aria-label={tz('Workspace', '工作区')}>
          <button className={`toolbar-btn ${libraryMode === 'library' ? 'active' : ''}`} onClick={() => libraryView('library')}>{tl("图库")}</button>
          <button className={`toolbar-btn ${libraryMode === 'develop' ? 'active' : ''}`} onClick={() => libraryView('develop')}>{tl("编辑")}</button>
          <button className={`toolbar-btn ${libraryMode === 'table' ? 'active' : ''}`} title={tz('Compare prints, arrange photographs and export contact sheets', '多图对照、排版与导出接触印样')} onClick={() => libraryView('table')}>{tl("观片台")}</button>
        </nav>
        <div className="topbar-group toolbar-section">
          <button className="icon-btn" title={leftCollapsed ? t('helpDevelopRailShow') : t('helpDevelopRailHide')} onClick={() => settingsStore.getState().set('leftCollapsed', !leftCollapsed)}>
            <SidebarLeft />
          </button>
          <button className="icon-btn" title={t('helpOpen') + ' (Ctrl+O)'} onClick={() => void openDialog()} data-testid="open-button">
            <OpenFolder />
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button className="icon-btn dim recent-button" title={tz('Open Recent', '最近打开')} aria-label={tz('Open Recent', '最近打开')} data-testid="recent-button"><MenuChevron/></button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" sideOffset={4} align="start" data-testid="recent-menu">
                {recent.length === 0 && <div className="menu-label">{tz('No recent items', '没有最近打开的项目或照片')}</div>}
                {recent.map((item) => (
                  <DropdownMenu.Item key={recentKey(item)} className="menu-item" title={recentLabel(item,true)} onSelect={() => void openRecent(item)}>
                    {recentLabel(item)}
                  </DropdownMenu.Item>
                ))}
                {recent.length > 0 && <>
                  <div className="menu-sep" />
                  <DropdownMenu.Item className="menu-item" onSelect={forgetRecentFolders}>{tz('Clear Menu', '清除列表')}</DropdownMenu.Item>
                </>}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <button className="icon-btn" title={tz('Import photographs into this queue', '导入照片到当前队列')} aria-label={tz('Import photographs', '导入照片')} disabled={batchExporting} onClick={() => void importPhotos()} data-testid="import-button">
            <Import />
          </button>
          <button className="icon-btn" title={t('helpExport') + ' (Ctrl+E)'} disabled={!selection || !exportReady} onClick={() => setPages({ exportOpen: true })} data-testid="export-button">
            <Export />
          </button>
        </div>
        <div className="topbar-group toolbar-section">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><button className="toolbar-menu" data-testid="compose-button" disabled={!pairReady}>{tz('Compose','合成')}<MenuChevron/></button></DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content className="menu compose-menu" align="start" sideOffset={4}>
          <DropdownMenu.Item className="menu-item" onSelect={()=>void makePair(false,true)} title={tl("在胶片前叠加两张照片的线性光")}><Layers/>{tl("双重曝光")}</DropdownMenu.Item>
          <DropdownMenu.Item className="menu-item" onSelect={() => void makePair()} title={tz(
            'Combine photos into a half-frame pair (Ctrl+J). Uses the first two selected photos in strip order; with one photo, add the second later. Source files stay unchanged.',
            '将照片拼成双图半格画面（Ctrl+J）。按胶片条顺序使用前两张已选照片；仅选一张时，可稍后添加第二张。原始文件不会修改。',
          )} data-testid="make-pair"><PairFrames/>{tz('Pair photos', '双图拼接')}</DropdownMenu.Item>
            </DropdownMenu.Content></DropdownMenu.Portal>
          </DropdownMenu.Root>
          <button className={'icon-btn ' + (tool === 'select' ? 'active' : 'dim')} title={t('helpSelect') + ' (V)'} onClick={() => setTool('select')}>
            <Cursor />
          </button>
          <button className={'icon-btn ' + (tool === 'hand' ? 'active' : 'dim')} title={tz('Hand · drag to pan (H)', '抓手 · 拖动平移（H）')}
            aria-label={tz('Hand tool', '抓手工具')} aria-pressed={tool==='hand'} disabled={!selection || libraryMode!=='develop'}
            onClick={() => setTool('hand')} data-testid="hand-tool">
            <Hand />
          </button>
        </div>
        <div className="topbar-group view-modes" role="group" aria-label={tz('Canvas view', '画布显示')} data-testid="view-modes">
          <button aria-pressed={!original && !comparing} disabled={!selection} onClick={() => setCanvasMode('print')}>{tz('Print', '成片')}</button>
          <button aria-pressed={original} disabled={!selection || filmCanvas} onClick={() => setCanvasMode('original')} title={filmCanvas ? tz('Use Framing to view the source with Film Edge or Date Back.', '使用取景功能查看带片边或日期后背的原始画面。') : tz('Show the current decode, before film simulation (hold Space).', '显示当前解码、未经胶片模拟的画面（按住空格键）。')}>
            {t('actionOriginal')}
          </button>
          <button aria-pressed={!original && comparing} disabled={!selection || filmCanvas} onClick={() => setCanvasMode('split')} title={filmCanvas ? tz('Before/after is unavailable on the film canvas.', '胶片画布暂不支持前后对照。') : t('helpBeforeAfter') + ' (Y)'}>{tz('Split', '分屏')}</button>
        </div>
        <div className="topbar-group topbar-display-group">
          <OriginalPeekButton disabled={libraryMode!=='develop' || !hasPrint || !hello?.methods?.includes('render_source') ||
            original || comparing || filmCanvas || pairPlacing || tool==='crop'}/>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button className="zoom-pill" title={previewHelp}
                aria-label={tz('Preview gamut', '预览色域')} data-testid="preview-gamut">{previewLabel}<MenuChevron/></button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" sideOffset={4}>
                {(['auto', 'srgb', 'display-p3'] as PreviewGamut[]).map((gamut) => (
                  <DropdownMenu.Item key={gamut} className="menu-item" onSelect={() => settingsStore.getState().set('previewGamut', gamut)}>
                    <span className="check">{previewGamut === gamut ? '✓' : ''}</span>
                    {gamut === 'auto' ? tz('Automatic', '自动') : gamut === 'srgb' ? 'sRGB' : 'Display P3'}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <span className="topbar-divider" aria-hidden="true"/>
          <button className="icon-btn" disabled={zoomLocked || !selection} title={t('helpZoomOut') + ' (Ctrl+−)'} onClick={() => zoomStep(-1, currentFitZoom)}>
            <ZoomOut />
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild disabled={zoomLocked}>
              <button className="zoom-pill" title={view.fit ? tz('Fitted to the window (,)', '适合窗口（,）') : tz('Zoom', '缩放')} data-testid="zoom-pill">
                {selection ? `${pct}\u00a0%` : '—'}
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="menu" sideOffset={4}>
                <DropdownMenu.Item className="menu-item" onSelect={zoomToFit}>
                  <span className="check">{view.fit ? '✓' : ''}</span>
                  {t('helpFit')}
                </DropdownMenu.Item>
                {[0.25, 0.5, 1, 2, 4].map((f) => (
                  <DropdownMenu.Item key={f} className="menu-item" onSelect={() => zoomTo(f)}>
                    <span className="check">{!view.fit && view.zoom === f ? '✓' : ''}</span>
                    {f * 100} %
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <button className="icon-btn" disabled={zoomLocked || !selection} title={t('helpZoomIn') + ' (Ctrl++)'} onClick={() => zoomStep(1, currentFitZoom)}>
            <ZoomIn />
          </button>
          <button className="icon-btn" title={rightCollapsed ? t('helpEditRailShow') : t('helpEditRailHide')} onClick={() => settingsStore.getState().set('rightCollapsed', !rightCollapsed)}>
            <SidebarRight />
          </button>
        </div>
      </div>
      <div className="topbar-info">
        <span className="bar-status" data-testid="status" title={[info,status].filter(Boolean).join(' · ')}>{[info,showOpeningStatus && status].filter(Boolean).join(' · ')}</span>
        {selection && libraryMode==='develop' && tool !== 'neutral' && <span className="render-status" role="status" title={renderDetail || undefined} data-testid="render-status">
          {camera && <span data-testid="camera-preview-badge">{developing ? tz('Camera preview · loading film effect','原图预览 · 正在加载胶片效果') : error ? tz('Camera preview · film effect failed to load','原图预览 · 胶片效果加载失败') : tz('Camera preview','原图预览')}</span>}
          {issue ? <><span>{recovery}</span><button type="button" onClick={retryCurrentRender}>{tz('Retry rendering','重试渲染')}</button></> :
            !camera && <>{error && !badge && !developing ? <>{tz('Processing failed','处理失败')}<button type="button" onClick={retryCurrentRender}>{tz('Retry rendering','重试渲染')}</button></> : processing}
              {badge && <span className="render-quality" aria-label={renderDetail} data-testid="tier-badge">{tier}</span>}</>}
        </span>}
        {!!missingRecent?.length && <button type="button" className="pill-menu recent-missing" onClick={()=>sessionStore.setState({missingRecent:undefined})} title={missingRecent.join('、')}>{tz('Missing','未找到')} · {missingRecent.join('、')} ×</button>}
        {externalConflict && <button className="pill-menu" data-testid="reload-external" onClick={() => void reloadExternalEdits()}>
          {tz('Reload external edits…', '重新加载外部编辑…')}
        </button>}
      </div>
    </div>
  );
}

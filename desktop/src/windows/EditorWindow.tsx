import { Activity, useEffect } from 'react';
import { AutomaticUpdateCheck } from './AutomaticUpdateCheck';
// EditorWindow.tsx — three regions and a filmstrip (ARCHITECTURE §7.1):
// Film and Print (left) | top bar + canvas + filmstrip | Parameters (right).

import { Canvas } from '../canvas/Canvas';
import { LeftRail } from '../panels/LeftRail';
import { RightRail } from '../panels/RightRail';
import { useSettings } from '../state/settings';
import { watchBatchLoading } from '../state/batchLoading';
import { importPreviews, useSession } from '../state/session';
import { PreviewBuildStatus } from './PreviewBuildStatus';
import { Filmstrip } from './Filmstrip';
import { TopBar } from './TopBar';
import { AboutDialog, HostFailure, SettingsDialog } from './Dialogs';
import { ExportPage } from '../export/ExportPage';
import { PanelResize } from '../controls/PanelResize';
import { FolderImportDialog } from './FolderImportDialog';
import { LibraryPage } from './LibraryPage';
import { LightTablePage } from './LightTablePage';
import { useLibrary } from '../state/library';

export function EditorWindow() {
  useEffect(watchBatchLoading, []);
  const theme=useSettings(s=>s.theme);
  useEffect(()=>{const media=matchMedia('(prefers-color-scheme: light)');const update=()=>{document.documentElement.dataset.theme=theme==='system'?(media.matches?'light':'dark'):theme;};update();media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[theme]);
  const left = useSettings((s) => s.leftCollapsed);
  const right = useSettings((s) => s.rightCollapsed);
  const strip = useSettings((s) => s.filmstripCollapsed);
  const batch = useSession((s) => s.batchExporting);
  const view = useLibrary(s => s.view);
  const browsing = view !== 'develop';
  return (
    <>
      <AutomaticUpdateCheck />
      <div
        className="editor"
        style={{ ['--left-col' as string]: left || browsing ? '0px' : 'var(--left-width)', ['--right-col' as string]: right || browsing ? '0px' : 'var(--right-width)', pointerEvents: batch ? 'none' : undefined }}
        data-testid="editor"
      >
        <div className="rail-slot"><Activity mode={left || browsing ? 'hidden' : 'visible'}><LeftRail/></Activity></div>
        <main className="centre" style={{ position: 'relative' }}>
          {!left && !browsing && <PanelResize side="left" />}
          {!right && !browsing && <PanelResize side="right" />}
          <TopBar />
          {view === 'table' ? <LightTablePage /> : browsing ? <LibraryPage /> : <Canvas />}
          {!strip && !browsing && <Filmstrip />}
          {!browsing && <footer className={strip ? 'filmstrip-footer folded' : 'filmstrip-footer'}><PreviewBuildStatus queue={importPreviews} /></footer>}
          <HostFailure />
        </main>
        <div className="rail-slot"><Activity mode={right || browsing ? 'hidden' : 'visible'}><RightRail/></Activity></div>
      </div>
      <SettingsDialog />
      <FolderImportDialog />
      <AboutDialog />
      <ExportPage />
    </>
  );
}

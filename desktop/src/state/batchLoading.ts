import type { PreviewWorkload } from '@shared/protocol';
import { host } from '../host/client';
import { inTauri } from '../host/transport';
import { platform } from '../platform';
import { settingsStore } from './settings';
import { importPreviews, sessionStore, setBackgroundRefinementPaused, setOriginalPeek } from './session';
import { thumbs } from './thumbs';

/** Window focus and roll size change pacing, never the stored preference or the film recipe. */
export function watchBatchLoading(): () => void {
  let focused = document.hasFocus();
  let nativeActive: boolean | undefined;
  const nativeListeners: Array<() => void> = [];
  let sentMode: PreviewWorkload | undefined;
  let sentHello: unknown;
  let disposed = false, sending = false;
  function apply() {
    if (disposed) return;
    const { hostState, frames } = sessionStore.getState();
    const mode = settingsStore.getState().batchLoading;
    const foreground = focused && nativeActive !== false && !document.hidden;
    if (!foreground) setOriginalPeek(false);
    const paused = mode === 'low' && !foreground;
    const gap = mode === 'full' ? 0 : mode === 'low' ? 180 : foreground ? 65 : 280;
    importPreviews.setWorkload(gap, mode === 'low', paused);
    thumbs.setWorkload(mode === 'full' || (mode === 'balanced' && foreground) ? 2 : 1, gap, paused);
    setBackgroundRefinementPaused(paused);
    // Keep an isolated foreground photo fast. On a background window the
    // balanced profile also gives other apps the low native CPU/GPU budget.
    const nativeMode = mode === 'balanced' ? (!foreground ? 'low' : frames.length > 1 ? 'balanced' : 'full') : mode;
    if (sending || hostState.phase !== 'ready' || !hostState.hello.methods?.includes('set_preview_workload') ||
      (sentHello === hostState.hello && sentMode === nativeMode)) return;
    sentHello = hostState.hello;
    sentMode = nativeMode;
    sending = true;
    void host().setPreviewWorkload(nativeMode).catch(e => platform().log('warn', 'Preview workload: ' + String(e)))
      .finally(() => { sending = false; apply(); });
  }
  const onFocus = () => { focused = true; apply(); };
  const onBlur = () => { focused = false; apply(); };
  const unsubscribeSettings = settingsStore.subscribe((next, prev) => {
    if (next.batchLoading !== prev.batchLoading) apply();
  });
  const unsubscribeSession = sessionStore.subscribe((next, prev) => {
    if (next.hostState !== prev.hostState || (next.frames.length > 1) !== (prev.frames.length > 1)) apply();
  });
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', apply);
  // WebView2 can keep both DOM focus and visibility while its HWND is minimized.
  if (inTauri()) void (async () => {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    if (disposed) return;
    const win = getCurrentWindow();
    let revision = 0;
    const readActivity = async () => {
      const request = ++revision;
      const [active, minimized] = await Promise.all([win.isFocused(), win.isMinimized()]);
      if (disposed || request !== revision) return;
      nativeActive = active && !minimized;
      if (nativeActive) focused = true;
      apply();
    };
    const keep = (remove: () => void) => { if (disposed) remove(); else nativeListeners.push(remove); };
    await Promise.all([
      win.onFocusChanged(({payload}) => {
        ++revision;
        nativeActive = payload;
        if (payload) focused = true;
        apply();
      }).then(keep),
      win.onResized(() => { void readActivity().catch(() => {}); }).then(keep),
    ]);
    if (!disposed) await readActivity();
  })().catch(e => platform().log('warn','Window activity: '+String(e)));
  apply();
  return () => {
    disposed = true;
    nativeListeners.forEach(remove => remove());
    unsubscribeSettings(); unsubscribeSession();
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('visibilitychange', apply);
  };
}

// Dialogs.tsx — Settings (`Windows/SettingsWindow.swift`, the pages this port
// carries), About (licences: CC BY-SA requires the attribution be visible),
// and the engine-failure dialog.

import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
import { PillMenu, ToggleRow } from '../controls/controls';
import { t, tl, tz } from '../i18n';
import { hostMessage } from '../host/messages';
import { host } from '../host/client';
import { platform, type AppPaths } from '../platform';
import { recomputeFilmFormat, requestPrint, setPages, setTool, useSession, sessionStore } from '../state/session';
import { INTERFACE_SCALES, PREVIEW_EDGES, settingsStore, useSettings, SETTINGS_DEFAULT } from '../state/settings';
import { featureGate } from '@shared/params';
import { AgentsSettings, MemorySettings, UpdateSettings } from './SettingsPages';
import { diagnosticReport } from './diagnosticReport';
import { DiagnosticSettings } from './DiagnosticSettings';
import { NewPhotoDefaultsSettings } from './NewPhotoDefaultsSettings';

function Frame({ open, onClose, title, children, actions, testId }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; actions?: React.ReactNode; testId?: string }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" data-testid={testId} aria-describedby={undefined}>
          <Dialog.Title asChild>
            <h2>{title}</h2>
          </Dialog.Title>
          {children}
          <div className="dialog-actions">
            {actions}
            <Dialog.Close asChild>
              <button className="btn primary">{tz('Done', '完成')}</button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function SettingsDialog() {
  const open = useSession((s) => s.settingsOpen);
  const page = useSettings((s) => s.settingsPage);
  const st = useSettings((s) => s);
  const hello = useSession((s) => s.hello);
  const hostState = useSession((s) => s.hostState);
  const gate = useSessionGate();
  const [paths, setPaths] = useState<AppPaths | null>(null);
  const [diag, setDiag] = useState<string>('');
  const [diagnosticPaths, setDiagnosticPaths] = useState(false);
  const [diagnosticNotice, setDiagnosticNotice] = useState('');
  useEffect(() => {
    if (open) {
      void platform().appPaths().then(setPaths);
      void host()
        .diagnostics()
        .then((d) => setDiag(JSON.stringify(d, null, 1)))
        .catch(() => {});
    }
  }, [open, page]);
  const set = settingsStore.getState().set;
  return (
    <Frame open={open} onClose={() => setPages({ settingsOpen: false })} title={tz('Settings', '设置')} testId="settings">
      <div className="tabs">
        {(['general', 'rendering', 'memory', 'diagnostics', 'agents'] as const).map((p) => (
          <button key={p} className={page === p ? 'on' : ''} onClick={() => set('settingsPage', p)}>
            {p === 'general' ? t('setTabGeneral') : p === 'rendering' ? t('setTabRendering') : p === 'memory' ? tz('Performance', '性能') : p === 'agents' ? tz('Agents', '智能体') : t('setTabDiagnostics')}
          </button>
        ))}
      </div>
      <div className="dialog-body rail right" style={{ background: 'transparent' }}>
        {page === 'general' && (
          <>
            <div className="settings-group">
              <h3>{t('setLanguage')}</h3>
              <PillMenu
                label={t('setLanguage')}
                value={st.language}
                options={[
                  { value: 'system', label: t('languageFollowSystem') },
                  { value: 'english', label: 'English' },
                  { value: 'simplifiedChinese', label: '简体中文 (zh-Hans)' },
                  { value: 'traditionalChinese', label: '繁體中文 (zh-Hant)' },
                  { value: 'japanese', label: '日本語 (ja)' },
                ]}
                onChange={(v) => set('language', v)}
                testId="language"
              />
              <div className="caption">{t('setLanguageCaption')}</div>
            </div>
            <div className="settings-group">
              <h3>{t('setInterface')}</h3>
              <PillMenu label={tz('Theme','界面主题')} value={st.theme} options={[{value:'dark',label:tz('Dark','深色')},{value:'light',label:tz('Light','浅色')},{value:'system',label:tz('System','跟随系统')}]} onChange={v=>set('theme',v)}/>
              <PillMenu label={tz('Canvas','画布背景')} value={st.canvasBackground} options={[{value:0,label:tz('Black','黑色')},{value:0x5f/255,label:tz('Gray','灰色')},{value:.75,label:tz('Light gray','浅灰色')},{value:1,label:tz('White','白色')}]} onChange={v=>set('canvasBackground',v)}/>
              <PillMenu label={tz('Space to compare','空格查看原图')} value={st.spaceCompare} options={[{value:'hold',label:tz('Hold','按住')},{value:'toggle',label:tz('Toggle','切换')}]} onChange={v=>set('spaceCompare',v)}/>
              <PillMenu label={t('setScale')} value={st.interfaceScale} options={INTERFACE_SCALES.map((s) => ({ value: s, label: `${s} %` }))} onChange={(v) => set('interfaceScale', v)} />
              <div className="row">
                <button
                  className="btn"
                  onClick={() => {
                    if (sessionStore.getState().tool !== 'select' || sessionStore.getState().pairPlacing) setTool('select');
                    for (const k of ['interfaceScale', 'parametersTab', 'leftModule', 'rightModule', 'cropStage', 'maskTab', 'leftCollapsed', 'rightCollapsed', 'filmstripCollapsed', 'leftWidth', 'rightWidth', 'collapsedSections','panelOrder'] as const) set(k, SETTINGS_DEFAULT[k] as never);
                  }}
                >
                  {t('setResetLayout')}
                </button>
              </div>
            </div>
            <NewPhotoDefaultsSettings />
             <div className="settings-group">
               <h3>{tz('Folder import', '文件夹导入')}</h3>
               <ToggleRow label={tz('Import RAW files only', '只导入 RAW 文件')} on={st.folderRawOnly} onChange={(on) => set('folderRawOnly', on)} />
               <div className="caption">{tz('Default for folders and their subfolders. You can change it each time you import a folder.', '用于文件夹及其子文件夹。每次导入文件夹时也可以更改。')}</div>
             </div>
            <UpdateSettings version={paths?.version} os={paths?.os} />
          </>
        )}
        {page === 'rendering' && (
          <>
            <div className="settings-group">
              <h3>{tz('Preview', '预览')}</h3>
              <PillMenu
                label={tz('Preview', '预览')}
                value={st.previewLongEdge}
                options={PREVIEW_EDGES.map((e) => ({ value: e, label: `${e} px` }))}
                onChange={(v) => {
                  set('previewLongEdge', v);
                  // The live tier's size is a session parameter: send it, render.
                  const sid = sessionStore.getState().engineSession;
                  if (sid) void host().setParams(sid, { preview_long_edge: v }).then(() => requestPrint());
                }}
              />
              <div className="caption">
                {tz(
                  "The resolution every interactive edit renders at. The frame's own resolution is rendered separately once an edit settles, so this trades responsiveness while dragging against nothing in the finished picture.",
                  '每次交互编辑的渲染分辨率。编辑停下后会另外按照片本身的分辨率渲染，所以这里只是拖动时的流畅度，与最终画面无关。',
                )}
              </div>
            </div>
            <div className="settings-group">
              <h3>{tz('Film effects', '胶片效果')}</h3>
              <ToggleRow
                label={tz('Crop re-maps the frame', '裁剪重新映射画幅')}
                on={st.recalculateEffectsAfterCrop}
                onChange={(v) => {
                  set('recalculateEffectsAfterCrop', v);
                  queueMicrotask(recomputeFilmFormat);
                }}
              />
              <div className="caption">{tz('Whether cropping changes the physical scale of grain, halation and glare. Off — the default, and the physically true answer — the crop shows less of the same negative.', '裁剪是否改变颗粒、光晕与耀光的物理尺度。关闭（默认，也是物理上正确的做法）时，裁剪只是看到同一张负片的更小部分。')}</div>
              <ToggleRow label={tz('Decouple effects', '分离效果强度')} on={st.decoupleEffects} onChange={(v) => set('decoupleEffects', v)} />
              <div className="caption">{tz('Show a strength for each film effect beside its switch. The strengths belong to the frame: turning this off hides the sliders and changes no picture.', '在每个胶片效果的开关旁显示强度滑块。强度属于照片本身：关闭此项只会隐藏滑块，不会改变任何画面。')}</div>
            </div>
            <div className="settings-group">
              <h3>{tz('Digital Intermediate', '数字中间片')}</h3>
              <ToggleRow
                label={tz('Blue compensation', '蓝色补偿')}
                on={st.diBlueCompensation}
                disabled={!gate.digitalIntermediate}
                reason={tz('The Digital Intermediate is not available with this engine yet.', '此引擎暂不支持数字中间片。')}
                onChange={(v) => {
                  set('diBlueCompensation', v);
                  const s = sessionStore.getState();
                  sessionStore.setState({ gate: featureGate(s.unsupported, v, s.hello?.view_options?.includes('no_film') ?? false) });
                }}
              />
            </div>
          </>
        )}
        {page === 'diagnostics' && (
          <>
            {open && <DiagnosticSettings paths={paths} hello={hello} includePaths={diagnosticPaths} />}
            <div className="settings-group">
              <h3>{tz('This session', '本次会话')}</h3>
              <div className="caption">
                {tz('App', '应用')}: {paths?.version ?? '—'} · {paths?.os ?? ''}
                <br />
                {tz('Engine', '引擎')}: {hello ? `${hello.host_version} — ${hello.build_info}` : hostState.phase}
                <br />
                GPU: {hello?.backend?.device_name ?? '—'} ({hello?.backend?.api ?? '—'}) · {tz('Render core', '渲染核心')}: {String(hello?.capabilities?.backend?.render_core ?? '—')}
                <br />
                {tz('Not available here', '此处不可用')}: {(hello?.capabilities?.backend?.unsupported_features as string[] | undefined)?.join(', ') || '—'}
              </div>
            </div>
            <div className="settings-group">
              <h3>{tz('Logs and settings', '日志与设置')}</h3>
              <div className="caption mono">
                {tz('Logs', '日志')}: {paths?.logs}
                <br />
                {tz('Sidecars', '设置文件')}: {paths?.sidecars}
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button className="btn" onClick={() => paths && void platform().reveal(paths.logs)}>
                  {tz('Show logs', '显示日志')}
                </button>
                <button className="btn" onClick={() => paths && void platform().reveal(paths.sidecars)}>
                  {tz('Show sidecars', '显示设置文件')}
                </button>
                <button className="btn" onClick={() => void host().restart()}>
                  {tz('Restart engine', '重启引擎')}
                </button>
              </div>
            </div>
            <div className="settings-group">
              <h3>{tz('Share diagnostics', '分享诊断')}</h3>
              <ToggleRow label={tz('Include local paths and engine logs', '包含本地路径和引擎日志')} on={diagnosticPaths} onChange={setDiagnosticPaths} />
              <p className="caption">{tz('Off by default. The basic report contains versions, GPU and capability information. Paths and logs may contain file names; nothing is uploaded automatically.', '默认关闭。基本报告包含版本、显卡及能力信息；路径和日志可能包含文件名，不会自动上传任何内容。')}</p>
              <div className="row" style={{ gap: 8 }}>
                <button className="btn" onClick={() => {
                  void host().diagnostics().then((d) => { setDiag(JSON.stringify(d, null, 1)); setDiagnosticNotice(''); }).catch((e) => setDiagnosticNotice(String(e)));
                }}>{tz('Refresh', '刷新')}</button>
                <button className="btn" onClick={() => {
                  void Promise.all([host().diagnostics(), host().memoryReport().catch(() => null)]).then(async ([d, memory]) => {
                    await navigator.clipboard.writeText(JSON.stringify(diagnosticReport(paths, hello, d, diagnosticPaths, memory), null, 2));
                    setDiagnosticNotice(tz('Diagnostics copied.', '诊断信息已复制。'));
                  }).catch((e) => setDiagnosticNotice(String(e)));
                }}>{tz('Copy diagnostics', '复制诊断信息')}</button>
              </div>
              {diagnosticNotice && <p className="caption" role="status">{diagnosticNotice}</p>}
            </div>
            <div className="settings-group">
              <h3>{tz('Engine host', '引擎进程')}</h3>
              <div className="mono" style={{ maxHeight: 180, overflow: 'auto' }}>
                {diag}
              </div>
            </div>
          </>
        )}
        {open && page === 'memory' && <>
          <div className="settings-group" data-testid="batch-loading">
            <h3>{tz('Batch loading', '批量加载')}</h3>
            <PillMenu label={tz('Resource usage', '资源占用')} value={st.batchLoading} options={[
              {value:'low', label:tz('Low usage','低占用')},
              {value:'balanced', label:tz('Balanced','均衡')},
              {value:'full', label:tz('Full speed','全速')},
            ]} onChange={v=>set('batchLoading',v)}/>
            <p className="settings-note">{st.batchLoading==='low'
              ? tz('Prepare the current photo and nearby thumbnails. Pause background previews and refinement when you switch apps.', '优先准备当前照片和可见区域的预览。切到其他软件时暂停后台预览和自动细化。')
              : st.batchLoading==='balanced'
                ? tz('Prepare previews in stages, more slowly while you use another app.', '分批准备预览，切到其他软件时放慢速度。')
                : tz('Prepare the entire batch continuously, including while you use another app.', '连续准备整批预览，切到其他软件时继续全速处理。')}</p>
          </div>
          <MemorySettings />
        </>}
        {open && page === 'agents' && <AgentsSettings />}
      </div>
    </Frame>
  );
}

function useSessionGate() {
  return useSession((s) => s.gate);
}

export function AboutDialog() {
  const open = useSession((s) => s.aboutOpen);
  const [texts, setTexts] = useState<{ name: string; body: string }[]>([]);
  const [paths, setPaths] = useState<AppPaths | null>(null);
  useEffect(() => {
    if (!open) return;
    void platform().appPaths().then(setPaths);
    void Promise.all(
      ['SpektraLab-GPL-3.0.txt', 'Profiles-and-LUTs-CC-BY-SA-4.0.txt', 'Profiles-and-LUTs-CHANGELOG.txt', 'SpektraLab_library-MIT.txt', 'ONNX-Runtime-MIT.txt', 'ONNX-models-Apache-2.0.txt', 'Mask-RCNN-MIT.txt', 'ONNX-Runtime-ThirdPartyNotices.txt', 'libultrahdr-MIT-Apache-2.0.txt', 'libheif-LGPL.txt', 'Kvazaar-BSD-3.txt', 'Kvazaar-threadwrapper-ISC.txt', 'Adobe-gain-map-NOTICE.txt', 'UHDR-image-io-Apache-2.0.txt', 'UHDR-base64-BSD.txt', 'Windows-alignment-NOTICE.txt', 'README.txt'].map(async (name) => {
        try {
          const r = await fetch('assets/licenses/' + name);
          return { name, body: r.ok ? await r.text() : '' };
        } catch {
          return { name, body: '' };
        }
      }),
    ).then(setTexts);
  }, [open]);
  return (
    <Frame open={open} onClose={() => setPages({ aboutOpen: false })} title="SpektraLab" testId="about">
      <div className="dialog-body">
        <p>
          {tz('Version', '版本')} {paths?.version ?? '—'}
        </p>
        <p>
          {tl('这款 Vulkan 数字暗房源自 Hanze Qiu 的 SpektraLab。胶片与印相的光谱模型由 Andrea Volpato 在 spektrafilm 中开发。')}
        </p>
        <p className="caption">
          {tl('应用与原生引擎采用 GPL-3.0-or-later。spektrafilm 的材料配置及派生印相 LUT 采用 CC BY-SA 4.0。')}
        </p>
        {texts.map((x) => (
          <details key={x.name}>
            <summary>{x.name}</summary>
            <div className="mono" style={{ maxHeight: 200, overflow: 'auto' }}>
              {x.body || tz('(not bundled in this build)', '（此版本未附带）')}
            </div>
          </details>
        ))}
      </div>
    </Frame>
  );
}

/** The engine failed to start or keeps dying: say so, in words, with the log tail. */
export function HostFailure() {
  const st = useSession((s) => s.hostState);
  const [detailOpen, setDetailOpen] = useState(false);
  const [tail, setTail] = useState<string>('');
  const failed = st.phase === 'failed';
  useEffect(() => {
    if (!failed) return;
    // The host's own stderr: where a driver says what it could not do.
    void host()
      .diagnostics()
      .then((d) => setTail(((d as { stderr_tail?: string[] }).stderr_tail ?? []).join('\n')))
      .catch(() => {});
  }, [failed]);
  if (st.phase === 'restarting')
    return (
      <div className="host-banner" role="status">
        {tz('The engine stopped and is being restarted…', '引擎已停止，正在重启…')}
      </div>
    );
  if (st.phase !== 'failed') return null;
  const detail = tail || st.detail || '';
  const vulkan = /vulkan|\bvk|no .*device|GPU/i.test(st.reason + ' ' + detail);
  return (
    <Dialog.Root open>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" data-testid="host-failure" aria-describedby={undefined}>
          <Dialog.Title asChild>
            <h2>{tz('The render engine could not start', '渲染引擎无法启动')}</h2>
          </Dialog.Title>
          <div className="dialog-body">
            <p>{hostMessage(st.reason)}</p>
            {vulkan && (
              <p className="caption">
                {tz(
                  'Preview and export require a Vulkan-capable integrated or discrete GPU. Install the Intel, AMD or NVIDIA driver on Windows (Mesa or the vendor driver on Linux), then restart the engine. Mask models use the CPU.',
                  '预览和导出需要支持 Vulkan 的集成显卡或独立显卡。Windows 请安装 Intel、AMD 或 NVIDIA 对应的驱动，Linux 请安装 Mesa 或厂商驱动，再重启引擎。蒙版模型使用 CPU 推理。',
                )}
              </p>
            )}
            {detail && (
              <details open={detailOpen} onToggle={(e) => setDetailOpen((e.target as HTMLDetailsElement).open)}>
                <summary>{tz('Engine log', '引擎日志')}</summary>
                <div className="mono" style={{ maxHeight: 220, overflow: 'auto' }}>
                  {detail}
                </div>
              </details>
            )}
          </div>
          <div className="dialog-actions">
            <button className="btn" onClick={() => void platform().appPaths().then((p) => platform().reveal(p.logs))}>
              {tz('Show logs', '显示日志')}
            </button>
            <button className="btn primary" onClick={() => void host().restart()}>
              {tz('Restart engine', '重启引擎')}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

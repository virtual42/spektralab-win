import { tl, tz } from '../i18n';
import {ModelSettings} from '../panels/ModelInstall';
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { inTauri } from '../host/transport';
import { platform, type AppPaths } from '../platform';
import { useLibrary } from '../state/library';
import { flushSave, sessionStore } from '../state/session';
import { clearedHistory } from '../state/history';
interface StorageRow { key: string; name: string; bytes: number; files: number; clearable: boolean }
export function StorageSettings() {
  const [paths, setPaths] = useState<AppPaths | null>(null), [imported, setImported] = useState('');
  const catalog = useLibrary(s => s.library?.path), [rows, setRows] = useState<StorageRow[]>([]), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const refresh = async () => { if (inTauri()) setRows(await invoke<StorageRow[]>('storage_status', { catalog: catalog ?? null })); };
  useEffect(() => { void refresh().catch(e => setError(String(e))); }, [catalog]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void platform().appPaths().then(setPaths).catch(e => setError(String(e))); }, []);
  async function importLegacy() {
    setBusy(true); setError('');
    try {
      await flushSave();
      const result=await invoke<{copied:number;skipped:number}>('storage_import_legacy');
      setImported(tz(`Copied ${result.copied} files; kept ${result.skipped} existing files. Reopen the app to reload.`, `已复制 ${result.copied} 个文件，保留 ${result.skipped} 个已有文件。请重新打开程序载入。`));
      await refresh();
    } catch(e) { setError(String(e)); } finally { setBusy(false); }
  }
  async function clear(row: StorageRow) {
    if (!await platform().confirm(tl("清理应用存储"), row.key === 'history' ? tl("清空所有照片的持久历史？当前调色、原片和导出会保留，历史步骤无法恢复。") : tl("清理外部目录读取留下的临时副本？原数据库保持不变。"))) return;
    setBusy(true); setError('');
    try {
      await flushSave(); await invoke('storage_clear', { category: row.key });
      if (row.key === 'history') { sessionStore.setState({ undo: [], redo: [] }); clearedHistory(); }
      await refresh();
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  return <div className="settings-group"><h3>{tl("分类存储")}</h3>
    {paths?.portable && <>
      <p>{tz('Portable data is stored beside the program.', '已启用便携存储，数据保存在程序所在目录。')}</p>
      <p className="caption">{tz('Data keeps photo edits, history, presets and preferences. Cache contains disposable display frames. Keep Data when updating the program.', 'Data 保存照片编辑、历史、预设和偏好；Cache 保存可清理的显示缓存。更新程序时请保留 Data。')}</p>
      <button disabled={busy} onClick={() => void importLegacy()}>{tz('Import edits and presets from the previous user store', '导入旧版编辑与预设')}</button>
      <p className="caption">{tz('Copies edits, history, presets and watermark assets without overwriting existing portable files. The previous store is kept. Interface preferences and agent permissions are not imported.', '复制旧版编辑、历史、预设和水印，不覆盖已有便携数据，保留旧目录。界面偏好和智能体授权不导入。')}</p>
      <button onClick={() => void platform().reveal(paths.appData)}>{tz('Show Data folder', '定位 Data 文件夹')}</button>
      {imported && <p role="status" className="caption">{imported}</p>}
    </>}
    {rows.length ? <table style={{ width: '100%' }}><tbody>{rows.map(row => <tr key={row.key}><th style={{ textAlign: 'left' }}>{tl(row.name)}</th><td>{(row.bytes / 1048576).toFixed(1)} MiB · {row.files} {tl("个文件")}</td><td>{row.clearable && <button disabled={busy} onClick={() => void clear(row)}>{tl("清理")}</button>}</td></tr>)}</tbody></table> : <p className="caption">{inTauri() ? tl("正在统计…") : tl("本机分类统计在桌面应用中提供。")}</p>}
    <button disabled={busy} onClick={() => void refresh().catch(e => setError(String(e)))}>{tl("刷新统计")}</button>
    <p className="caption">{tl("工作副本和原片只统计，不提供自动删除。显示缓存限额与清理见上方设置。")}</p>
    {error && <p className="caption" role="alert">{error}</p>}
    <ModelSettings/>
  </div>;
}

import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { useAdaptiveJobs,cancelAdaptive } from '../state/adaptiveMasks';
import { lookPresets, type PresetError } from '../state/lookPresets';
import { applySettingsClip, sessionStore, useSession } from '../state/session';
import { Section } from '../controls/controls';
import { tz } from '../i18n';

function errorMessage(error: PresetError): string {
  switch (error) {
    case 'read': return tz('Presets could not be read. The file has been left unchanged.', '无法读取预设，原文件已保留。');
    case 'write': return tz('Preset could not be saved. Your previous presets are unchanged.', '预设未能保存，已有预设保持不变。');
    case 'duplicate': return tz('A preset with this name already exists.', '已有同名预设。');
    case 'name': return tz('Enter a preset name.', '请输入预设名称。');
    case 'groups': return tz('Select at least one settings group above.', '请先在上方勾选至少一组设置。');
    default: return '';
  }
}

export function LookPresetsSection() {
  const store = useStore(lookPresets);
  const selection = useSession(s => s.selection);
  const picked = useSession(s => s.picked);
  const groups = useSession(s => s.clipboardGroups);
  const batch = useSession(s => s.batchExporting);
  const pair = useSession(s => s.pair);
  const [selected, setSelected] = useState('');
  const [name, setName] = useState('');
  const jobs=useAdaptiveJobs();
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState(false);
  useEffect(() => { void lookPresets.getState().load(); }, []);
  const preset = store.presets.find(p => p.id === selected);
  const locked = batch || applying || store.busy || !store.ready;
  const apply = async (multiple: boolean) => {
    if (!preset || !selection || locked) return;
    setApplying(true); setApplyError(false);
    try { await applySettingsClip(preset.clip, multiple ? picked : [selection]); }
    catch { setApplyError(true); }
    finally { setApplying(false); }
  };
  return <Section id="lookPresets" title={tz('Look Presets', '调色预设')}>
    {(jobs.running||jobs.failed.length>0||jobs.completed.length>0)&&<div role="status"><p>自适应处理 {jobs.done}/{jobs.total} · 失败 {jobs.failed.length}</p>{jobs.running&&<button className="btn" disabled={jobs.cancelled} onClick={cancelAdaptive}>取消处理</button>}{jobs.completed.map(path=><div key={path}>{path.split(/[\\/]/).pop()} · 完成</div>)}{jobs.failed.map(f=><div key={f.path}>{f.path.split(/[\\/]/).pop()} · {f.reason}</div>)}
      {!jobs.running&&!!jobs.failed.length&&jobs.clip&&<button className="btn" onClick={()=>void applySettingsClip(jobs.clip!,jobs.failed.map(f=>f.path))}>重试失败照片</button>}</div>}
    <p className="caption">{tz('Save the settings groups selected above.', '保存上方勾选的设置组。')}</p>
    <div className="row">
      <select className="text-field" aria-label={tz('Look preset', '调色预设')} data-testid="look-preset-select"
        value={selected} disabled={locked} onChange={e => { setSelected(e.target.value); setName(store.presets.find(p => p.id === e.target.value)?.name ?? ''); }} style={{ width: '100%', minWidth: 0 }}>
        <option value="">{tz('Choose a preset…', '选择预设…')}</option>
        {store.presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </div>
    <div className="row">
      <input className="text-field" aria-label={tz('Preset name', '预设名称')} placeholder={tz('Preset name', '预设名称')}
        data-testid="look-preset-name" value={name} maxLength={80} disabled={locked || !store.writable}
        onChange={e => setName(e.target.value)} style={{ width: '100%', minWidth: 0 }} />
    </div>
    <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
      <button className="btn" data-testid="look-preset-save" disabled={locked || !store.writable || !selection || !groups.length || !name.trim()}
        onClick={() => { const s = sessionStore.getState(); void store.save(name, { groups: s.clipboardGroups, settings: s.sidecar, sourceName: '' }).then(id => { if (id) setSelected(id); }); }}>
        {tz('Save New', '保存新预设')}</button>
      <button className="btn" disabled={locked || !store.writable || !preset || !name.trim()} onClick={() => void store.rename(selected, name)}>{tz('Rename', '重命名')}</button>
      <button className="btn" data-testid="look-preset-delete" disabled={locked || !store.writable || !preset}
        onClick={() => void store.remove(selected).then(ok => { if (ok) setSelected(''); })}>{tz('Delete', '删除')}</button>
    </div>
    <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
      <button className="btn" data-testid="look-preset-apply" disabled={locked || !preset || !selection} onClick={() => void apply(false)}>{tz('Apply', '应用')}</button>
      <button className="btn" data-testid="look-preset-apply-picked" disabled={locked || !preset || !selection || picked.length < 2}
        onClick={() => void apply(true)}>{tz('Apply to Selected', '应用到选中照片')}</button>
      {store.deleted && <button className="btn" disabled={locked || !store.writable} onClick={() => void store.restore()}>{tz('Restore Deleted', '恢复删除')}</button>}
    </div>
    {pair && <p className="caption">{tz('Presets and settings copies apply to the whole pair’s film settings and grade.', '预设及设置复制作用于整个半格组的胶片设置和成片调色。')}</p>}
    {(store.error || applyError) && <p className="caption" role="alert">{applyError ? tz('Some settings could not be applied. Check the selected photos before retrying.', '部分设置未能应用，请检查选中照片后重试。') : errorMessage(store.error)}</p>}
  </Section>;
}

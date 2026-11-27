import { useEffect, useRef, useState } from 'react';
import { PillMenu, ScrubSlider, Section, ToggleRow } from '../controls/controls';
import { tz } from '../i18n';
import { setAdjustments, shownAdjustments, useSession } from '../state/session';
import { importWatermark, loadWatermarkLibrary, removeWatermark, renameWatermark, useWatermarkLibrary } from '../state/watermarks';
import { WATERMARK_DEFAULT, watermarkLayer, type Watermark } from '../shared/watermarks';

export function WatermarksSection() {
  const library = useWatermarkLibrary();
  const layers = useSession(s => shownAdjustments(s).watermarks);
  const [assetId, setAssetId] = useState(''), [layerId, setLayerId] = useState(''), [name, setName] = useState(''), [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { void loadWatermarkLibrary(); }, []);
  const asset = library.assets.find(a => a.id === assetId) ?? library.assets[0];
  const layer = layers.find(a => a.id === layerId) ?? layers.at(-1);
  const set = (patch: Partial<Watermark>) => layer && setAdjustments(a => ({ ...a, watermarks: a.watermarks.map(m => m.id === layer.id ? { ...m, ...patch } : m) }));
  const run = (task: Promise<unknown>) => { setError(''); void task.catch(e => setError(String(e))); };
  const add = () => { if (!asset || layers.length >= 16) return; const next = watermarkLayer(asset); setAdjustments(a => ({ ...a, watermarks: [...a.watermarks, next] })); setLayerId(next.id); };
  const move = (direction: number) => layer && setAdjustments(a => {
    const watermarks = [...a.watermarks], from = watermarks.findIndex(m => m.id === layer.id), to = from + direction;
    if (from < 0 || to < 0 || to >= watermarks.length) return a;
    [watermarks[from], watermarks[to]] = [watermarks[to]!, watermarks[from]!]; return { ...a, watermarks };
  });
  return <Section id="watermarks" title={tz('Watermarks', '水印')}>
    <input ref={input} type="file" accept="image/png,.png" hidden onChange={e => {
      const file = e.currentTarget.files?.[0]; e.currentTarget.value = '';
      if (file) run(importWatermark(file).then(a => { setAssetId(a.id); setName(a.name); }));
    }} />
    <button className="pill-menu" disabled={library.readonly} onClick={() => input.current?.click()}>{tz('Import PNG…', '导入 PNG…')}</button>
    {asset && <>
      <PillMenu label={tz('Library', '素材库')} value={asset.id} options={library.assets.map(a => ({ value: a.id, label: a.name }))} onChange={id => { setAssetId(id); setName(library.assets.find(a => a.id === id)?.name ?? ''); }} />
      <div className="row"><input className="text-field" aria-label={tz('Watermark name', '水印名称')} value={name} onChange={e => setName(e.target.value)} placeholder={asset.name} />
        <button onClick={() => run(renameWatermark(asset.id, name))}>{tz('Rename', '改名')}</button>
        <button onClick={() => run(removeWatermark(asset.id))}>{tz('Remove from library', '移出素材库')}</button></div>
      <button className="pill-menu" disabled={layers.length >= 16} onClick={add}>{tz('Add to photo', '添加到照片')}</button>
    </>}
    {layer && <>
      <PillMenu label={tz('Layer', '水印层')} value={layer.id} options={layers.map((m, i) => ({ value: m.id, label: `${i + 1}. ${m.name}` }))} onChange={setLayerId} />
      <ToggleRow label={tz('Visible', '显示')} on={layer.enabled} onChange={enabled => set({ enabled })} />
      <PillMenu label={tz('Stage', '叠加位置')} value={layer.stage} options={[{ value: 'base', label: tz('Before grading', '调色前') }, { value: 'post', label: tz('After grading', '调色后') }]} onChange={stage => set({ stage: stage as Watermark['stage'] })} />
      {(['x', 'y', 'scale', 'rotation', 'opacity'] as const).map((key, i) => <ScrubSlider key={key} label={[tz('Horizontal', '水平位置'), tz('Vertical', '垂直位置'), tz('Width', '宽度'), tz('Rotation', '旋转'), tz('Opacity', '不透明度')][i]!} value={layer[key]} zero={WATERMARK_DEFAULT[key]} range={key === 'rotation' ? [-180, 180] : key === 'scale' ? [.01, 2] : [0, 1]} onChange={value => set({ [key]: value })} />)}
      <div className="row"><button onClick={() => move(1)}>{tz('Raise', '上移一层')}</button><button onClick={() => move(-1)}>{tz('Lower', '下移一层')}</button>
        <button onClick={() => setAdjustments(a => ({ ...a, watermarks: a.watermarks.filter(m => m.id !== layer.id) }))}>{tz('Remove layer', '移除水印层')}</button></div>
    </>}
    {(error || library.error) && <p role="alert" className="caption">{error || library.error}</p>}
    <p className="caption">{tz('PNG colours are interpreted as sRGB. Imported originals stay unchanged.', 'PNG 按 sRGB 解释颜色，导入的原文件保持不变。')}</p>
  </Section>;
}

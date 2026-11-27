import { platform } from '../platform';
import { useEffect,useState } from 'react';
import { Checkbox, ParameterReset, PillMenu } from '../controls/controls';
import { t, tz } from '../i18n';
import { CROP_ASPECT_PICKER, aspectCanonical, aspectHasOrientation, aspectIsPortrait, aspectLabel, aspectTransposed,
  withAspect, lockRatio, MIN_SIDE, type CropAspect, type Geometry, type Size } from '../shared/geometry';

import { GUIDE_NAMES, asymmetricGuide, type CropGuide } from '../shared/cropGuides';
import { settingsStore, useSettings } from '../state/settings';

function GuidePicker({id}:{id:string}) {
  const guide = useSettings(s=>s.cropGuide), corner=useSettings(s=>s.guideCorner);
  const labels:Record<CropGuide,string> = {none:tz('None','无'),thirds:tz('Rule of thirds','三等分'),golden:tz('Golden ratio','黄金分割'),grid:tz('Grid','网格'),diagonal:tz('Diagonals','对角线'),triangle:tz('Golden triangles','黄金三角'),spiral:tz('Golden spiral','黄金螺旋')};
  return <div className="row"><span className="row-label">{tz('Crop guides','构图参考线')}</span>
    <PillMenu fill value={guide} testId={id+'-guide'} options={GUIDE_NAMES.map(value=>({value,label:labels[value]}))} onChange={v=>settingsStore.getState().set('cropGuide',v)}/>
    {asymmetricGuide(guide)&&<button type="button" className="btn" title={tz('Change guide orientation (Shift+O)','切换参考线方向（Shift+O）')} onClick={()=>settingsStore.getState().set('guideCorner',(corner+1)%4)}>↻</button>}
  </div>;
}

const preference = 'crop.lastCustomRatio';
type Pair = [number, number];
const DEFAULT_CUSTOM_RATIO: Pair = [2.35, 1];

function recent(): Pair {
  try {
    const pair = JSON.parse(localStorage.getItem(preference) ?? 'null');
    if (Array.isArray(pair) && pair.length === 2 && pair.every(n => Number.isFinite(n) && n > 0)) return [pair[0], pair[1]];
  } catch { /* A read-only preference store still permits per-photo ratios. */ }
  return DEFAULT_CUSTOM_RATIO;
}

function CustomFields({ pair, apply }: { pair: Pair; apply: (pair: Pair) => boolean }) {
  const [width, setWidth] = useState(String(pair[0])), [height, setHeight] = useState(String(pair[1]));
  const [invalid, setInvalid] = useState(false);
  const submit = () => setInvalid(!apply([Number(width), Number(height)]));
  const fields = [
    { label: tz('Ratio width', '比例宽'), text: width, set: setWidth },
    { label: tz('Ratio height', '比例高'), text: height, set: setHeight },
  ];
  return <><div className="custom-ratio-fields">
    {fields.map(({label,text,set}, axis) => {
      const reset = () => {
        const next: Pair = [...pair];
        next[axis] = DEFAULT_CUSTOM_RATIO[axis]!;
        set(String(next[axis]));
        setInvalid(!apply(next));
      };
      return <span key={axis}>
        <ParameterReset label={label} disabled={Number(text)===DEFAULT_CUSTOM_RATIO[axis] && pair[axis]===DEFAULT_CUSTOM_RATIO[axis]} onReset={reset}/>
        <input type="number" step="any" min="0" aria-label={label} value={text} onChange={e => set(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') submit(); }} />
      </span>;
    })}
    <button type="button" className="btn" onClick={submit}>{tz('Apply', '应用')}</button>
  </div>{invalid && <small role="alert">{tz('Enter a positive ratio that fits this photo.', '请输入这张照片能容纳的正数比例。')}</small>}</>;
}

export function CropRatio({ geometry, size, change, disabled = false, id }: {
  geometry: Geometry; size: Size; change: (fn: (g: Geometry) => Geometry) => void; disabled?: boolean; id: string;
}) {
  const [last,remember]=useState<Pair>(recent);
  useEffect(()=>{let active=true;const read=platform().storeRead?.('Looks','last-crop-ratio.json');void read?.then(pair=>{if(active&&Array.isArray(pair)&&pair.length===2&&pair.every(n=>typeof n==='number'&&n>0&&Number.isFinite(n)))remember([pair[0],pair[1]]);}).catch(()=>{});return()=>{active=false;};},[]);
  const canonical=aspectCanonical(geometry.aspect), turned=geometry.quarterTurns%2!==0;
  const ratio = lockRatio(geometry, size.width / size.height);
  const canTranspose = ratio !== null && Math.abs(ratio - 1) > 1e-9;
  const portrait = canTranspose && ((ratio < 1) !== turned);
  const label = (a: CropAspect) => a === 'cinema' ? tz('Cinema · 2.39:1', '电影宽银幕 · 2.39:1') :
    a === 'custom' ? tz('Custom…', '自定义…') : a === 'free' ? t('cropAspectFree') : a === 'original' ? t('cropAspectOriginal') : aspectLabel(a);
  const recentShared=()=>{try{if(localStorage.getItem(preference))return recent();}catch{/* use portable preference */}return last;};
  const pair = geometry.customAspect ?? last;
  const choose = (aspect: CropAspect, custom = recentShared()) => {
    change(g => withAspect({ ...g, customAspect: aspectCanonical(aspect) === 'custom' ? custom : undefined }, aspect, size));
  };
  return <><div className="row">
    <span className="row-label">{t('cropAspect')}</span>
    <PillMenu<CropAspect> fill disabled={disabled} reason={tz('Film format holds this ratio.', '片边画幅限定底片取景比例。')}
      value={canonical} options={CROP_ASPECT_PICKER.map(value => ({ value, label: label(value) }))} testId={id}
      onChange={a => {
        if (a === 'custom' && canonical === 'custom') return;
        const transpose = a !== 'original' && aspectHasOrientation(a) && (portrait !== turned);
        choose(transpose ? aspectTransposed(a) : a);
      }} />
    <Checkbox on={portrait} disabled={disabled || !canTranspose} label={tz('Portrait', '竖向')}
      onChange={() => choose(aspectTransposed(geometry.aspect), pair)} />
  </div>{canonical === 'custom' && !disabled && <CustomFields key={pair.join(':')} pair={pair} apply={next => {
    const ratio = aspectIsPortrait(geometry.aspect) ? next[1] / next[0] : next[0] / next[1];
    if (!next.every(n => Number.isFinite(n) && n > 0) || ratio > size.width / Math.min(MIN_SIDE, size.height) || ratio < Math.min(MIN_SIDE, size.width) / size.height) return false;
    choose(geometry.aspect, next);remember(next);void platform().storeWrite?.('Looks','last-crop-ratio.json',next).catch(()=>{});
    try { localStorage.setItem(preference, JSON.stringify(next)); } catch { /* The photo still stores the ratio. */ }
    return true;
  }} />}<GuidePicker id={id}/></>;
}

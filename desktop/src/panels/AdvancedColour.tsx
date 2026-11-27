import { setupTarget,useColourTarget } from '../state/colourTarget';
import { MaskCheck } from './MaskToolsMenu';
import { useState } from 'react';
import { HSL_BANDS, HSL_DEFAULT, MIXER_CHANNELS, MIXER_DEFAULT, type HSLBand, type MixerChannel } from '@shared/adjustments';
import { Section, ScrubSlider, signed } from '../controls/controls';
import { setAdjustments, shownAdjustments, useSession } from '../state/session';
import { tz } from '../i18n';

const NAMES: Record<HSLBand, [string, string]> = {
  red: ['Red', '红'], orange: ['Orange', '橙'], yellow: ['Yellow', '黄'], green: ['Green', '绿'],
  aqua: ['Aqua', '青'], blue: ['Blue', '蓝'], purple: ['Purple', '紫'], magenta: ['Magenta', '洋红'],
};
const COLOURS: Record<HSLBand, string> = {
  red: '#df6262', orange: '#d99a55', yellow: '#d6c96b', green: '#7cb475',
  aqua: '#68b9b9', blue: '#718dd2', purple: '#ad83cd', magenta: '#c575ac',
};
const label = (k: HSLBand) => tz(...NAMES[k]);

function HslTarget(){
  const busy=useColourTarget(s=>s.busy), [channel,setChannel]=useState<'hue'|'saturation'|'luminance'>('saturation');
  return <div className="hsl-target"><select aria-label={tz('HSL target adjustment','HSL 目标调整')} value={channel} onChange={e=>setChannel(e.target.value as typeof channel)}>
    <option value="hue">{tz('Hue','色相')}</option><option value="saturation">{tz('Saturation','饱和度')}</option><option value="luminance">{tz('Luminance','明度')}</option></select>
    <button className="btn" disabled={busy} onClick={()=>void setupTarget(undefined,channel)}>{tz('Drag on the photo','在画面上下拖动')}</button></div>;
}
export function HSLSection() {
  const [band, setBand] = useState<HSLBand>('red');
  const a = useSession(shownAdjustments);
  const disabled = useSession(s => s.batchExporting);
  return <Section id="hsl" title="HSL" onReset={() => setAdjustments(q => ({ ...q, hsl: HSL_DEFAULT }))}
    resetHelp={tz('Reset all HSL colours', '重置所有 HSL 颜色')}>
    <div className="row" style={{ gap: 3, flexWrap: 'wrap' }} role="group" aria-label={tz('HSL colour', 'HSL 颜色')}>
      {HSL_BANDS.map(k => <button key={k} className={'btn' + (band === k ? ' primary' : '')}
        style={{ padding: '0 6px', borderBottomColor: COLOURS[k] }} disabled={disabled}
        aria-pressed={band === k} onClick={() => setBand(k)} data-testid={`hsl-band-${k}`}>{label(k)}</button>)}
    </div>
    {(['hue', 'saturation', 'luminance'] as const).map((key, i) => <ScrubSlider key={key}
      label={[tz('Hue', '色相'), tz('Saturation', '饱和度'), tz('Luminance', '明度')][i]!}
      value={a.hsl[band][key]} range={[-100, 100]} snap={5} format={signed(0)} disabled={disabled}
      testId={`hsl-${key}`} onChange={v => setAdjustments(q => ({ ...q, hsl: { ...q.hsl, [band]: { ...q.hsl[band], [key]: v } } }))} />)}
    <HslTarget/>
    <button className="btn" disabled={disabled} onClick={() => setAdjustments(q => ({ ...q, hsl: { ...q.hsl, [band]: HSL_DEFAULT[band] } }))}>
      {tz('Reset selected colour', '重置当前颜色')}
    </button>
  </Section>;
}

export function ChannelMixerSection() {
  const [channel, setChannel] = useState<MixerChannel>('red');
  const a = useSession(shownAdjustments);
  const disabled = useSession(s => s.batchExporting);
  return <Section id="channelMixer" title={tz('Channel Mixer', '通道混合器')}
    onReset={() => setAdjustments(q => ({ ...q, channelMixer: MIXER_DEFAULT }))} resetHelp={tz('Reset channel mixer', '重置通道混合器')}>
    <div className="row" role="group" aria-label={tz('Output channel', '输出通道')} style={{ gap: 4 }}>
      <span className="row-label">{tz('Output', '输出')}</span>
      {MIXER_CHANNELS.map(k => <button key={k} className={'btn' + (channel === k ? ' primary' : '')}
        disabled={disabled} aria-pressed={channel === k} onClick={() => setChannel(k)} data-testid={`mixer-output-${k}`}>{label(k)}</button>)}
    </div>
    {MIXER_CHANNELS.map(k => <ScrubSlider key={k} label={label(k)} value={a.channelMixer[channel][k]}
      range={[-100, 100]} snap={5} format={signed(0)} disabled={disabled} testId={`mixer-input-${k}`}
      onChange={v => setAdjustments(q => ({ ...q, channelMixer: { ...q.channelMixer, [channel]: { ...q.channelMixer[channel], [k]: v } } }))} />)}
    <p className="caption">{tz('Values are offsets from the original channel mix; 0 leaves it unchanged.', '数值为原始通道比例的偏移，全部为 0 时保持原样。')}</p>
  </Section>;
}

export function MonochromeMixer() {
  const grade = useSession(s=>shownAdjustments(s).grade);
  return <Section id="monochromeMixer" title={tz('Black & white mixer','黑白混合器')} initiallyCollapsed>
    <MaskCheck label={tz('Mix original colours','按原色转黑白')} on={!!grade?.monochrome}
      onChange={monochrome=>setAdjustments(a=>({...a,grade:{...a.grade,monochrome}}))}/>
    {grade?.monochrome && HSL_BANDS.map((band,i)=><ScrubSlider key={band} label={label(band)} range={[-100,100]} value={grade.mix?.[i]??0}
      onChange={v=>setAdjustments(a=>({...a,grade:{...a.grade,mix:HSL_BANDS.map((_,j)=>i===j?v:a.grade?.mix?.[j]??0)}}))}/>)}
  </Section>;
}

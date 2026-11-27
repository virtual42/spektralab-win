import { useState } from 'react';
import { Section, SegmentedSwitch, ScrubSlider, signed } from '../controls/controls';
import { tz } from '../i18n';
import { setParams, useSession } from '../state/session';
import { CurveEditor } from './CurveEditor';
import { CURVE_CHANNELS, CURVES_IDENTITY, PARAMETRIC_DEFAULT, PARAMETRIC_IDENTITY, PARAMETRIC_REGIONS, type CurveChannel } from '../shared/adjustments';

export function SceneCurveSection() {
  const [channel, setChannel] = useState<CurveChannel>('rgb'), [mode, setMode] = useState<'point' | 'parametric'>('point');
  const curves = useSession(s => s.sidecar.params.sceneCurve), p = curves.parametric?.[channel] ?? PARAMETRIC_DEFAULT;
  return <Section id="sceneCurve" title={tz('Scene EV curve', '显影前 EV 曲线')} onReset={() => setParams(q => ({ ...q, sceneCurve: structuredClone(CURVES_IDENTITY) }))}>
    <div className="row">{CURVE_CHANNELS.map((c, i) => <button key={c} className={'btn' + (c === channel ? ' primary' : '')} onClick={() => setChannel(c)}>{['RGB', tz('Luma', '亮度'), tz('Red', '红'), tz('Green', '绿'), tz('Blue', '蓝')][i]}</button>)}</div>
    <SegmentedSwitch value={mode} onChange={setMode} options={[{ value: 'point', label: tz('Point', '点曲线') }, { value: 'parametric', label: tz('Parametric', '参数曲线') }]} />
    <CurveEditor channel={channel} mode={mode} source="scene" />
    <p className="caption">{tz('The background shows the sampled distribution after scene controls and curves.', '背景显示场景调整与曲线后的采样分布。')}</p>
    {mode === 'parametric' && PARAMETRIC_REGIONS.map((key, i) => <ScrubSlider key={key} label={[tz('Shadows', '阴影'), tz('Darks', '暗调'), tz('Lights', '亮调'), tz('Highlights', '高光')][i]!} value={p[key]} range={[-100, 100]} format={signed(0)} onChange={v => setParams(q => ({ ...q, sceneCurve: { ...q.sceneCurve, parametric: { ...(q.sceneCurve.parametric ?? PARAMETRIC_IDENTITY), [channel]: { ...p, [key]: v } } } }))} />)}
    <p className="caption">{tz('Both axes: −8 to +8 EV around metered middle grey. Runs before film exposure.', '横纵轴均为测光中灰附近 −8 至 +8 EV，在胶片曝光前生效。')}</p>
  </Section>;
}

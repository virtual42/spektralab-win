import { useRef, useState } from 'react';
import { beginGesture } from '../state/session';
import { ScrubSlider, signed } from '../controls/controls';
import { tz } from '../i18n';
import type { ColorZone } from '../shared/adjustments';

export type WheelZone='master'|'shadows'|'midtones'|'highlights';
const names:Record<WheelZone,[string,string]>={master:['Overall','整体'],shadows:['Shadows','阴影'],midtones:['Midtones','中间调'],highlights:['Highlights','高光']};
export function GradingWheels({master=false,read,change}:{master?:boolean;read:(key:WheelZone)=>ColorZone;change:(key:WheelZone,patch:Partial<ColorZone>)=>void}){
  const [view,select]=useState<'three'|WheelZone>('three');
  const zones:WheelZone[] = master ? ['master','shadows','midtones','highlights'] : ['shadows','midtones','highlights'];
  const choose=(event:React.ChangeEvent<HTMLSelectElement>)=>select(event.target.value as typeof view);
  const zone=view==='three'?null:read(view);
  const update=(delta:Partial<ColorZone>)=>{ if(view!=='three') change(view,delta); };
  return <div className="grading-wheels">
    <label className="wheel-view"><span>{tz('Grading view','色轮视图')}</span>
      <select aria-label={tz('Grading view','色轮视图')} value={view} onChange={choose}>
        <option value="three">{tz('Three-way','三向')}</option>
        {zones.map(key=><option key={key} value={key}>{tz(...names[key])}</option>)}
      </select>
    </label>
    {view==='three' ? <div className="three-wheels">{(['shadows','midtones','highlights'] as const).map(key=><div key={key}>
      <HueWheel name={key} zone={read(key)} onChange={v=>change(key,v)}/>
      <button type="button" className="wheel-detail" onClick={()=>select(key)}>{tz(...names[key])}</button>
    </div>)}</div> : zone && <>
      <div className="wheel-single"><HueWheel name={view} zone={zone} onChange={update}/></div>
      <ScrubSlider label={tz('Hue','色相')} range={[0,360]} snap={15} format={v=>v.toFixed(0)+'°'} value={zone.hue} onChange={hue=>update({hue})}/>
      <ScrubSlider label={tz('Saturation','饱和度')} range={[0,100]} snap={5} value={zone.saturation*100} format={v=>v.toFixed(0)} onChange={v=>update({saturation:v/100})}/>
      <ScrubSlider label={tz('Luminance','明度')} range={[-100,100]} snap={5} value={zone.luminance*100} format={signed(0)} onChange={v=>update({luminance:v/100})}/>
    </>}
  </div>;
}

function HueWheel({ name, zone, onChange }: { name:WheelZone; zone: ColorZone; onChange: (z: Partial<ColorZone>) => void }) {
  const ref = useRef<SVGSVGElement>(null);
  const origin=useRef(zone);
  const R = 46;
  const set = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    const sat = Math.min(1, Math.hypot(dx, dy) / (r.width*R/(R*2+6)));
    const hue = ((Math.atan2(-dy, dx) * 180) / Math.PI + 360) % 360;
    const base=origin.current,factor=e.altKey?.15:1;
    onChange({hue:e.shiftKey?base.hue:(base.hue+(((hue-base.hue+540)%360)-180)*factor+360)%360,
      saturation:e.ctrlKey||e.metaKey?base.saturation:base.saturation+(sat-base.saturation)*factor});
  };
  const a = (zone.hue * Math.PI) / 180;
  return (
    <div className="wheel-face">
      <svg
        ref={ref} data-wheel={name} aria-label={tz(...names[name])}
        width={R * 2 + 6}
        height={R * 2 + 6}
        viewBox={`${-R - 3} ${-R - 3} ${R * 2 + 6} ${R * 2 + 6}`}
        onPointerDown={(e) => {
          if(e.button!==0)return;origin.current=zone;beginGesture();e.currentTarget.setPointerCapture(e.pointerId);
          set(e);
        }}
        onDoubleClick={()=>{beginGesture();onChange({hue:0,saturation:0});}}
        onPointerMove={(e) => (e.buttons & 1) && set(e)}
        style={{ cursor: 'crosshair' }}
      >
        <circle cx={zone.saturation * R * Math.cos(a)} cy={-zone.saturation * R * Math.sin(a)} r={4} fill="none" stroke="var(--knob)" strokeWidth={1.5} />
      </svg>
    </div>
  );
}

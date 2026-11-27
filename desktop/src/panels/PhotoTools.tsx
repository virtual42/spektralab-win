import { wbTrack } from '../controls/wbTrack';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ScrubSlider, Section, signed } from '../controls/controls';
import { tz } from '../i18n';
import { CurveEditor } from './CurveEditor';
import { GradingWheels, type WheelZone } from './GradingWheels';
import { MaskCheck } from './MaskToolsMenu';
import { PointColors } from './PointColors';
import { GradeGroupList } from './AdjustmentGroup';
import { groupControls, type AdjustmentGroup as Group } from '../shared/adjustmentGroups';
import { CURVE_IDENTITY, type ColorZone } from '../shared/adjustments';
import { readCapture,type CaptureGrade,type GradeKey,type PhotoGrade } from '../shared/photoGrade';
import type { LocalMask,MaskControl,MaskStage } from '../shared/localMasks';
import { setAdjustments,setDecode,shownAdjustments,shownDecode,useSession } from '../state/session';
import { updateMask } from '../state/maskTools';
import { useOutput } from '../canvas/output';
import { platform } from '../platform';

const baseLabels:Record<MaskControl,[string,string]>={
  exposure:['Exposure','曝光'],contrast:['Contrast','对比度'],brightness:['Brightness','亮度'],highlights:['Highlights','高光'],shadows:['Shadows','阴影'],
  whitePoint:['Whites','白场'],blackPoint:['Blacks','黑场'],saturation:['Saturation','饱和度'],vibrance:['Vibrance','自然饱和度'],temperature:['Temperature','色温'],tint:['Tint','色调'],
};
const labels={
  texture:['Texture','纹理'],clarity:['Clarity','清晰度'],dehaze:['Dehaze','去朦胧'],glow:['Glow','辉光'],grain:['Grain','局部颗粒'],
  sharpen:['Sharpening','输出锐化'],denoise:['Print noise smoothing','平滑印相噪点'],defringe:['Defringe','去边缘杂色'],moire:['Moiré','去摩尔纹'],
  inputNoise:['Input noise reduction','局部输入降噪'],colorize:['Colorize amount','染色量'],colorizeHue:['Colorize hue','染色色相'],
  curveSat:['Refine saturation','曲线饱和度变化'],curveShadows:['Shadow curve','曲线 · 暗部'],curveMiddle:['Midtone curve','曲线 · 中间调'],curveLights:['Highlight curve','曲线 · 亮部'],
  blend:['Blending','混合'],balance:['Balance','平衡'],roundness:['Vignette roundness','暗角圆度'],feather:['Vignette feather','暗角羽化'],protect:['Protect highlights','暗角高光保护'],
} satisfies Partial<Record<GradeKey,[string,string]>>;
const wheelFields={shadows:['shadowHue','shadowSat','shadowLum'],midtones:['middleHue','middleSat','middleLum'],highlights:['lightHue','lightSat','lightLum']} as const;
type Panels=Partial<Record<Group,ReactNode>>;
export function GradeControls({grade:g={},change,mask,stage='finished',panels={}}:{
  grade?:PhotoGrade;change:(fn:(v:PhotoGrade)=>PhotoGrade)=>void;mask?:LocalMask;stage?:MaskStage;panels?:Panels;
}){
  const [curveChannel,selectCurve]=useState<'rgb'|'red'|'green'|'blue'>('rgb');
  const localCurve=curveChannel==='rgb'?g.curve:g.channelCurves?.[curveChannel];
  const [fine,setFine]=useState(false),cb=useSession(s=>shownAdjustments(s).colorBalance);
  const scene=stage==='scene', local=!!mask;
  const set=(k:GradeKey,v:number)=>change(q=>({...q,[k]:v}));
  const sliders=(keys:(keyof typeof labels)[])=>keys.map(k=>{
    const positive=['glow','grain','denoise','defringe','moire','inputNoise','colorize','protect'].includes(k)||(!local&&k==='sharpen');
    return <ScrubSlider key={k} label={tz(...labels[k])} range={k==='colorizeHue'?[0,360]:positive||k==='blend'?[0,100]:[-100,100]}
      zero={k==='blend'?50:0} value={g[k]??(k==='blend'?50:0)} format={signed(0)} snap={1} onChange={v=>set(k,v)}/>;
  });
  const basic=(key:Group)=>mask&&groupControls[key].filter(k=>!scene||['exposure','highlights','shadows','temperature','tint'].includes(k)).map(k=>
    <ScrubSlider key={k} label={tz(...baseLabels[k])} range={k==='exposure'?[-8,8]:[-100,100]} value={mask.deltas[k]} {...(k==='temperature'||k==='tint' ? wbTrack(k) : {})} snap={k==='exposure'?.25:1}
      format={signed(k==='exposure'?2:0)} onChange={v=>updateMask(stage,mask.id,m=>({...m,deltas:{...m.deltas,[k]:v}}))}/>);
  const wheel=(zone:WheelZone):ColorZone=>{
    if(!local||zone==='master')return cb[zone];
    const [h,s,l]=wheelFields[zone];return {hue:g[h]??0,saturation:(g[s]??0)/100,luminance:(g[l]??0)/100};
  };
  const setWheel=(zone:WheelZone,v:Partial<ColorZone>)=>{
    if(!local){setAdjustments(a=>({...a,colorBalance:{...a.colorBalance,[zone]:{...a.colorBalance[zone],...v}}}));return;}
    if(zone==='master')return;
    const [h,s,l]=wheelFields[zone];change(q=>({...q,...(v.hue===undefined?{}:{[h]:v.hue}),...(v.saturation===undefined?{}:{[s]:v.saturation*100}),...(v.luminance===undefined?{}:{[l]:v.luminance*100})}));
  };
  const groups:Panels={
    tone:<>{panels.tone}{basic('tone')}</>,
    color:<>{panels.color}{basic('color')}
      {!scene&&local&&<><ScrubSlider label={tz('Hue','色相')} range={[-180,180]} value={g.localHue??0} precisionDrag={fine}
        snap={fine?.1:1} format={v=>v.toFixed(fine?1:0)+'°'} onChange={v=>set('localHue',v)}/>
        <MaskCheck label={tz('Use fine adjustment','使用色相微调')} on={fine} onChange={setFine}/>{sliders(['colorize','colorizeHue'])}</>}
    </>,
    ...(!scene ? {
      points:<PointColors grade={g} change={change} layer={mask?.id}/>,
      grading:<><GradingWheels master={!local} read={wheel} change={setWheel}/>{sliders(['blend','balance'])}</>,
      curve:<>{panels.curve}{local&&<><select aria-label="局部曲线通道" value={curveChannel} onChange={e=>selectCurve(e.target.value as typeof curveChannel)}>{(['rgb','red','green','blue'] as const).map((c,i)=><option value={c} key={c}>{['RGB','红','绿','蓝'][i]}</option>)}</select>
      <CurveEditor channel={curveChannel} local={{curve:localCurve??CURVE_IDENTITY,change:fn=>change(q=>curveChannel==='rgb'?{...q,curve:fn(q.curve??CURVE_IDENTITY)}:{...q,channelCurves:{...q.channelCurves,[curveChannel]:fn(q.channelCurves?.[curveChannel]??CURVE_IDENTITY)}})}}/>{sliders(['curveShadows','curveMiddle','curveLights'])}</>}{sliders(['curveSat'])}</>,
      effects:<>{panels.effects}{sliders(local?['texture','clarity','dehaze','glow','grain']:['texture','clarity','dehaze','glow','roundness','feather','protect'])}</>,
    } : {}),
    detail:sliders(scene?['inputNoise']:local?['sharpen','denoise','defringe','moire']:['sharpen','defringe']),
  };
  return <GradeGroupList stage={stage} layer={mask?.id} groups={groups}/>;
}
export function PhotoTools({panels}:{panels?:Panels}){
  const a=useSession(shownAdjustments);
  return <Section id="photo-finish" title={tz('Global adjustments','全局调色')}><GradeControls panels={{...panels,effects:<>
    <ScrubSlider label={tz('Vignette amount','暗角强度')} range={[-100,100]} value={a.vignette.amount} onChange={amount=>setAdjustments(q=>({...q,vignette:{...q.vignette,amount}}))}/>
    <ScrubSlider label={tz('Vignette midpoint','暗角中点')} range={[0,100]} zero={50} value={a.vignette.midpoint} onChange={midpoint=>setAdjustments(q=>({...q,vignette:{...q.vignette,midpoint}}))}/></>}} grade={a.grade} change={fn=>setAdjustments(q=>({...q,grade:fn(q.grade??{})}))}/></Section>;
}
export function CaptureTools(){
 const s=useSession(s=>s),c=shownDecode(s).capture??{},[name,setName]=useState(''),[profiles,put]=useState<Record<string,CaptureGrade>>({}),[error,setError]=useState('');
 useEffect(()=>{void platform().storeRead('Looks','camera-calibrations.json').then(v=>{if(v&&typeof v==='object')put(v as typeof profiles);}).catch(e=>setError(String(e)));},[]);
 const set=(fn:(q:CaptureGrade)=>CaptureGrade)=>setDecode(d=>({...d,capture:fn(d.capture??{})}));
 return <Section id="camera-calibration" title="输入降噪与相机校准"><ScrubSlider label="显影前常规降噪" range={[0,100]} value={c.noise??0} onChange={noise=>set(q=>({...q,noise}))}/>
 <details><summary>{tz('Advanced camera calibration','高级 · 相机原色校准')}</summary>
 {Array.from({length:6},(_,i)=><ScrubSlider key={i} label={['红','绿','蓝'][Math.floor(i/2)]+'原色'+(i%2?'饱和度':'色相')} range={[-100,100]} value={c.primaries?.[i]??0} onChange={v=>set(q=>({...q,primaries:Array.from({length:6},(_,j)=>i===j?v:q.primaries?.[j]??0)}))}/>)}
 <select aria-label="相机校准配置" value="" onChange={e=>{const p=profiles[e.target.value];if(p)set(q=>({...q,primaries:readCapture(p).primaries}));}}><option value="">选择校准配置</option>{Object.keys(profiles).map(k=><option key={k}>{k}</option>)}</select>
 <div className="row"><input aria-label="校准配置名称" placeholder="配置名称" value={name} maxLength={64} onChange={e=>setName(e.target.value)}/><button className="btn" disabled={!name.trim()} onClick={async()=>{const next={...profiles,[name.trim()]:{primaries:c.primaries??[0,0,0,0,0,0]}};try{await platform().storeWrite('Looks','camera-calibrations.json',next);put(next);setName('');setError('');}catch(e){setError(String(e));}}}>保存配置</button></div>{error&&<p role="alert">{error}</p>}</details></Section>;
}
export function Vectorscope(){const image=useOutput(),canvas=useRef<HTMLCanvasElement>(null);
 useEffect(()=>{const ctx=canvas.current?.getContext('2d');if(!ctx)return;ctx.fillStyle='#191a1c';ctx.fillRect(0,0,200,200);ctx.strokeStyle='#57585b';for(const radius of [40,80]){ctx.beginPath();ctx.arc(100,100,radius,0,2*Math.PI);ctx.stroke();}
 ctx.strokeStyle='#bb896e';ctx.beginPath();ctx.moveTo(100,100);ctx.lineTo(61,26);ctx.stroke();
 if(image){const step=Math.max(1,Math.floor(image.width*image.height/16000));for(let n=0;n<image.width*image.height;n+=step){const [r,g,b]=Array.from(image.data.subarray(n*4,n*4+3)),y=.2126*r!+.7152*g!+.0722*b!;
 const x=100+(b!-y)*.40,py=100-(r!-y)*.47;ctx.fillStyle='rgba('+r+','+g+','+b+',.36)';ctx.fillRect(x,py,1.6,1.6);}}},[image]);
 return <Section id="vectorscope" title={tz('Vectorscope','矢量示波器')}><canvas ref={canvas} width={200} height={200} aria-label="色度分布与肤色参考线" style={{width:'100%',maxWidth:230}}/><p className="caption">斜线为肤色方向，中心为中性灰。</p></Section>;}

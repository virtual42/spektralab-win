import type {Curve} from './adjustments';
import { readPointColors, type PointColor } from './pointColor';
import { clamp } from './math';

export const detailKeys = ['inputNoise','texture','clarity','dehaze','sharpen','denoise','defringe','moire','glow','grain','colorize','colorizeHue'] as const;
export const toneKeys = ['pointHue','pointSat','pointLight','curveSat','blend','balance','roundness','feather','protect','curveShadows','curveMiddle','curveLights','shadowHue','shadowSat','middleHue','middleSat','lightHue','lightSat','localHue','shadowLum','middleLum','lightLum'] as const;
export type GradeKey = typeof detailKeys[number] | typeof toneKeys[number];
export type PhotoGrade = Partial<Record<GradeKey,number>> & { swatches?:PointColor[]; curve?:Curve; channelCurves?:Partial<Record<'red'|'green'|'blue',Curve>>; sample?:number[]; tolerance?:number; monochrome?:boolean; mix?:number[] };
export type CaptureGrade = { noise?:number; primaries?:number[] };
const safe=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isFinite(v)?clamp(v,min,max):0;
export function readPhotoGrade(raw:unknown):PhotoGrade {
  const g:PhotoGrade={};if(!raw||typeof raw!=='object')return g;
  const o=raw as Record<string,unknown>;
  for(const k of [...detailKeys,...toneKeys])if(typeof o[k]==='number'&&(o[k]!==0||k==='blend'))g[k]=safe(o[k],k==='localHue'?-180:-100,k==='localHue'?180:360);
  if(Array.isArray(o.swatches))g.swatches=readPointColors(o.swatches);
  function readCurve(curve?:Curve):Curve|undefined {
    if (!Array.isArray(curve?.points) || curve.points.length<2 || curve.points.length>256) return;
    if (!curve.points.every((p,i)=>Array.isArray(p)&&p.length===2&&p.every(n=>Number.isFinite(n)&&n>=0&&n<=1)&&(!i||p[0]>curve.points[i-1]![0]))) return;
    return {points:curve.points.map(([x,y])=>[x,y])};
  }
  const all=raw as PhotoGrade, rgb=readCurve(all.curve);
  if(rgb)g.curve=rgb;
  for(const key of ['red','green','blue'] as const){
    const c=readCurve(all.channelCurves?.[key]); if(c)(g.channelCurves??={})[key]=c;
  }
  if(Array.isArray(o.sample)&&o.sample.length===3)g.sample=o.sample.map(x=>safe(x,0,1));
  if(typeof o.tolerance==='number')g.tolerance=safe(o.tolerance,.01,1);
  if(o.monochrome===true)g.monochrome=true;
  if(Array.isArray(o.mix)&&o.mix.length===8)g.mix=o.mix.map(x=>safe(x,-100,100));
  return g;
}
export function gradeActive(g?:PhotoGrade){return !!g&&(g.swatches?.some(s=>s.hue||s.saturation||s.luminance)||Object.values(g.channelCurves??{}).some(c=>c.points.some(([x,y])=>x!==y))||g.localHue||g.monochrome||g.curve?.points.some(([x,y])=>x!==y)||[...detailKeys,...toneKeys].some(k=>!!g[k]&&!k.endsWith('Hue')||k==='pointHue'&&!!g.sample&&!!g[k]));}
export function readCapture(raw:unknown):CaptureGrade{
  if(!raw||typeof raw!=='object')return {};
  const c=raw as CaptureGrade;return {noise:safe(c.noise,0,100),primaries:Array.from({length:6},(_,i)=>safe(c.primaries?.[i],-100,100))};
}
export function captureActive(c?:CaptureGrade){return !!(c?.noise||c?.primaries?.some(x=>x!==0));}

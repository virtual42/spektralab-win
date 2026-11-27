import { disabledGroups, type AdjustmentGroup } from './gradeGroupIds';
import { rasterBytes, type BrushRecipe,type MaskRecipe,type MaskRaster,type EdgeStep,type SmartRecipe } from './maskRaster';
import { gradeActive, readPhotoGrade,type PhotoGrade } from './photoGrade';
import { clamp } from './math';
export type MaskStage = 'scene' | 'finished';
export type MaskKind = 'linear' | 'radial' | 'brush' | 'raster';
export type MaskJoin = 'add' | 'subtract' | 'intersect';
export interface MaskPoint { x: number; y: number }
/** One pen-down/up gesture. Its own points never connect to another stroke. */
export interface BrushStroke {
  kind: 'brush' | 'raster'; points: MaskPoint[]; radius: number; hardness: number; flow: number;
  erase?: boolean; raster?: MaskRaster; recipe?: BrushRecipe;
}
export interface MaskPart {
  name?:string; invert?:boolean;
  groupId?:string; groupJoin?:MaskJoin; groupInvert?:boolean;
  id: string; kind: MaskKind; join: MaskJoin; on: boolean;
  raster?: MaskRaster;
  /** The first stroke uses this part's own primitive; subsequent strokes retain their settings. */
  additionalStrokes?: BrushStroke[];
  recipe?: MaskRecipe;
  depthMap?:MaskRaster;
  origin?:string;
  edgeSteps?:EdgeStep[];
  angle?: number;
  transition?: number;
  points: MaskPoint[]; radius: number; hardness: number; flow: number;
}
export const MASK_CONTROLS = ['exposure', 'contrast', 'brightness', 'highlights', 'shadows', 'blackPoint', 'whitePoint', 'saturation', 'vibrance', 'temperature', 'tint'] as const;
export type MaskControl = typeof MASK_CONTROLS[number];
export type MaskDeltas = Record<MaskControl, number>;
export const MASK_ZERO = Object.fromEntries(MASK_CONTROLS.map(k => [k, 0])) as MaskDeltas;
export interface LocalMask {
  id: string; name: string; on: boolean; opacity: number; invert: boolean; feather: number;
  amount?: number;
  disabledGroups?: AdjustmentGroup[];
  smartGroup?:SmartRecipe;
  adaptivePartIds?:string[];
  grade?: PhotoGrade;
  madeOn: { lensCorrection: boolean }; parts: MaskPart[]; deltas: MaskDeltas;
}
export const maskActs = (m: LocalMask) => m.on && (m.amount ?? 100) > 0 && m.opacity > 0 && (m.invert || m.parts.some(p => p.on)) && (gradeActive(m.grade)||MASK_CONTROLS.some(k => m.deltas[k] !== 0));
export function newMask(name: string, lensCorrection: boolean): LocalMask {
  return { id: crypto.randomUUID(), name, on: true, opacity: 1, invert: false, feather: 0, madeOn: { lensCorrection }, parts: [], deltas: { ...MASK_ZERO } };
}
/** Overlay oracle, using the same metric and product folds as the native bake. */
export function maskCoverage(m: LocalMask, uv: MaskPoint, aspect: number): number {
  const metric = { x: aspect >= 1 ? 1 : aspect, y: aspect >= 1 ? 1 / aspect : 1 };
  const point = (p: MaskPoint) => ({ x: p.x * metric.x, y: p.y * metric.y });
  const q = point(uv), smooth = (lo: number, hi: number, x: number) => { const v = clamp((x - lo) / Math.max(hi - lo, 1e-12), 0, 1); return v * v * (3 - 2 * v); };
  const combine=(a:number,b:number,join:MaskJoin)=>join==='add'?a+b-a*b:join==='subtract'?a*(1-b):a*b;
  const primitiveValue = (p: MaskPart | BrushStroke) => {
    if (!p.points.length) return 0;
    const a = point(p.points[0]!), b = point(p.points.at(-1)!);
    let value = 0;
    if(p.kind==='raster'&&p.raster){
      const r=p.raster,u=(q.x-a.x)/Math.max(b.x-a.x,1e-12),v=(q.y-a.y)/Math.max(b.y-a.y,1e-12);
      if(u>=0&&u<=1&&v>=0&&v<=1){const x=clamp(u*r.width-.5,0,r.width-1),y=clamp(v*r.height-.5,0,r.height-1),x0=Math.floor(x),y0=Math.floor(y),x1=Math.min(x0+1,r.width-1),y1=Math.min(y0+1,r.height-1);
        const bytes=rasterBytes(r), mix=(a:number,b:number,t:number)=>a+(b-a)*t,at=(x:number,y:number)=>(bytes[y*r.width+x]??0)/255;
        value=mix(mix(at(x0,y0),at(x1,y0),x-x0),mix(at(x0,y1),at(x1,y1),x-x0),y-y0)*p.flow;
      }
    }
    else if (p.kind === 'linear') {
      const dx=b.x-a.x, dy=b.y-a.y, t=((q.x-a.x)*dx+(q.y-a.y)*dy)/Math.max(dx*dx+dy*dy,1e-12);
      value=clamp(.5+(t-.5)/(p.transition??1),0,1);
    } else if (p.kind === 'radial') {
      const t=(p.angle??0)*Math.PI/180, dx=q.x-a.x, dy=q.y-a.y;
      value=1-smooth(Math.min(p.hardness,.9999),1, Math.hypot((dx*Math.cos(t)+dy*Math.sin(t))/Math.max(Math.abs(b.x-a.x),.001),
        (dy*Math.cos(t)-dx*Math.sin(t))/Math.max(Math.abs(b.y-a.y),.001)));
    }
    else {
      let distance = Math.hypot(q.x - a.x, q.y - a.y);
      for (let i = 1; i < p.points.length; i++) {
        const a = point(p.points[i - 1]!), b = point(p.points[i]!), dx = b.x - a.x, dy = b.y - a.y;
        const t = clamp(((q.x - a.x) * dx + (q.y - a.y) * dy) / Math.max(dx * dx + dy * dy, 1e-12), 0, 1);
        distance = Math.min(distance, Math.hypot(q.x - a.x - t * dx, q.y - a.y - t * dy));
      }
      value = (1 - smooth(p.radius * Math.min(p.hardness, .9999), p.radius, distance)) * p.flow;
    }
    return value;
  };
  let coverage=0,outer=0,group='',operation:MaskJoin='add',inverse=false;
  for (const p of m.parts) {
    if((p.groupId??'')!==group){
      if(group)coverage=combine(outer,inverse?1-coverage:coverage,operation);
      group=p.groupId??'';
      if(group){outer=coverage;coverage=0;operation=p.groupJoin??'add';inverse=!!p.groupInvert;}
    }
    if (!p.on || !p.points.length) continue;
    let value=primitiveValue(p);
    for (const stroke of p.additionalStrokes ?? []) {
      const alpha=primitiveValue(stroke);
      value=stroke.erase ? value*(1-alpha) : Math.max(value,Math.min(stroke.recipe?.density ?? 1,combine(value,alpha,'add')));
    }
    if(p.invert)value=1-value;
    coverage=combine(coverage,value,p.join);
  }
  if(group)coverage=combine(outer,inverse?1-coverage:coverage,operation);
  return m.opacity * (m.invert ? 1 - coverage : coverage);
}
/** Source UV, before negative framing. Radius and feather use the source long edge. */
export function decodeMasks(raw: unknown): LocalMask[] {
  if (!Array.isArray(raw)) return [];
  const number = (v: unknown, d: number, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d;
  return raw.flatMap((m): LocalMask[] => {
    if (!m || typeof m !== 'object' || typeof m.id !== 'string') return [];
    const parts: MaskPart[] = !Array.isArray(m.parts) ? [] : m.parts.slice(0, 256).flatMap((p: Record<string, unknown>): MaskPart[] => {
      if (!p || !['linear', 'radial', 'brush','raster'].includes(String(p.kind)) || !Array.isArray(p.points)) return [];
      const points = p.points.slice(0, 8192).filter(q => q && typeof q === 'object').map(q => ({ x: number(q.x, .5, p.kind==='raster'?-4:0,p.kind==='raster'?4:1), y: number(q.y, .5,p.kind==='raster'?-4:0,p.kind==='raster'?4:1) }));
      if(p.kind==='raster'&&!validRaster(p.raster))return [];
      if(p.additionalStrokes!==undefined && (!Array.isArray(p.additionalStrokes)||!p.additionalStrokes.every(validStroke))) return [];
      return [{ ...p, id: String(p.id ?? ''), kind: p.kind as MaskKind, join: ['subtract', 'intersect'].includes(String(p.join)) ? p.join as MaskJoin : 'add', on: p.on !== false,
        points, radius: number(p.radius, .04, .001, .5), hardness: number(p.hardness, .5, 0, 1), flow: number(p.flow, 1, 0, 1) }];
    });
    const deltas = Object.fromEntries(MASK_CONTROLS.map(k => [k, number(m.deltas?.[k], 0, k === 'exposure' ? -8 : -100, k === 'exposure' ? 8 : 100)])) as MaskDeltas;
    return [{ ...m, ...(m.amount !== undefined ? {amount: number(m.amount,100,0,200)} : {}), ...(m.grade?{grade:readPhotoGrade(m.grade)}:{}), disabledGroups: disabledGroups(m.disabledGroups).disabledGroups, id: m.id, name: typeof m.name === 'string' ? m.name : '', on: m.on !== false, opacity: number(m.opacity, 1, 0, 1), invert: m.invert === true,
      feather: number(m.feather, 0, 0, .2), madeOn: { lensCorrection: m.madeOn?.lensCorrection === true }, parts, deltas }];
  });
}
export function validateMaskDocument(raw: unknown): raw is LocalMask[] {
  if (!Array.isArray(raw)) return false;
  const bounded = (n: unknown, lo: number, hi: number) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
  return raw.every(m => m && typeof m === 'object' && typeof m.id === 'string' && !!m.id && typeof m.name === 'string' && typeof m.on === 'boolean' && typeof m.invert === 'boolean'
    && (m.amount === undefined || bounded(m.amount, 0, 200)) && bounded(m.opacity, 0, 1) && bounded(m.feather, 0, .2) && m.madeOn && typeof m.madeOn.lensCorrection === 'boolean'
    && MASK_CONTROLS.every(k => bounded(m.deltas?.[k], k === 'exposure' ? -8 : -100, k === 'exposure' ? 8 : 100))
    && Array.isArray(m.parts) && m.parts.length <= 256 && m.parts.every((p: MaskPart) => {
      if (!p || !['linear', 'radial', 'brush','raster'].includes(p.kind) || !['add', 'subtract', 'intersect'].includes(p.join) || typeof p.on !== 'boolean' || typeof p.id !== 'string'
        || !bounded(p.radius, .001, .5) || !bounded(p.hardness, 0, 1) || !bounded(p.flow, 0, 1) || !Array.isArray(p.points) || p.points.length > 8192) return false;
      if (p.additionalStrokes !== undefined && (!Array.isArray(p.additionalStrokes) ||
        !(p.kind==='brush'||p.recipe?.type==='brush') || !p.additionalStrokes.every(validStroke))) return false;
      if(p.kind==='raster'&&(!validRaster(p.raster)||p.points.length!==2))return false;
      return p.points.every(q => q && bounded(q.x,p.kind==='raster'?-4:0,p.kind==='raster'?4:1) && bounded(q.y,p.kind==='raster'?-4:0,p.kind==='raster'?4:1));
    })) && new Set(raw.map(m => m.id)).size === raw.length;
}

function validStroke(s: BrushStroke): boolean {
  const unit=(v:unknown)=>typeof v==='number' && Number.isFinite(v) && v>=0 && v<=1;
  return !!s && (s.kind==='brush'||s.kind==='raster') && (s.erase===undefined||typeof s.erase==='boolean')
    && unit(s.radius) && s.radius>=.001 && s.radius<=.5 && unit(s.hardness) && unit(s.flow)
    && Array.isArray(s.points) && s.points.length>0 && s.points.length<=8192
    && s.points.every(q=>q&&unit(q.x)&&unit(q.y))
    && (s.kind!=='raster'||(s.points.length===2&&validRaster(s.raster)))
    && (!s.recipe || (s.recipe.type==='brush' && unit(s.recipe.density)));
}

function validRaster(value:unknown):boolean {
  const r=value as MaskPart['raster'];return !!r&&Number.isInteger(r.width)&&Number.isInteger(r.height)&&r.width>0&&r.width<=768&&r.height>0&&r.height<=768 && Array.isArray(r.values)
    && (r.bytes === undefined ? r.values.length===r.width*r.height && r.values.every(v=>Number.isFinite(v)&&v>=0&&v<=255) :
      typeof r.bytes==='string' && r.bytes.length===4*Math.ceil(r.width*r.height/3) && /^[A-Za-z0-9+/]*={0,2}$/.test(r.bytes));
}

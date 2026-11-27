import type { MaskPart, MaskPoint } from './localMasks';
import { clamp } from './math';

export interface PixelGuide { width: number; height: number; data: Uint8Array }
export type RangeRecipe = { type: 'colour' | 'luminance'; sample: number[]; samples?:number[][]; low: number; high: number; tolerance: number; soft: number };
/** Each luminance selection starts around its own sampled brightness. */
export function defaultRange(sample: number[]) {
  const l = luminance(sample);
  return { low: Math.max(0,l-.12), high: Math.min(1,l+.12), tolerance:.1, soft:.08 };
}

export type SmartRecipe = { type: 'smart'; target: string; person?: number; classId?:number; softness?:number; points?: MaskPoint[]; prompt?: 'point' | 'box' | 'stroke'; low?: number; high?: number; deviceDepth?: boolean };
export type BrushRecipe = { type: 'brush'; path: MaskPoint[]; radius: number; hardness: number; flow: number; density: number; follow: boolean };
export type EdgeStep = { pixels:number; detail:boolean };
export type MaskRecipe = RangeRecipe | SmartRecipe | BrushRecipe;
export type MaskRaster = { width: number; height: number; values: number[]; bytes?: string };
const decoded = new WeakMap<MaskRaster, Uint8Array>();
export function rasterBytes(r: MaskRaster): Uint8Array | number[] {
  if (r.bytes === undefined) return r.values;
  const saved = decoded.get(r);
  if (saved) return saved;
  const data = Uint8Array.from(atob(r.bytes), c => c.charCodeAt(0));
  decoded.set(r, data);
  return data;
}
export function packBytes(data: Uint8Array): string {
  let result = '';
  for (let i = 0; i < data.length; i += 8192) result += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(result);
}
export function packPlane(data: Uint8Array, width: number, height: number): Pick<MaskPart, 'points' | 'raster'> {
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!data[y * width + x]) continue;
    left = Math.min(x, left); right = Math.max(x, right); top = Math.min(y, top); bottom = Math.max(y, bottom);
  }
  if (right < left) return { points: [{x: 0, y: 0}, {x: 1, y: 1}], raster: {width: 1, height: 1, values: [0]} };
  left = Math.max(0, left - 1); top = Math.max(0, top - 1); right = Math.min(width - 1, right + 1); bottom = Math.min(height - 1, bottom + 1);
  const w = right - left + 1, h = bottom - top + 1, bytes = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) bytes.set(data.subarray((y + top) * width + left, (y + top) * width + left + w), y * w);
  return { points: [{x: left / width, y: top / height}, {x: (right + 1) / width, y: (bottom + 1) / height}], raster: {width: w, height: h, values: [], bytes: packBytes(bytes)} };
}
export function rgbAt(g: PixelGuide, p: MaskPoint): number[] {
  const x = clamp(Math.floor(p.x * g.width), 0, g.width - 1), y = clamp(Math.floor(p.y * g.height), 0, g.height - 1);
  return Array.from(g.data.subarray((y * g.width + x) * 4, (y * g.width + x) * 4 + 3), v => v / 255);
}
function ramp(a: number, b: number, x: number) {
  const t = clamp((x-a)/Math.max(b-a, 1e-8), 0, 1);
  return t*t*(3-2*t);
}
export const luminance = (c: number[]) => .2126*c[0]! + .7152*c[1]! + .0722*c[2]!;
export function renderRange(g: PixelGuide, r: RangeRecipe) {
  const plane = new Uint8Array(g.width * g.height);
  for (let i = 0; i < plane.length; i++) {
    const red = g.data[4*i]!/255, green = g.data[4*i+1]!/255, blue = g.data[4*i+2]!/255;
    const l = .2126*red + .7152*green + .0722*blue;
    const d = r.type === 'colour' ? Math.min(...(r.samples??[r.sample]).map(s=>Math.hypot(red-s[0]!,green-s[1]!,blue-s[2]!)))/Math.sqrt(3) - r.tolerance :
      Math.max(r.low-l, l-r.high);
    plane[i] = Math.round(255 * (1-ramp(0, r.soft, d)));
  }
  return packPlane(plane, g.width, g.height);
}
export function renderBrush(g: PixelGuide, r: BrushRecipe) {
  const {width:w,height:h} = g, plane = new Uint8Array(w*h), radius = Math.max(.6, r.radius*Math.max(w,h));
  const stamp = (p: MaskPoint) => {
    const cx=p.x*w, cy=p.y*h, ref=r.follow?rgbAt(g,p):[0,0,0];
    for(let y=Math.max(0,Math.floor(cy-radius));y<Math.min(h,Math.ceil(cy+radius));y++) for(let x=Math.max(0,Math.floor(cx-radius));x<Math.min(w,Math.ceil(cx+radius));x++){
      const distance=Math.hypot(x+.5-cx,y+.5-cy)/radius;
      if(distance>=1) continue;
      const i=y*w+x;
      const edge=r.follow ? 1-ramp(.045,.22,Math.hypot(g.data[4*i]!/255-ref[0]!,g.data[4*i+1]!/255-ref[1]!,g.data[4*i+2]!/255-ref[2]!)) : 1;
      const alpha=(1-ramp(Math.min(.995,r.hardness),1,distance))*edge*r.flow;
      plane[i]=Math.round(plane[i]! + (255*r.density-plane[i]!)*alpha);
    }
  };
  const first=r.path[0]; if(first) stamp(first);
  let carry=0; const spacing=Math.max(.65,radius*.18);
  for(let k=1;k<r.path.length;k++){
    const a=r.path[k-1]!, b=r.path[k]!, dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx*w,dy*h);
    for(let d=spacing-carry;d<=length;d+=spacing)stamp({x:a.x+dx*d/length,y:a.y+dy*d/length});
    carry=(carry+length)%spacing;
  }
  if(r.path.length>1)stamp(r.path.at(-1)!);
  return packPlane(plane,w,h);
}

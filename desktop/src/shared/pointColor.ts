import { clamp } from './math';

export interface PointColor {
  rgb: number[];
  range: number;
  widths: number[];
  hue: number;
  saturation: number;
  luminance: number;
}
interface SwatchSettings {
  swatches?: PointColor[]; sample?: number[]; tolerance?: number;
  pointHue?: number; pointSat?: number; pointLight?: number;
}
export const MAX_SWATCHES = 8;
export function newPointColor(rgb: number[]): PointColor {
  return { rgb, range: .18, widths: [1, 1, 1], hue: 0, saturation: 0, luminance: 0 };
}
export function pointColors(g: SwatchSettings): PointColor[] {
  if (g.swatches) return g.swatches;
  return g.sample ? [{ ...newPointColor(g.sample), range: g.tolerance ?? .18, hue: g.pointHue ?? 0,
    saturation: g.pointSat ?? 0, luminance: g.pointLight ?? 0 }] : [];
}
export function readPointColors(raw: unknown): PointColor[] {
  if (!Array.isArray(raw)) return [];
  const number = (v: unknown, d: number, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d;
  return raw.slice(0, MAX_SWATCHES).flatMap(s => {
    if (!s || !Array.isArray(s.rgb) || s.rgb.length !== 3 || !s.rgb.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))) return [];
    return [{rgb: s.rgb.map((v: number) => clamp(v,0,1)), range: number(s.range,.18,.01,1),
      widths: [0,1,2].map(i => number(s.widths?.[i],1,.02,2)), hue: number(s.hue,0,-100,100),
      saturation: number(s.saturation,0,-100,100), luminance: number(s.luminance,0,-100,100)}];
  });
}
function colour(rgb: number[]) {
  const [r,g,b] = rgb as [number,number,number];
  const v=Math.max(r,g,b), low=Math.min(r,g,b), d=v-low, light=(v+low)/2;
  const sector = d === 0 ? 0 : v === r ? (g-b)/d : v === g ? 2+(b-r)/d : 4+(r-g)/d;
  const hue = (sector/6+1)%1;
  return [hue, d/Math.max(1e-7,1-Math.abs(2*light-1)), light] as const;
}
export function swatchWeight(rgb: number[], swatch: PointColor): number {
  const a=colour(rgb), b=colour(swatch.rgb), dh=Math.abs(a[0]-b[0]);
  const d=Math.hypot(2*Math.min(dh,1-dh)*Math.min(a[1],b[1])/swatch.widths[0]!,
    .45*(a[1]-b[1])/swatch.widths[1]!, .45*(a[2]-b[2])/swatch.widths[2]!);
  const t=clamp((d-.45*swatch.range)/(.55*swatch.range),0,1);
  return 1-t*t*(3-2*t);
}

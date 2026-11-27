import { disabledGroups, type AdjustmentGroup } from './gradeGroupIds';
// adjustments.ts — Layer 2: the scan-side grade (white balance on the scan,
// exposure, curves, colour balance, vignette). A port of
// `Model/Adjustments.swift`, `Model/CurveMath.swift` and the `layer2` kernel
// of `Canvas/Shaders.metal`.
//
// The native host applies Layer 2 in encoded ProPhoto RGB on the GPU.
// `applyLayer2` below remains the CPU reference for tests and the browser
// mock; the canvas shader retains it for legacy unprocessed frames.
// Order is fixed:
//
//   white balance → exposure/contrast/brightness → highlights/shadows
//   → black/white point → saturation → vibrance → HSL → channel mixer
//   → colour balance → curves (parametric then point) → vignette
// New colour/curve rules follow Mac 2.4.1 (f61769b), Adjustments.swift,
// CurveMath.swift and Layer2Kernel.swift. The Windows working space stays put.

import { gradeActive, readPhotoGrade, type PhotoGrade } from './photoGrade';
import { decodeMasks, maskActs, type LocalMask } from './localMasks';
import { decodeWatermarks, type Watermark } from './watermarks';
import { clamp } from './math';

export interface ColorZone {
  hue: number;
  saturation: number;
  luminance: number;
}
export interface ColorBalance {
  master: ColorZone;
  shadows: ColorZone;
  midtones: ColorZone;
  highlights: ColorZone;
}
export interface Vignette {
  amount: number;
  midpoint: number;
}
export type CurvePoint = [number, number];
export interface Curve {
  points: CurvePoint[];
}
export type CurveChannel = 'rgb' | 'luma' | 'red' | 'green' | 'blue';
export const CURVE_CHANNELS: CurveChannel[] = ['rgb', 'luma', 'red', 'green', 'blue'];
export const PARAMETRIC_REGIONS = ['shadows', 'darks', 'lights', 'highlights'] as const;
export const PARAMETRIC_SPLITS = ['shadowSplit', 'midtoneSplit', 'highlightSplit'] as const;
export interface ParametricCurve {
  shadows: number; darks: number; lights: number; highlights: number;
  shadowSplit: number; midtoneSplit: number; highlightSplit: number;
}
export type ParametricSet = Record<CurveChannel, ParametricCurve>;
export const PARAMETRIC_DEFAULT: ParametricCurve = {
  shadows: 0, darks: 0, lights: 0, highlights: 0,
  shadowSplit: 0.25, midtoneSplit: 0.5, highlightSplit: 0.75,
};
export const PARAMETRIC_IDENTITY = Object.fromEntries(CURVE_CHANNELS.map(k => [k, { ...PARAMETRIC_DEFAULT }])) as ParametricSet;
export type CurveSet = Record<CurveChannel, Curve> & { parametric?: ParametricSet };
export const HSL_BANDS = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'] as const;
export type HSLBand = (typeof HSL_BANDS)[number];
export type HSLSet = Record<HSLBand, ColorZone>;
export const MIXER_CHANNELS = ['red', 'green', 'blue'] as const;
export type MixerChannel = (typeof MIXER_CHANNELS)[number];
export type ChannelMixer = Record<MixerChannel, Record<MixerChannel, number>>;
export const HSL_DEFAULT = Object.fromEntries(HSL_BANDS.map(k => [k, { hue: 0, saturation: 0, luminance: 0 }])) as HSLSet;
export const MIXER_DEFAULT: ChannelMixer = {
  red: { red: 0, green: 0, blue: 0 }, green: { red: 0, green: 0, blue: 0 }, blue: { red: 0, green: 0, blue: 0 },
};

export interface Adjustments {
  disabledGroups?: AdjustmentGroup[];
  grade?:PhotoGrade;
  masks: LocalMask[];
  watermarks: Watermark[];
  enabled: boolean;
  temperature: number;
  tint: number;
  exposure: number;
  contrast: number;
  brightness: number;
  saturation: number;
  vibrance: number;
  hsl: HSLSet;
  channelMixer: ChannelMixer;
  highlights: number;
  shadows: number;
  blackPoint: number;
  whitePoint: number;
  curves: CurveSet;
  colorBalance: ColorBalance;
  vignette: Vignette;
}

const ZONE: ColorZone = { hue: 0, saturation: 0, luminance: 0 };
export const CURVE_IDENTITY: Curve = {
  points: [
    [0, 0],
    [1, 1],
  ],
};
export const CURVES_IDENTITY: CurveSet = {
  rgb: CURVE_IDENTITY,
  luma: CURVE_IDENTITY,
  red: CURVE_IDENTITY,
  green: CURVE_IDENTITY,
  blue: CURVE_IDENTITY,
  parametric: PARAMETRIC_IDENTITY,
};
export const ADJUSTMENTS_DEFAULT: Adjustments = {
  masks: [],
  watermarks: [],
  enabled: true,
  temperature: 0,
  tint: 0,
  exposure: 0,
  contrast: 0,
  brightness: 0,
  saturation: 0,
  vibrance: 0,
  hsl: HSL_DEFAULT,
  channelMixer: MIXER_DEFAULT,
  highlights: 0,
  shadows: 0,
  blackPoint: 0,
  whitePoint: 0,
  curves: CURVES_IDENTITY,
  colorBalance: { master: ZONE, shadows: ZONE, midtones: ZONE, highlights: ZONE },
  vignette: { amount: 0, midpoint: 50 },
};

export const curveIsIdentity = (c: Curve) =>
  c.points.length === 2 && c.points[0]![0] === 0 && c.points[0]![1] === 0 && c.points[1]![0] === 1 && c.points[1]![1] === 1;
export const parametricIsNeutral = (p: ParametricCurve) => PARAMETRIC_REGIONS.every(k => p[k] === 0);
export const curvesIdentity = (s: CurveSet) => CURVE_CHANNELS.every((k) => curveIsIdentity(s[k]) && parametricIsNeutral(s.parametric?.[k] ?? PARAMETRIC_DEFAULT));
export const hslIsNeutral = (s: HSLSet) => HSL_BANDS.every(k => s[k].hue === 0 && s[k].saturation === 0 && s[k].luminance === 0);
export const mixerIsNeutral = (s: ChannelMixer) => MIXER_CHANNELS.every(k => MIXER_CHANNELS.every(c => s[k][c] === 0));
export const zoneNeutral = (z: ColorZone) => z.saturation === 0 && z.luminance === 0;

export function isNeutral(a: Adjustments): boolean {
  return (
    !gradeActive(a.grade) && !(a.masks ?? []).some(maskActs) &&
    !a.watermarks.some(m => m.enabled && m.opacity > 0) &&
    a.temperature === 0 &&
    a.tint === 0 &&
    a.exposure === 0 &&
    a.contrast === 0 &&
    a.brightness === 0 &&
    a.saturation === 0 &&
    a.vibrance === 0 && hslIsNeutral(a.hsl) && mixerIsNeutral(a.channelMixer) &&
    a.highlights === 0 &&
    a.shadows === 0 &&
    a.blackPoint === 0 &&
    a.whitePoint === 0 &&
    curvesIdentity(a.curves) &&
    zoneNeutral(a.colorBalance.master) &&
    zoneNeutral(a.colorBalance.shadows) &&
    zoneNeutral(a.colorBalance.midtones) &&
    zoneNeutral(a.colorBalance.highlights) &&
    a.vignette.amount === 0
  );
}

// ------------------------------------------------------------------ curves

/** Monotone cubic (Fritsch–Carlson), as CurveMath.swift `evaluate`. */
export function evaluateCurve(c: Curve, x: number): number {
  const p = c.points;
  const n = p.length;
  if (n < 2) return x;
  if (x <= p[0]![0]) return p[0]![1];
  if (x >= p[n - 1]![0]) return p[n - 1]![1];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = Math.max(p[i + 1]![0] - p[i]![0], 1e-6);
    d.push((p[i + 1]![1] - p[i]![1]) / dx);
  }
  const m: number[] = new Array(n).fill(0);
  m[0] = d[0]!;
  m[n - 1] = d[n - 2]!;
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) continue;
    const a = m[i]! / d[i]!;
    const b = m[i + 1]! / d[i]!;
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i]!;
      m[i + 1] = t * b * d[i]!;
    }
  }
  let i = 0;
  while (i < n - 2 && x > p[i + 1]![0]) i++;
  const h = Math.max(p[i + 1]![0] - p[i]![0], 1e-6);
  const t = (x - p[i]![0]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  const y =
    (2 * t3 - 3 * t2 + 1) * p[i]![1] +
    (t3 - 2 * t2 + t) * h * m[i]! +
    (-2 * t3 + 3 * t2) * p[i + 1]![1] +
    (t3 - t2) * h * m[i + 1]!;
  return clamp(y, 0, 1);
}

export const CURVE_TABLE_SIZE = 256;

/** Mac's four-region curve: fixed ends, monotone control points, 5% split gap. */
export function parametricCurve(p: ParametricCurve): Curve {
  if (parametricIsNeutral(p)) return CURVE_IDENTITY;
  const s = [0, p.shadowSplit, p.midtoneSplit, p.highlightSplit, 1];
  const offsets = PARAMETRIC_REGIONS.map((k, i) => p[k] / 100 * (s[i + 1]! - s[i]!) / 2);
  const points: CurvePoint[] = [[0, 0]];
  for (let i = 0; i < 4; i++) {
    const mid = (s[i]! + s[i + 1]!) / 2;
    points.push([mid, mid + offsets[i]!]);
    if (i < 3) points.push([s[i + 1]!, s[i + 1]! + (offsets[i]! + offsets[i + 1]!) / 2]);
  }
  points.push([1, 1]);
  let floor = 0;
  return { points: points.map(([x, y]) => [x, floor = Math.max(floor, clamp(y, 0, 1))]) };
}

export function setParametricSplit(p: ParametricCurve, key: (typeof PARAMETRIC_SPLITS)[number], value: number): ParametricCurve {
  const i = PARAMETRIC_SPLITS.indexOf(key);
  const lo = i === 0 ? 0.05 : p[PARAMETRIC_SPLITS[i - 1]!] + 0.05;
  const hi = i === 2 ? 0.95 : p[PARAMETRIC_SPLITS[i + 1]!] - 0.05;
  return { ...p, [key]: clamp(value, lo, hi) };
}

/** Five rows of 256: rgb, luma, red, green, blue (the shader's layout). */
export function curveTables(s: CurveSet, size = CURVE_TABLE_SIZE): Float32Array {
  const out = new Float32Array(size * 5);
  CURVE_CHANNELS.forEach((ch, row) => {
    const p = s.parametric?.[ch] ?? PARAMETRIC_DEFAULT;
    const pc = parametricIsNeutral(p) ? null : parametricCurve(p);
    for (let i = 0; i < size; i++) {
      const x = i / (size - 1);
      out[row * size + i] = evaluateCurve(s[ch], pc ? evaluateCurve(pc, x) : x);
    }
  });
  return out;
}

export function insertPoint(c: Curve, x: number, y: number): { curve: Curve; index: number } {
  const q: CurvePoint = [clamp(x, 0, 1), clamp(y, 0, 1)];
  let i = c.points.findIndex((p) => p[0] > q[0]);
  if (i < 0) i = c.points.length;
  const points = [...c.points.slice(0, i), q, ...c.points.slice(i)];
  return { curve: { points }, index: i };
}

export function movePoint(c: Curve, i: number, x: number, y: number): Curve {
  if (i < 0 || i >= c.points.length) return c;
  const points = c.points.map((p) => [p[0], p[1]] as CurvePoint);
  let qx = clamp(x, 0, 1);
  const qy = clamp(y, 0, 1);
  if (i === 0) qx = 0;
  else if (i === points.length - 1) qx = 1;
  else {
    const lo = points[i - 1]![0] + 0.01;
    const hi = points[i + 1]![0] - 0.01;
    qx = clamp(qx, Math.min(lo, hi), Math.max(lo, hi));
  }
  points[i] = [qx, qy];
  return { points };
}

export function removePoint(c: Curve, i: number): Curve {
  if (c.points.length <= 2 || i <= 0 || i >= c.points.length - 1) return c;
  return { points: c.points.filter((_, j) => j !== i) };
}

// ---------------------------------------------------------------- uniforms

/** `pow(0.18, 1/1.8)` — mid-grey through ROMM γ1.8 (RFC-018 D1). */
export const PROPHOTO_MID_GREY = 0.3857;
/** The same through the sRGB curve — what the canvas's sRGB frame carries. */
export const SRGB_MID_GREY = 0.4614;

export interface Layer2Uniforms {
  vibrance: number;
  hslActive: boolean;
  hslHue: number[];
  hslSat: number[];
  hslLum: number[];
  mixerActive: boolean;
  mixer: number[];
  wbGain: [number, number, number];
  exposureGain: number;
  contrast: number;
  brightness: number;
  saturation: number;
  highlights: number;
  shadows: number;
  blackPoint: number;
  whitePoint: number;
  cbSpread:number; cbBalance:number;
  cbMaster: [number, number, number];
  cbShadows: [number, number, number];
  cbMidtones: [number, number, number];
  cbHighlights: [number, number, number];
  cbLum: [number, number, number, number];
  vignetteAmount: number;
  vignetteMidpoint: number;
  midGrey: number;
  curvesActive: boolean;
  enabled: boolean;
}

function zoneOffset(z: ColorZone): [number, number, number] {
  const channel=(n:number)=>clamp(Math.abs(((z.hue/60+n)%6+6)%6-3)-1,0,1);
  const r=channel(0),g=channel(4),b=channel(2),l=luma(r,g,b),s=.24*z.saturation;
  return [(r-l)*s,(g-l)*s,(b-l)*s];
}

/**
 * The per-frame uniform block. `midGrey` follows the encoding of the pixels
 * the grade runs on: the canvas shows sRGB-encoded frames (the host's
 * `display: "srgb"`), an export grades the recipe's space.
 */
export function layer2Uniforms(a: Adjustments, midGrey = SRGB_MID_GREY): Layer2Uniforms {
  const t = a.temperature / 100;
  const g = a.tint / 100;
  const cb = a.colorBalance;
  return {
    vibrance: a.vibrance / 100,
    hslActive: !hslIsNeutral(a.hsl),
    hslHue: HSL_BANDS.map(k => a.hsl[k].hue * Math.PI / 600),
    hslSat: HSL_BANDS.map(k => a.hsl[k].saturation / 100),
    hslLum: HSL_BANDS.map(k => a.hsl[k].luminance / 100),
    mixerActive: !mixerIsNeutral(a.channelMixer),
    mixer: MIXER_CHANNELS.flatMap((row, i) => MIXER_CHANNELS.map((col, j) => a.channelMixer[row][col] / 100 + (i === j ? 1 : 0))),
    wbGain: [1 + 0.18 * t, 1 - 0.12 * g, 1 - 0.18 * t],
    exposureGain: Math.pow(2, a.exposure),
    contrast: a.contrast / 100,
    brightness: a.brightness / 100,
    saturation: 1 + a.saturation / 100,
    highlights: a.highlights / 100,
    shadows: a.shadows / 100,
    blackPoint: a.blackPoint / 100,
    whitePoint: a.whitePoint / 100,
    cbSpread:.19+.51*clamp((a.grade?.blend??50)/100,0,1),cbBalance:.38*(a.grade?.balance??0)/100,
    cbMaster: zoneOffset(cb.master),
    cbShadows: zoneOffset(cb.shadows),
    cbMidtones: zoneOffset(cb.midtones),
    cbHighlights: zoneOffset(cb.highlights),
    cbLum: [cb.master.luminance * 0.35, cb.shadows.luminance * 0.35, cb.midtones.luminance * 0.35, cb.highlights.luminance * 0.35],
    vignetteAmount: a.vignette.amount / 100,
    vignetteMidpoint: a.vignette.midpoint / 100,
    midGrey,
    curvesActive: !curvesIdentity(a.curves),
    enabled: a.enabled,
  };
}

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const sat = (v: number) => clamp(v, 0, 1);

export function tonePosition(l: number, midGrey: number): number {
  let m = sat(midGrey);
  if (m <= 0 || m >= 1) m = 0.5;
  return l <= m ? (0.5 * l) / m : 0.5 + (0.5 * (l - m)) / (1 - m);
}

/** `layer2Tone` — steps 1–6. In/out: one pixel, encoded 0…1. */
export function layer2Tone(c: [number, number, number], u: Layer2Uniforms): [number, number, number] {
  let [r, g, b] = c;
  r *= u.wbGain[0];
  g *= u.wbGain[1];
  b *= u.wbGain[2];
  if (u.exposureGain !== 1) {
    r = Math.pow(Math.pow(Math.max(r, 0), 2.2) * u.exposureGain, 1 / 2.2);
    g = Math.pow(Math.pow(Math.max(g, 0), 2.2) * u.exposureGain, 1 / 2.2);
    b = Math.pow(Math.pow(Math.max(b, 0), 2.2) * u.exposureGain, 1 / 2.2);
  }
  if (u.contrast !== 0) {
    const k = 1 + u.contrast * 1.2;
    r = (r - u.midGrey) * k + u.midGrey;
    g = (g - u.midGrey) * k + u.midGrey;
    b = (b - u.midGrey) * k + u.midGrey;
  }
  if (u.brightness !== 0) {
    const e = 1 / (1 + u.brightness * 0.8);
    r = Math.pow(Math.max(r, 0), e);
    g = Math.pow(Math.max(g, 0), e);
    b = Math.pow(Math.max(b, 0), e);
  }
  let l = tonePosition(luma(r, g, b), u.midGrey);
  if (u.shadows !== 0) {
    let w = 1 - l;
    w = w * w;
    r += u.shadows * 0.25 * w * (1 - r);
    g += u.shadows * 0.25 * w * (1 - g);
    b += u.shadows * 0.25 * w * (1 - b);
  }
  if (u.highlights !== 0) {
    const w = l * l;
    const k = u.highlights * 0.25 * w;
    if (u.highlights > 0) {
      r += k * (1 - r);
      g += k * (1 - g);
      b += k * (1 - b);
    } else {
      r += k * r;
      g += k * g;
      b += k * b;
    }
  }
  function endpoints(v:number){
    const lifted=v+u.blackPoint*.4*(1-clamp(v,0,1))**2;
    return lifted+u.whitePoint*.4*clamp(lifted,0,1)**2;
  }
  r=endpoints(r);g=endpoints(g);b=endpoints(b);

  l = luma(r, g, b);
  r = l + (r - l) * u.saturation;
  g = l + (g - l) * u.saturation;
  b = l + (b - l) * u.saturation;
  [r, g, b] = additionalColour([r, g, b], u);
  return [r,g,b];
}

/** Mac 2.4.1 colour-circle operations. Called only after ordinary saturation. */
export function additionalColour(rgb: [number, number, number], u: Layer2Uniforms): [number, number, number] {
  let [r, g, b] = rgb;
  if (u.vibrance !== 0) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const saturation = mx > 1e-4 ? sat((mx - mn) / mx) : 0;
    const l = luma(r, g, b), k = Math.max(1 + u.vibrance * (1 - saturation), 0);
    r = l + (r - l) * k; g = l + (g - l) * k; b = l + (b - l) * k;
  }
  if (u.hslActive) {
    const l = luma(r, g, b), px = r - 0.5 * (g + b), py = 0.8660254 * (g - b);
    const chroma = Math.hypot(px, py);
    if (chroma >= 1e-6) {
      const h = (Math.atan2(py, px) * 180 / Math.PI + 360) % 360;
      const centres = [0, 30, 60, 120, 180, 240, 270, 300, 360];
      let i = 0; while (i < 7 && h >= centres[i + 1]!) i++;
      const j = (i + 1) % 8, w = smoothstep(centres[i]!, centres[i + 1]!, h);
      const mix = (values: number[]) => values[i]! * (1 - w) + values[j]! * w;
      const turn = mix(u.hslHue), scale = Math.max(1 + mix(u.hslSat), 0);
      const x = (px * Math.cos(turn) - py * Math.sin(turn)) * scale;
      const q = (px * Math.sin(turn) + py * Math.cos(turn)) * scale / 0.8660254;
      const s = -2 * 0.2126 * x - (0.7152 - 0.0722) * q;
      const lift = 1 + 0.5 * mix(u.hslLum) * smoothstep(0, 0.2, chroma);
      r = (l + x + 0.5 * s) * lift; g = (l + 0.5 * (s + q)) * lift; b = (l + 0.5 * (s - q)) * lift;
    }
  }
  if (u.mixerActive) {
    const row = (i: number) => u.mixer[i]! * r + u.mixer[i + 1]! * g + u.mixer[i + 2]! * b;
    return [row(0), row(3), row(6)];
  }
  return [r, g, b];
}

function lookup(tables: Float32Array, x: number, row: number): number {
  // Linear between table entries, clamped — the shader's linear sampler.
  const n = CURVE_TABLE_SIZE;
  const f = sat(x) * (n - 1);
  const i = Math.floor(f);
  const j = Math.min(i + 1, n - 1);
  const t = f - i;
  return tables[row * n + i]! * (1 - t) + tables[row * n + j]! * t;
}

function smoothstep(e0: number, e1: number, x: number) {
  const t = sat((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * One pixel through the whole layer (steps 1–9), `suv` its place on the
 * *print* (the vignette is the print's, before geometry — as the canvas
 * shader and the Mac's `layer2` kernel do).
 */
export function layer2Pixel(
  rgb: [number, number, number],
  u: Layer2Uniforms,
  tables: Float32Array | null,
  sx: number,
  sy: number,
): [number, number, number] {
  if (!u.enabled) return rgb;
  let [r, g, b] = layer2Tone(rgb, u);
  if (tables) {
    r = sat(r);
    g = sat(g);
    b = sat(b);
    const ly = luma(r, g, b);
    const ly2 = lookup(tables, ly, 1);
    const k = ly > 1e-4 ? ly2 / ly : 1;
    r = sat(r * k);
    g = sat(g * k);
    b = sat(b * k);
    r = lookup(tables, r, 0);
    g = lookup(tables, g, 0);
    b = lookup(tables, b, 0);
    r = lookup(tables, r, 2);
    g = lookup(tables, g, 3);
    b = lookup(tables, b, 4);
  }
  if (u.vignetteAmount !== 0) {
    const d = Math.hypot((sx - 0.5) * 2, (sy - 0.5) * 2);
    const fall = smoothstep(u.vignetteMidpoint * 1.2, 1.5, d);
    const k = 1 + u.vignetteAmount * fall * 0.9;
    r *= k;
    g *= k;
    b *= k;
  }
  const key=sat(luma(r,g,b)+u.cbBalance);
  const weights=[0,.5,1].map(center=>Math.exp(-.5*((center-key)/u.cbSpread)**2));
  const sum=weights[0]!+weights[1]!+weights[2]!, wS=weights[0]!/sum,wM=weights[1]!/sum,wH=weights[2]!/sum;
  const lift=u.cbLum[0]+u.cbLum[1]*wS+u.cbLum[2]*wM+u.cbLum[3]*wH;
  const tint=(k:0|1|2)=>lift+u.cbMaster[k]+u.cbShadows[k]*wS+u.cbMidtones[k]*wM+u.cbHighlights[k]*wH;
  r+=tint(0);g+=tint(1);b+=tint(2);
  return [sat(r), sat(g), sat(b)];
}

/** The whole layer on an RGBA float buffer (0…1), in place — a print, before geometry. */
export function applyLayer2(data: Float32Array, width: number, height: number, a: Adjustments, midGrey: number): void {
  const u = layer2Uniforms(a, midGrey);
  if (!u.enabled) return;
  const tables = u.curvesActive ? curveTables(a.curves) : null;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const [r, g, b] = layer2Pixel([data[i]!, data[i + 1]!, data[i + 2]!], u, tables, (x + 0.5) / width, (y + 0.5) / height);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const bounded = (v: unknown, d = 0, lo = -100, hi = 100) => clamp(num(v, d), lo, hi);

function decodeParametric(v: unknown): ParametricCurve {
  const o = obj(v);
  const shadowSplit = bounded(o.shadowSplit, 0.25, 0.05, 0.85);
  const midtoneSplit = bounded(o.midtoneSplit, 0.5, shadowSplit + 0.05, 0.9);
  const highlightSplit = bounded(o.highlightSplit, 0.75, midtoneSplit + 0.05, 0.95);
  return { shadows: bounded(o.shadows), darks: bounded(o.darks), lights: bounded(o.lights), highlights: bounded(o.highlights),
    shadowSplit, midtoneSplit, highlightSplit };
}

function decodeCurve(v: unknown): Curve {
  const pts = obj(v).points;
  if (!Array.isArray(pts) || pts.length < 2) return CURVE_IDENTITY;
  const points: CurvePoint[] = [];
  for (const p of pts) {
    // Swift encodes CGPoint as [x, y]; accept {x, y} too.
    if (Array.isArray(p) && p.length === 2) points.push([num(p[0], 0), num(p[1], 0)]);
    else if (p && typeof p === 'object') points.push([num((p as Record<string, unknown>).x, 0), num((p as Record<string, unknown>).y, 0)]);
  }
  return points.length >= 2 ? { points } : CURVE_IDENTITY;
}

function decodeZone(v: unknown): ColorZone {
  const o = obj(v);
  return { hue: num(o.hue, 0), saturation: num(o.saturation, 0), luminance: num(o.luminance, 0) };
}

export function decodeAdjustments(raw: unknown): Adjustments {
  const o = obj(raw);
  const d = ADJUSTMENTS_DEFAULT;
  const c = obj(o.curves);
  const cb = obj(o.colorBalance);
  const v = obj(o.vignette);
  const hsl = obj(o.hsl), mixer = obj(o.channelMixer), parametric = obj(c.parametric);
  return {
    ...(o.grade?{grade:readPhotoGrade(o.grade)}:{}),
    ...disabledGroups(o.disabledGroups),
    masks: decodeMasks(o.masks),
    watermarks: decodeWatermarks(o.watermarks),
    enabled: typeof o.enabled === 'boolean' ? o.enabled : true,
    temperature: num(o.temperature, d.temperature),
    tint: num(o.tint, d.tint),
    exposure: num(o.exposure, d.exposure),
    contrast: num(o.contrast, d.contrast),
    brightness: num(o.brightness, d.brightness),
    saturation: num(o.saturation, d.saturation),
    vibrance: bounded(o.vibrance),
    hsl: Object.fromEntries(HSL_BANDS.map(k => {
      const v = obj(hsl[k]);
      return [k, { hue: bounded(v.hue), saturation: bounded(v.saturation), luminance: bounded(v.luminance) }];
    })) as HSLSet,
    channelMixer: Object.fromEntries(MIXER_CHANNELS.map(k => [k,
      Object.fromEntries(MIXER_CHANNELS.map(c => [c, bounded(obj(mixer[k])[c])])),
    ])) as ChannelMixer,
    highlights: num(o.highlights, d.highlights),
    shadows: num(o.shadows, d.shadows),
    blackPoint: num(o.blackPoint, d.blackPoint),
    whitePoint: num(o.whitePoint, d.whitePoint),
    curves: {
      rgb: decodeCurve(c.rgb),
      luma: decodeCurve(c.luma),
      red: decodeCurve(c.red),
      green: decodeCurve(c.green),
      blue: decodeCurve(c.blue),
      parametric: Object.fromEntries(CURVE_CHANNELS.map(k => [k, decodeParametric(parametric[k])])) as ParametricSet,
    },
    colorBalance: {
      master: decodeZone(cb.master),
      shadows: decodeZone(cb.shadows),
      midtones: decodeZone(cb.midtones),
      highlights: decodeZone(cb.highlights),
    },
    vignette: { amount: num(v.amount, 0), midpoint: num(v.midpoint, 50) },
  };
}

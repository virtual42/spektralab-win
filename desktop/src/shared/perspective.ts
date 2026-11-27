import { clamp } from './math';
import type { Point, Size } from './geometry';
export type Matrix3 = number[];
export const MATRIX_IDENTITY: Matrix3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
export function multiplyMatrix(a: Matrix3, b: Matrix3): Matrix3 {
  const r = new Array<number>(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[3 * i + j]! += a[3 * i + k]! * b[3 * k + j]!;
  return r;
}
export function inverseMatrix(a: Matrix3): Matrix3 {
  const [v, w, x, y, z, t, u, s, r] = a as [number, number, number, number, number, number, number, number, number];
  const b = [z * r - t * s, x * s - w * r, w * t - x * z, t * u - y * r, v * r - x * u, x * y - v * t, y * s - z * u, w * u - v * s, v * z - w * y];
  const det = v * b[0]! + w * b[3]! + x * b[6]!;
  return b.map(n => n / det);
}
export function project(m: Matrix3, p: Point): Point {
  const z = m[6]! * p.x + m[7]! * p.y + m[8]!;
  return { x: (m[0]! * p.x + m[1]! * p.y + m[2]!) / z, y: (m[3]! * p.x + m[4]! * p.y + m[5]!) / z };
}
/** Corrected UV → source UV, matching Mac's recentered camera rotation and safe fill. */
export function keystone(vertical: number, horizontal: number, size: Size): Matrix3 {
  if (!vertical && !horizontal) return MATRIX_IDENTITY;
  const edge = Math.max(size.width, size.height, 1), w = Math.max(size.width, 1) / edge, h = Math.max(size.height, 1) / edge, cx = w / 2, cy = h / 2;
  const k = [1, 0, cx, 0, 1, cy, 0, 0, 1], a = clamp(vertical, -30, 30) * Math.PI / 180, b = clamp(horizontal, -30, 30) * Math.PI / 180;
  const rx = [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)], ry = [Math.cos(b), 0, Math.sin(b), 0, 1, 0, -Math.sin(b), 0, Math.cos(b)];
  const turned = multiplyMatrix(multiplyMatrix(multiplyMatrix(k, rx), ry), inverseMatrix(k)), center = project(turned, { x: cx, y: cy });
  const undo = inverseMatrix(multiplyMatrix([1, 0, cx - center.x, 0, 1, cy - center.y, 0, 0, 1], turned));
  const corners = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  const inside = (s: number) => corners.every(p => {
    const x = cx + s * (p.x - cx), y = cy + s * (p.y - cy), z = undo[6]! * x + undo[7]! * y + undo[8]!, q = project(undo, { x, y });
    return z > 1e-9 && q.x >= -1e-10 && q.y >= -1e-10 && q.x <= w + 1e-10 && q.y <= h + 1e-10;
  });
  let fill = 1;
  if (!inside(1)) { let lo = 0, hi = 1; for (let i = 0; i < 48; i++) { const mid = (lo + hi) / 2; if (inside(mid)) lo = mid; else hi = mid; } fill = Math.max(lo, .001); }
  return multiplyMatrix(multiplyMatrix(multiplyMatrix([1 / w, 0, 0, 0, 1 / h, 0, 0, 0, 1], undo), [fill, 0, cx * (1 - fill), 0, fill, cy * (1 - fill), 0, 0, 1]), [w, 0, 0, 0, h, 0, 0, 0, 1]);
}
/** Two source lines that should be parallel: solve one camera-axis angle. */
export function solveGuides(points: Point[], axis: 'vertical' | 'horizontal', size: Size, other = 0): number | null {
  if (points.length !== 4) return null;
  for (const i of [0, 2]) if (Math.hypot((points[i + 1]!.x - points[i]!.x) * size.width, (points[i + 1]!.y - points[i]!.y) * size.height) < 12) return null;
  const cost = (angle: number) => {
    const m = inverseMatrix(keystone(axis === 'vertical' ? angle : other, axis === 'horizontal' ? angle : other, size)), p = points.map(q => project(m, q));
    const angleOf = (i: number) => Math.atan2((p[i + 1]!.y - p[i]!.y) * size.height, (p[i + 1]!.x - p[i]!.x) * size.width);
    return Math.sin(angleOf(0) - angleOf(2)) ** 2;
  };
  let best = 0; for (let a = -30; a <= 30; a += 1) if (cost(a) < cost(best)) best = a;
  let lo = Math.max(-30, best - 1), hi = Math.min(30, best + 1);
  for (let i = 0; i < 30; i++) { const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3; if (cost(a) < cost(b)) hi = b; else lo = a; }
  return (lo + hi) / 2;
}

export interface Watermark {
  id: string; name: string; path: string; enabled: boolean; stage: 'base' | 'post';
  x: number; y: number; scale: number; rotation: number; opacity: number;
}
export interface WatermarkAsset { id: string; name: string; path: string }
export const WATERMARK_DEFAULT = { x: .5, y: .5, scale: .25, rotation: 0, opacity: 1 };
export function watermarkLayer(asset: WatermarkAsset): Watermark {
  return { ...asset, id: crypto.randomUUID(), enabled: true, stage: 'post', ...WATERMARK_DEFAULT };
}
export function decodeWatermarks(value: unknown): Watermark[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 16).flatMap((item): Watermark[] => {
    if (!item || typeof item !== 'object') return [];
    const o = item as Record<string, unknown>;
    if (typeof o.path !== 'string' || !o.path || typeof o.id !== 'string') return [];
    const num = (key: string, fallback: number, min: number, max: number) => typeof o[key] === 'number' && Number.isFinite(o[key]) ? Math.max(min, Math.min(max, o[key] as number)) : fallback;
    return [{ ...o, id: o.id, path: o.path, name: typeof o.name === 'string' ? o.name : 'PNG', enabled: o.enabled !== false,
      stage: o.stage === 'base' ? 'base' : 'post', x: num('x', .5, -1, 2), y: num('y', .5, -1, 2),
      scale: num('scale', .25, .001, 4), rotation: num('rotation', 0, -360, 360), opacity: num('opacity', 1, 0, 1) }];
  });
}

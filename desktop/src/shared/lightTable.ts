import { tl } from '../i18n';
import type { LightTable, TablePlacement } from './library';
export function contactSheet(table: LightTable, margin = 10, gap = 5): LightTable {
  const n = table.placements.length; if (!n) return table;
  const columns = Math.max(1, Math.ceil(Math.sqrt(n * table.width / table.height))), rows = Math.ceil(n / columns);
  const w = (table.width - 2 * margin - gap * (columns - 1)) / columns, h = (table.height - 2 * margin - gap * (rows - 1)) / rows;
  if (w <= 0 || h <= 0) throw new Error(tl("纸张过小，无法容纳这些照片"));
  return { ...table, placements: table.placements.map((p, i) => {
    const scale = Math.min(w / p.width, h / p.height);
    return { ...p, x: margin + (i % columns) * (w + gap) + w / 2, y: margin + Math.floor(i / columns) * (h + gap) + h / 2, width: p.width * scale, height: p.height * scale, angle: 0 };
  }) };
}
export function scattered(table: LightTable): LightTable {
  let seed = 17; for (const c of table.id) seed = (Math.imul(seed, 31) + c.charCodeAt(0)) >>> 0;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  return { ...table, placements: table.placements.map(p => ({ ...p, x: table.width * (.15 + .7 * random()), y: table.height * (.15 + .7 * random()), angle: (random() - .5) * 40 })) };
}
export const newPlacement = (asset: string, x: number, y: number, width: number, height: number): TablePlacement => ({ id: crypto.randomUUID(), asset, x, y, width, height, angle: 0 });

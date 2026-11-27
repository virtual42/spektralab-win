import type { RgbaImage } from '../host/client';
import { readDisplayCache, cacheNativeTile, MAX_IMAGE_BYTES, type DisplayDetail } from './displayCache';

export type Bounds = [number, number, number, number];
type Cell = { x: number; y: number; key: string | null; image: RgbaImage | null };
const tileEdge = 512;
const encoder = new TextEncoder();
function gridSize(size: {width:number;height:number}): [number,number] {
  return [Math.min(256, Math.ceil(size.width / tileEdge)), Math.min(256, Math.ceil(size.height / tileEdge))];
}

/** Panning within the same cells only changes their position on the canvas. */
export function snapDetailBounds(bounds: Bounds, size: {width:number;height:number}): Bounds {
  const [cols, rows] = gridSize(size);
  return [Math.floor(bounds[0] * cols) / cols, Math.floor(bounds[1] * rows) / rows,
    Math.ceil(bounds[2] * cols) / cols, Math.ceil(bounds[3] * rows) / rows];
}

/** Ask for native pixels only when the displayed overview would be magnified. */
export function visibleNativeBounds(bounds: Bounds, native: {width:number;height:number},
  displayed: {width:number;height:number}, overview: Pick<RgbaImage,'width'|'height'|'format'>, maxTexture: number): Bounds | null {
  if (Math.round(Math.min(displayed.width, native.width)) <= overview.width &&
      Math.round(Math.min(displayed.height, native.height)) <= overview.height) return null;
  const cells = snapDetailBounds(bounds, native);
  const width = Math.floor(cells[2] * native.width) - Math.floor(cells[0] * native.width);
  const height = Math.floor(cells[3] * native.height) - Math.floor(cells[1] * native.height);
  const bytes = width * height * (overview.format === 'rgba16' ? 8 : 4);
  return width > 0 && height > 0 && width <= maxTexture && height <= maxTexture && bytes <= MAX_IMAGE_BYTES ? cells : null;
}
async function cellKey(base: string | null, grid: number[]) {
  if (!base) return null;
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(['native-tile-v1', base, ...grid])));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}
function copyRect(source: Uint8Array, stride: number, sx: number, sy: number,
  output: Uint8Array, outStride: number, dx: number, dy: number, rowBytes: number, height: number) {
  for (let row = 0; row < height; row++) {
    const start = (sy + row) * stride + sx;
    output.set(source.subarray(start, start + rowBytes), (dy + row) * outStride + dx);
  }
}

/** Cell boundaries are defined on the actual finished raster (including both crops).
 * Request missing horizontal runs together, and combine adjoining rows on cold opens. */
export async function nativeDetail(base: string | null, bounds: Bounds, size: {width:number;height:number},
  render: (grid: number[]) => Promise<RgbaImage>, signal: AbortSignal): Promise<DisplayDetail | null> {
  const [cols, rows] = gridSize(size);
  const left = Math.max(0, Math.floor(bounds[0]*cols + 1e-9)), right = Math.min(cols, Math.ceil(bounds[2]*cols - 1e-9));
  const top = Math.max(0, Math.floor(bounds[1]*rows + 1e-9)), bottom = Math.min(rows, Math.ceil(bounds[3]*rows - 1e-9));
  if (right <= left || bottom <= top) return null;
  const cells: Cell[][] = await Promise.all(Array.from({length:bottom-top}, (_, j) =>
    Promise.all(Array.from({length:right-left}, async (_, i) => {
      const x = left+i, y = top+j, key = await cellKey(base, [cols,rows,x,y]);
      return {x, y, key, image: key ? await readDisplayCache(key) : null};
    }))));
  signal.throwIfAborted();
  const spanX=(x:number,w:number)=>Math.floor(x*w/cols), spanY=(y:number,h:number)=>Math.floor(y*h/rows);
  for (let j=0;j<cells.length;j++) {
    const row=cells[j]!;
    for (let i=0;i<row.length;i++) {
      if (row[i]!.image) continue;
      let end=i+1, below=j+1;
      while (end<row.length && !row[end]!.image) end++;
      while (below<cells.length && cells[below]!.slice(i,end).every(cell=>!cell.image)) below++;
      const x=left+i, y=top+j;
      const block=await render([cols,rows,x,y,left+end,top+below]);
      signal.throwIfAborted();
      if (!block.detailSize) throw Error('Missing native detail dimensions');
      const [w,h]=block.detailSize;
      const bx=spanX(x,w), by=spanY(y,h), bpp=block.format==='rgba16'?8:4;
      if(block.width!==spanX(left+end,w)-bx || block.height!==spanY(top+below,h)-by) throw Error('Invalid native detail dimensions');
      for(let v=j;v<below;v++) for(let u=i;u<end;u++) {
        signal.throwIfAborted();
        const c=cells[v]![u]!, cx=spanX(c.x,w), cy=spanY(c.y,h);
        const width=spanX(c.x+1,w)-cx, height=spanY(c.y+1,h)-cy, data=new Uint8Array(width*height*bpp);
        copyRect(block.data,block.width*bpp,(cx-bx)*bpp,cy-by,data,width*bpp,0,0,width*bpp,height);
        c.image={width,height,data,format:block.format,colorSpace:block.colorSpace,detailSize:block.detailSize};
        if(c.key) cacheNativeTile(c.key,c.image);
      }
      // On a cold zoom this block already is the requested texture. Its cells
      // are available for neighbouring views without reassembling this one.
      if (i === 0 && j === 0 && end === row.length && below === cells.length) {
        return { image: block, region: [bx/w, by/h, block.width/w, block.height/h] };
      }
    }
  }
  signal.throwIfAborted();
  const first=cells[0]![0]!.image!;
  if(!first.detailSize) throw Error('Invalid cached detail size');
  const [w,h]=first.detailSize, x=spanX(left,w), y=spanY(top,h);
  const width=spanX(right,w)-x, height=spanY(bottom,h)-y, bpp=first.format==='rgba16'?8:4;
  const data=new Uint8Array(width*height*bpp);
  for(const row of cells) for(const cell of row) {
    const a=cell.image!;
    if(a.detailSize?.[0]!==w||a.detailSize[1]!==h||a.format!==first.format||a.colorSpace!==first.colorSpace) throw Error('Inconsistent native detail cache');
    copyRect(a.data,a.width*bpp,0,0,data,width*bpp,(spanX(cell.x,w)-x)*bpp,spanY(cell.y,h)-y,a.width*bpp,a.height);
  }
  return {image:{width,height,format:first.format,colorSpace:first.colorSpace,data},region:[x/w,y/h,width/w,height/h]};
}

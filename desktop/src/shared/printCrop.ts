import { GEOMETRY_DEFAULT, MIN_SIDE, lockRatio, resized, constrained, type Geometry, type Size } from './geometry';
import { clamp } from './params';

/** Left/top are crop edges, keeping the opposite edge fixed. They must work
 * from a full frame, where a crop-position control has no room to move. */
export function editPrintCrop(geometry: Geometry | undefined, key: 'x' | 'y' | 'width' | 'height', value: number, size: Size): Geometry {
  const g = geometry ?? GEOMETRY_DEFAULT, crop = { ...g.crop };
  const minW = Math.min(1, MIN_SIDE / Math.max(1, size.width)), minH = Math.min(1, MIN_SIDE / Math.max(1, size.height));
  if (key === 'x') { const right = crop.x + crop.width; crop.x = clamp(value, 0, right - minW); crop.width = right - crop.x; }
  else if (key === 'y') { const bottom = crop.y + crop.height; crop.y = clamp(value, 0, bottom - minH); crop.height = bottom - crop.y; }
  else crop[key] = clamp(value, key === 'width' ? minW : minH, 1 - (key === 'width' ? crop.x : crop.y));
  if(lockRatio(g,size.width/size.height)!==null){const handle=key==='x'?'left':key==='y'?'top':key==='width'?'right':'bottom';return resized(g,handle,{x:key==='x'?crop.x:crop.x+crop.width,y:key==='y'?crop.y:crop.y+crop.height},size);}
  return constrained({ ...g, crop, aspectBase: crop, intendedSize: null }, size);
}

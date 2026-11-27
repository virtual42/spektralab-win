import type { Point } from './geometry';

export const GUIDE_NAMES = ['none','thirds','golden','grid','diagonal','triangle','spiral'] as const;
export type CropGuide = (typeof GUIDE_NAMES)[number];
export const asymmetricGuide = (g: CropGuide) => g === 'triangle' || g === 'spiral';
const point = (x:number, y:number): Point => ({x,y});
const golden = (Math.sqrt(5)-1)/2;

export function cropGuideLines(guide: CropGuide, corner: number, width: number, height: number): Point[][] {
  if (guide === 'none' || width <= 0 || height <= 0) return [];
  if (guide === 'thirds' || guide === 'golden' || guide === 'grid') {
    const positions = guide === 'thirds' ? [1/3,2/3] : guide === 'golden' ? [1-golden,golden] : Array.from({length:7},(_,i)=>(i+1)/8);
    return positions.flatMap(t=>[[point(t,0),point(t,1)],[point(0,t),point(1,t)]]);
  }
  if (guide === 'diagonal') {
    const side = Math.min(width,height), x=side/width, y=side/height;
    return [[point(0,0),point(x,y)], [point(1,0),point(1-x,y)], [point(0,1),point(x,1-y)], [point(1,1),point(1-x,1-y)]];
  }
  let lines: Point[][];
  if (guide === 'triangle') {
    const t = width*width/(width*width+height*height);
    lines = [[point(0,0),point(1,1)], [point(1,0),point(t,t)], [point(0,1),point(1-t,1-t)]];
  } else {
    // Subdivide a golden rectangle clockwise. Each quarter ellipse connects
    // tangentially to the next, including on non-golden crop aspect ratios.
    let left=0, top=0, right=1, bottom=1;
    const points: Point[] = [];
    for (let i=0;i<10;i++) {
      const w=right-left, h=bottom-top, direction=i%4;
      const rx = direction%2===0 ? w*golden : w, ry = direction%2===0 ? h : h*golden;
      const cx = direction===0 ? left+rx : direction===1 ? left : direction===2 ? right-rx : right;
      const cy = direction===0 ? bottom : direction===1 ? top+ry : direction===2 ? top : bottom-ry;
      for (let j=i===0?0:1;j<=20;j++) {
        const a = Math.PI + (direction+j/20)*Math.PI/2;
        points.push(point(cx+rx*Math.cos(a),cy+ry*Math.sin(a)));
      }
      if (direction===0) left+=rx;
      else if (direction===1) top+=ry;
      else if (direction===2) right-=rx;
      else bottom-=ry;
    }
    lines = [points];
  }
  return lines.map(line=>line.map(p=>point(corner%2 ? 1-p.x : p.x, corner>=2 ? 1-p.y : p.y)));
}

import { sourcePoint, outputSize, type Geometry, type Point, type Size } from './geometry';
import { inverseMatrix, multiplyMatrix, keystone, project, MATRIX_IDENTITY, type Matrix3 } from './perspective';

export interface MaskFrame { source: Matrix3; gate: Matrix3; width: number; height: number }
function outputToSource(g:Geometry,size:Size):Matrix3 {
  const flat={...g,printCrop:undefined,vertical:0,horizontal:0};
  const o=sourcePoint(flat,{x:0,y:0},size),x=sourcePoint(flat,{x:1,y:0},size),y=sourcePoint(flat,{x:0,y:1},size);
  let matrix=[x.x-o.x,y.x-o.x,o.x,x.y-o.y,y.y-o.y,o.y,0,0,1];
  if(g.vertical||g.horizontal)matrix=multiplyMatrix(keystone(g.vertical??0,g.horizontal??0,size),matrix);
  if(g.printCrop)matrix=multiplyMatrix(matrix,outputToSource(g.printCrop,outputSize(flat,size)));
  return matrix;
}
export function maskCoordinates(geometry: Geometry, native: Size, frame?: MaskFrame) {
  const gate=frame?.gate ?? MATRIX_IDENTITY, source=frame?.source ?? MATRIX_IDENTITY;
  const toGate=multiplyMatrix(gate,outputToSource(geometry,native));
  const output=inverseMatrix(multiplyMatrix(source,toGate));
  const size=frame ? {width:frame.width,height:frame.height} : native;
  return {
    size,
    brushBounds(points: readonly Point[], radius: number) {
      if (!points.length) return undefined;
      const edge=Math.max(size.width,size.height);
      const dx=radius*edge/size.width, dy=radius*edge/size.height;
      let left=1, right=0, top=1, bottom=0;
      for (const p of points) {
        left=Math.min(left,p.x-dx); right=Math.max(right,p.x+dx);
        top=Math.min(top,p.y-dy); bottom=Math.max(bottom,p.y+dy);
      }
      const corners=[{x:left,y:top},{x:right,y:top},{x:right,y:bottom},{x:left,y:bottom}];
      const w=corners.map(p=>output[6]!*p.x+output[7]!*p.y+output[8]!);
      // A box crossing the projective horizon cannot be bounded by its four corners.
      if (!w.every(z=>z>1e-9) && !w.every(z=>z< -1e-9)) return undefined;
      const mapped=corners.map(p=>project(output,p));
      return {left:Math.min(...mapped.map(p=>p.x)),right:Math.max(...mapped.map(p=>p.x)),
        top:Math.min(...mapped.map(p=>p.y)),bottom:Math.max(...mapped.map(p=>p.y))};
    },
    source(p: Point): Point {
      const g=project(toGate,p);
      if(g.x<0||g.y<0||g.x>1||g.y>1)return {x:-1,y:-1};
      return project(source,g);
    },
    output(p: Point): Point {
      return project(output,p);
    },
  };
}
export type MaskCoordinates = ReturnType<typeof maskCoordinates>;

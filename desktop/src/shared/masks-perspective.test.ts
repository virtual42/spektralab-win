import { describe, expect, it } from 'vitest';
import { decodeSidecar, encodeSidecar, newSidecar } from './sidecar';
import { GEOMETRY_DEFAULT, outputPoint, outputSize, shaderMap, sourceMatrix, sourcePoint, uniform } from './geometry';
import { inverseMatrix, keystone, project, solveGuides } from './perspective';
import { MASK_ZERO, decodeMasks, maskCoverage, newMask, validateMaskDocument } from './localMasks';
import { sourceGeometryFor, canvasGeometryFor } from './filmEdge';

import { maskCoordinates } from './maskCoordinates';
import { newPointColor } from './pointColor';
import { resetMaskGroup } from './adjustmentGroups';

describe('mask source coordinates and two crop stages', () => {
  it('bounds a short brush update after both crops, rotation and perspective', () => {
    const native = {width: 12008, height: 8008};
    const map = maskCoordinates({...GEOMETRY_DEFAULT, quarterTurns: 1, vertical: 11,
      printCrop: {...GEOMETRY_DEFAULT, angle: 3.2}}, native);
    const points = [{x:.45, y:.51}, {x:.49, y:.55}];
    const radius = .007;
    const bounds = map.brushBounds(points, radius)!;
    expect((bounds.right-bounds.left)*(bounds.bottom-bounds.top)).toBeLessThan(.05);
    for (let i=0;i<=20;i++) for (let a=0;a<360;a+=15) {
      const angle=a*Math.PI/180, t=i/20;
      const p=map.output({x:.45+.04*t+radius*Math.cos(angle),
        y:.51+.04*t+radius*native.width/native.height*Math.sin(angle)});
      expect(p.x).toBeGreaterThanOrEqual(bounds.left-1e-9);
      expect(p.x).toBeLessThanOrEqual(bounds.right+1e-9);
      expect(p.y).toBeGreaterThanOrEqual(bounds.top-1e-9);
      expect(p.y).toBeLessThanOrEqual(bounds.bottom+1e-9);
    }
  });
  it('maps the exposed gate, source crop and rotated print in both directions',()=>{
    const frame={source:[.7,0,.1,0,.75,.14,0,0,1],gate:[1.25,0,-.125,0,2,-.5,0,0,1],width:760,height:500};
    const native={width:1100,height:900},p={x:.43,y:.52};
    const map=maskCoordinates({...GEOMETRY_DEFAULT,quarterTurns:1,printCrop:{...GEOMETRY_DEFAULT,angle:3}},native,frame);
    const q=map.source(p), back=map.output(q);
    expect(q.x).toBeGreaterThan(0);expect(q.y).toBeLessThan(1);
    expect(back.x).toBeCloseTo(p.x,7);expect(back.y).toBeCloseTo(p.y,7);
    expect(maskCoordinates(GEOMETRY_DEFAULT,native,frame).source({x:.02,y:.02})).toEqual({x:-1,y:-1});
    expect(map.size).toEqual({width:760,height:500});
  });
  it('persists strength, per-color widths and independent grading groups',()=>{
    const s=structuredClone(newSidecar()),m=newMask('local',false);
    m.amount=145;m.opacity=.72;m.deltas.shadows=25;
    const blue={...newPointColor([.2,.3,.9]),widths:[.4,1.2,.82],hue:12};
    m.grade={localHue:-22,swatches:[blue],middleLum:13,sharpen:-44};
    s.adjustments.masks=[m];
    const saved=decodeSidecar(encodeSidecar(s)).adjustments.masks[0]!;
    expect(saved).toEqual(m);
    const reset=resetMaskGroup(saved,'grading');
    expect(reset.grade?.middleLum).toBeUndefined();expect(reset.grade?.swatches).toEqual([blue]);
    expect(reset.grade?.sharpen).toBe(-44);expect(reset.deltas.shadows).toBe(25);expect(reset.amount).toBe(145);
  });
  it('keeps separate brush paths, erases within one component, and round-trips all strokes', () => {
    const layer=newMask('brush',false), at=(x:number)=>({x,y:.5});
    const brush={id:'b',kind:'brush' as const,join:'add' as const,on:true,points:[at(.2)],radius:.05,hardness:1,flow:1};
    const second={kind:'brush' as const,points:[at(.8)],radius:.035,hardness:1,flow:1};
    layer.parts=[{...brush,additionalStrokes:[second]}];
    expect([.2,.5,.8].map(x=>maskCoverage(layer,at(x),1))).toEqual([1,0,1]);
    layer.parts[0]!.additionalStrokes!.push({...second,erase:true});
    expect(maskCoverage(layer,at(.8),1)).toBe(0);
    layer.parts.unshift({...brush,id:'under',points:[at(.8)]});
    expect(maskCoverage(layer,at(.8),1)).toBe(1);
    const doc=newSidecar();doc.params.sceneMasks=[layer];doc.adjustments.masks=[structuredClone(layer)];
    const restored=decodeSidecar(encodeSidecar(doc));
    expect(validateMaskDocument(restored.params.sceneMasks)).toBe(true);
    expect([restored.params.sceneMasks,restored.adjustments.masks]).toEqual([[layer],[layer]]);
  });

  it('uses metric circular brushes and product subtract/intersect', () => {
    const mask = newMask('test', false);
    mask.parts = [{ id: 'p', kind: 'brush', join: 'add', on: true, points: [{ x: .5, y: .5 }], radius: .1, hardness: .5, flow: 1 }];
    expect(maskCoverage(mask, { x: .575, y: .5 }, 2)).toBeCloseTo(maskCoverage(mask, { x: .5, y: .65 }, 2));
    expect(maskCoverage(mask, { x: .1, y: .1 }, 2)).toBe(0);
    mask.parts.push({ ...mask.parts[0]!, join: 'subtract' });
    expect(maskCoverage(mask, { x: .5, y: .5 }, 2)).toBe(0);
  });
  it('preserves saved automatic raster masks and allows a manual subtract stroke',()=>{
    const m=newMask('person',true);m.parts=[{id:'model',kind:'raster',join:'add',on:true,radius:.04,hardness:1,flow:1,points:[{x:0,y:0},{x:1,y:1}],raster:{width:2,height:2,values:[0,255,0,255]}}];
    expect(validateMaskDocument([m])).toBe(true);expect(decodeMasks(JSON.parse(JSON.stringify([m])))).toEqual([m]);
    expect(maskCoverage(m,{x:.5,y:.5},2)).toBeCloseTo(.5);expect(maskCoverage(m,{x:.95,y:.5},2)).toBe(1);
    m.parts.push({id:'erase',kind:'brush',join:'subtract',on:true,radius:.1,hardness:1,flow:1,points:[{x:.95,y:.5}]});
    expect(maskCoverage(m,{x:.95,y:.5},2)).toBe(0);
    m.parts[0]!.raster!.values.pop();expect(validateMaskDocument([m])).toBe(false);expect(decodeMasks([m])[0]!.parts).toHaveLength(1);
  });
  it('preserves per-stage masks and a separate Mac-style final crop', () => {
    const s = structuredClone(newSidecar()), a = newMask('scene', true), b = newMask('print', false);
    a.deltas.exposure = 1;b.deltas = { ...MASK_ZERO, contrast: 20 };
    s.params.sceneMasks = [a];s.adjustments.masks = [b];
    s.geometry = { ...GEOMETRY_DEFAULT, crop: { x: .1, y: .2, width: .8, height: .6 }, vertical: 12, printCrop: { ...GEOMETRY_DEFAULT, crop: { x: .25, y: 0, width: .5, height: 1 } } };
    const encoded = encodeSidecar(s);expect(encoded).toHaveProperty('printCrop');expect(encoded.geometry).not.toHaveProperty('printCrop');
    const loaded = decodeSidecar(encoded);expect(loaded.geometry).toEqual(s.geometry);expect(loaded.params.sceneMasks).toEqual([a]);expect(loaded.adjustments.masks).toEqual([b]);
    s.params.filmEdge.active = true;
    expect(sourceGeometryFor(s.params, s.geometry)?.printCrop).toBeUndefined();expect(canvasGeometryFor(s.params, s.geometry)).toEqual(s.geometry.printCrop);
  });
  it('does not accept malformed masks through the agent or spread NaNs when loading', () => {
    const m = newMask('valid', false);expect(validateMaskDocument([m])).toBe(true);
    m.deltas.exposure = NaN;expect(validateMaskDocument([m])).toBe(false);expect(decodeMasks([m])[0]!.deltas.exposure).toBe(0);
    for(const count of [8,9,32,100]){
      const layers=Array.from({length:count},(_,i)=>newMask('Layer '+i,false));
      expect(validateMaskDocument(layers)).toBe(true);
      expect(decodeMasks(JSON.parse(JSON.stringify(layers)))).toEqual(layers);
    }
  });
});
describe('perspective homogeneous maps', () => {
  it('keeps the safe rectangle inside the original, for both orientations', () => {
    for (const size of [{ width: 6000, height: 4000 }, { width: 3000, height: 8000 }]) for (const v of [-30, 0, 30]) for (const h of [-30, 0, 30]) {
      const m = keystone(v, h, size);
      for (const p of [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]) {
        const q = project(m, p);expect(q.x).toBeGreaterThan(-1e-8);expect(q.y).toBeGreaterThan(-1e-8);expect(q.x).toBeLessThan(1 + 1e-8);expect(q.y).toBeLessThan(1 + 1e-8);
      }
    }
  });
  it('agrees for pointer, shader, processed-image inverse and final crop maps', () => {
    const size = { width: 6000, height: 4000 }, g = { ...GEOMETRY_DEFAULT, vertical: 17, horizontal: -9, quarterTurns: 1, flipH: true,
      crop: { x: .1, y: .1, width: .8, height: .7 }, printCrop: { ...GEOMETRY_DEFAULT, crop: { x: .2, y: .1, width: .6, height: .8 }, quarterTurns: 3 } };
    expect(outputSize(g, size)).toEqual({ width: 3840, height: 1680 });
    for (let i = 0; i < 23; i++) {
      const p = { x: i / 22, y: ((i * 7) % 23) / 22 }, source = sourcePoint(g, p, size), matrix = project(sourceMatrix(g, size), p);
      expect(source.x).toBeCloseTo(matrix.x, 10);expect(source.y).toBeCloseTo(matrix.y, 10);
      const back = outputPoint(g, source, size), shader = shaderMap(uniform(g, size), p), inverse = project(inverseMatrix(sourceMatrix(g, size)), source);
      expect(back.x).toBeCloseTo(p.x, 10);expect(back.y).toBeCloseTo(p.y, 10);expect(inverse.x).toBeCloseTo(p.x, 10);expect(shader.x).toBeCloseTo(source.x, 10);
    }
  });
  it('recovers a known camera angle from two converging source guides', () => {
    const size = { width: 6000, height: 4000 }, k = keystone(16, 0, size);
    const points = [{ x: .2, y: .1 }, { x: .2, y: .9 }, { x: .8, y: .1 }, { x: .8, y: .9 }].map(p => project(k, p));
    expect(solveGuides(points, 'vertical', size)).toBeCloseTo(16, 5);
    expect(solveGuides([points[0]!, points[0]!, points[2]!, points[3]!], 'vertical', size)).toBeNull();
  });
});

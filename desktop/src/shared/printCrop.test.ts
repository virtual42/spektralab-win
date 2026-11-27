import { expect, it } from 'vitest';
import { editPrintCrop } from './printCrop';
import { GEOMETRY_DEFAULT, outputSize, sourcePoint } from './geometry';
import { decodeSidecar, encodeSidecar, newSidecar } from './sidecar';
it('final crop keeps opposite edges and maps all surfaces to the saved crop',()=>{
  const size={width:1000,height:800};
  let crop=editPrintCrop({...GEOMETRY_DEFAULT,aspect:'free'},'x',.1,size);
  crop=editPrintCrop(crop,'y',.2,size);
  expect(crop.crop.x).toBeCloseTo(.1); expect(crop.crop.y).toBeCloseTo(.2);
  expect(crop.crop.width).toBeCloseTo(.9); expect(crop.crop.height).toBeCloseTo(.8);
  expect(outputSize(crop,size)).toEqual({width:900,height:640});
  expect(sourcePoint(crop,{x:0,y:0},size).x).toBeCloseTo(.1);
  expect(sourcePoint(crop,{x:1,y:1},size)).toEqual({x:1,y:1});
  const s=newSidecar();s.geometry={...GEOMETRY_DEFAULT,printCrop:crop};
  const restored=decodeSidecar(encodeSidecar(s)).geometry;
  expect(restored.printCrop?.crop).toEqual(crop.crop);
  expect(restored.crop).toEqual(GEOMETRY_DEFAULT.crop);
  const rotated={...crop,quarterTurns:1};
  expect(outputSize(rotated,size)).toEqual({width:640,height:900});
  expect(editPrintCrop(crop,'x',0,size).crop.width).toBeCloseTo(1);
});

it('a first trim locks to the incoming print proportions, including a portrait print', () => {
  for (const size of [{width:6008,height:4008}, {width:3000,height:5000}]) {
    const crop = editPrintCrop(undefined,'x',.15,size);
    expect(crop.crop.x).toBeCloseTo(.15);
    expect(crop.crop.width).toBeCloseTo(.85);
    expect(crop.crop.height).toBeCloseTo(.85);
  }
});

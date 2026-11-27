import { describe, expect, it } from 'vitest';
import { GUIDE_NAMES, cropGuideLines } from './cropGuides';
import { aspectRatio, aspectTransposed, decodeGeometry } from './geometry';

describe('crop composition',()=>{
  it('keeps 18:9 and its transpose through decoding',()=>{
    expect(aspectRatio(decodeGeometry({aspect:'r18x9'}).aspect,1)).toBe(2);
    expect(aspectRatio(aspectTransposed('r18x9'),1)).toBe(.5);
  });
  it('keeps all guides inside the active frame and flips the spiral about the frame',()=>{
    for(const guide of GUIDE_NAMES) for(const corner of [0,1,2,3]){
      const points=cropGuideLines(guide,corner,12008,8008).flat();
      expect(points.length===0).toBe(guide==='none');
      expect(points.every(p=>[p.x,p.y].every(v=>v>=-1e-9&&v<=1+1e-9))).toBe(true);
    }
    const first=cropGuideLines('spiral',0,6008,4008)[0]!, flipped=cropGuideLines('spiral',3,6008,4008)[0]!;
    first.forEach((p,i)=>{expect(flipped[i]!.x).toBeCloseTo(1-p.x);expect(flipped[i]!.y).toBeCloseTo(1-p.y);});
    const [line]=cropGuideLines('diagonal',0,12008,8008);
    expect(line![1]!.x*12008).toBeCloseTo(line![1]!.y*8008);
  });
});

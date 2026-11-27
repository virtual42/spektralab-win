import { describe, expect, it } from 'vitest';
import { pickRange } from './selection';
it('preserves hidden picks on Ctrl-click and Ctrl-Shift while sorting the visible range', () => {
  expect(pickRange(['c'], ['a','b'], 'b', 'c', true).picked).toEqual(['c','a','b']);
  expect(pickRange(['d','c'], ['b','c'], 'c', 'd', true, true).picked).toEqual(['d','c','b']);
  expect(pickRange(['c'], ['a','c'], 'c', 'c', true).picked).toEqual(['a']);
});
describe('visible range selection',()=>{
  const order=['a','b','c','d','e'];
  it('keeps the anchor while changing range direction',()=>{
    const forward=pickRange(order,['c'],'c','e',false,true);
    expect(forward).toEqual({picked:['c','d','e'],anchor:'c'});
    expect(pickRange(order,forward.picked,forward.anchor,'a',false,true).picked).toEqual(['a','b','c']);
  });
  it('adds ranges with Ctrl+Shift and uses only the current filtered order',()=>{
    expect(pickRange(['e','c','a'],['e'],'c','a',true,true).picked).toEqual(['e','c','a']);
    expect(pickRange(order,['a'],'missing','d',false,true)).toEqual({picked:['d'],anchor:'d'});
  });
});

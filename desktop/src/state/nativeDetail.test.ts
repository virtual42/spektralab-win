import { beforeEach, expect, it, vi } from 'vitest';
import type { RgbaImage } from '../host/client';
import type * as DisplayCache from './displayCache';
const memory=vi.hoisted(()=>new Map<string,RgbaImage>());
vi.mock('./displayCache',async (importOriginal)=>({ ...await importOriginal<typeof DisplayCache>(),
  readDisplayCache:async(k:string)=>memory.get(k),cacheNativeTile:(k:string,v:RgbaImage)=>memory.set(k,v)}));
import { nativeDetail, snapDetailBounds, visibleNativeBounds, type Bounds } from './nativeDetail';

const w=1601,h=701, signal=new AbortController().signal;
function render(grid:number[]):Promise<RgbaImage>{
  const [nx,ny,x,y,r,b]=grid as [number,number,number,number,number,number];
  const left=Math.floor(x*w/nx), top=Math.floor(y*h/ny);
  const width=Math.floor(r*w/nx)-left,height=Math.floor(b*h/ny)-top;
  const data=new Uint8Array(width*height*4);
  for(let j=0;j<height;j++)for(let i=0;i<width;i++)data[(j*width+i)*4]=(left+i+top+j)%251;
  return Promise.resolve({data,width,height,format:'rgba8',colorSpace:'sRGB',detailSize:[w,h]});
}
beforeEach(()=>memory.clear());
it('uses existing pixels until magnified and requests only a drawable native region', () => {
  const bounds: Bounds = [.25,.25,.75,.75], photo = {width:6008,height:4008}, overview = {width:2560,height:1708};
  expect(visibleNativeBounds(bounds,photo,{width:2300,height:1534},overview,8192)).toBeNull();
  expect(visibleNativeBounds(bounds,photo,{width:3300,height:2201},overview,8192)).toEqual(snapDetailBounds(bounds,photo));
  expect(visibleNativeBounds(bounds,photo,{width:12016,height:8016},photo,8192)).toBeNull();
  expect(visibleNativeBounds(bounds,photo,photo,overview,2048)).toBeNull();
  const large = {width:14000,height:10000};
  expect(visibleNativeBounds([0,0,1,1],large,large,{...overview,format:'rgba16'},16384)).toBeNull();
});
it('keeps the detail texture for small pans inside the same cells', () => {
  expect(snapDetailBounds([.26,.01,.7,.8], {width:w,height:h}))
    .toEqual(snapDetailBounds([.29,.02,.73,.84], {width:w,height:h}));
});
it('uses a single cold region directly and retains its cells for the next zoom', async () => {
  const grid = [4,2,0,0,2,2], first = await render(grid);
  const host = vi.fn(async () => first);
  const result = await nativeDetail('cold region',[0,0,.5,1],{width:w,height:h},host,signal);
  expect(result?.image.data === first.data).toBe(true);
  await nativeDetail('cold region',[0,0,.25,1],{width:w,height:h},host,signal);
  expect(host).toHaveBeenCalledOnce();
});
it('reuses cells across visits, renders only the exposed strip, and invalidates changed pixels',async()=>{
  const host=vi.fn(render),size={width:w,height:h};
  await nativeDetail('recipe A',[0,0,0.5,1],size,host,signal);
  expect(host.mock.calls.map(c=>c[0])).toEqual([[4,2,0,0,2,2]]);
  const panned=await nativeDetail('recipe A',[.25,0,.75,1],size,host,signal);
  expect(host.mock.calls[1]![0]).toEqual([4,2,2,0,3,2]);
  const expected=await render([4,2,1,0,3,2]);
  expect(panned!.image.data.length).toBe(expected.data.length);
  expect(panned!.image.data.every((byte, i) => byte === expected.data[i])).toBe(true);
  await nativeDetail('recipe A',[0,0,0.5,1],size,host,signal);
  expect(host).toHaveBeenCalledTimes(2);
  await nativeDetail('recipe B',[0,0,0.5,1],size,host,signal);
  expect(host).toHaveBeenCalledTimes(3);
});
it('does not publish or cache a superseded render',async()=>{
  const stop=new AbortController();
  const job=nativeDetail('obsolete',[0,0,1,1],{width:w,height:h},async g=>{stop.abort();return render(g);},stop.signal);
  await expect(job).rejects.toMatchObject({name:'AbortError'});
  expect(memory.size).toBe(0);
});

import {describe,it,expect,vi} from 'vitest';
import {newSidecar,decodeSidecar,encodeSidecar} from './sidecar';
import {GEOMETRY_DEFAULT,outputSize,withAspect,aspectTransposed} from './geometry';
import {editPrintCrop} from './printCrop';
import {encodeSettingsClip} from './clipboard';
import {maskCoverage,newMask,validateMaskDocument,type MaskPart} from './localMasks';
import {packBytes,renderBrush,renderRange,type PixelGuide} from './maskRaster';
import {depthSelection,smartSelection,refinePart} from './smartSelection';
import {encodeHistory,decodeHistory,snapshot} from './history';
import {adaptLayers} from '../state/adaptiveMasks';

const mock=vi.hoisted(()=>({smartMask:vi.fn(),renderSource:vi.fn()}));
vi.mock('../host/client',()=>({host:()=>mock}));
const size={width:1200,height:800};
const base:MaskPart={id:'part',kind:'raster',join:'add',on:true,radius:.04,hardness:1,flow:1,points:[]};
function image(){const g:PixelGuide={width:32,height:16,data:new Uint8Array(32*16*4)};
 for(let i=0;i<32*16;i++){const c=i%32<16?[255,0,0]:[0,0,255];g.data.set([...c,255],4*i);}return g;}
function result(right:boolean){return {width:4,height:2,bytes:packBytes(Uint8Array.from(right?[0,0,255,255,0,0,255,255]:[255,255,0,0,255,255,0,0])),origin:'test'};}
describe('Windows darkroom',()=>{
 it('locks both crop stages in pixels and saves decimal pairs independently',()=>{
  let g=withAspect({...GEOMETRY_DEFAULT,customAspect:[2.35,1]},'custom',size);
  const output=outputSize(g,size);expect(Math.abs(output.width-2.35*output.height)).toBeLessThan(1.5);
  g=withAspect(g,aspectTransposed('custom'),size);const vertical=outputSize(g,size);expect(Math.abs(vertical.height-2.35*vertical.width)).toBeLessThan(1.5);
  let film=withAspect(GEOMETRY_DEFAULT,'cinema',size);const right=film.crop.x+film.crop.width;
  film=editPrintCrop(film,'x',film.crop.x+.12,size);expect(film.crop.x+film.crop.width).toBeCloseTo(right,5);expect(film.crop.width*size.width/(film.crop.height*size.height)).toBeCloseTo(2.39,5);
  const s=newSidecar();s.geometry={...g,printCrop:film};const p=encodeSettingsClip({groups:['crop'],settings:s,sourceName:''});
  expect(decodeSidecar(p.settings).geometry).toEqual(decodeSidecar(encodeSidecar(s)).geometry);
 });
 it('composes sampled ranges, graded mask tiles and guided brush density',()=>{
  const pixels=image(),m=newMask('region',false),recipe={type:'colour' as const,sample:[1,0,0],low:0,high:1,soft:.05,tolerance:.12};
  m.parts=[{...base,...renderRange(pixels,recipe),recipe}];expect(maskCoverage(m,{x:.1,y:.5},2)).toBe(1);expect(maskCoverage(m,{x:.9,y:.5},2)).toBe(0);
  const brush={type:'brush' as const,path:[{x:.45,y:.15},{x:.45,y:.85}],radius:.18,hardness:1,flow:.65,density:.6,follow:true};
  m.parts=[{...base,...renderBrush(pixels,brush),recipe:brush}];expect(maskCoverage(m,{x:.45,y:.5},2)).toBeGreaterThan(.38);expect(maskCoverage(m,{x:.45,y:.5},2)).toBeLessThan(.61);expect(maskCoverage(m,{x:.56,y:.5},2)).toBe(0);
  const expanded=refinePart(m.parts[0]!,pixels,{pixels:3,detail:false});expect(maskCoverage({...m,parts:[expanded]},{x:.54,y:.5},2)).toBeGreaterThan(0);
 });
 it('keeps a standalone depth map and a durable per-image grade',()=>{
  const m=newMask('depth',false),r={type:'smart' as const,target:'depth',low:.5,high:1};const p={...base,...smartSelection(result(true),r)};
  m.parts=[p];m.grade={texture:36,curve:{points:[[0,0],[.6,.3],[1,1]]}};const s=newSidecar();s.adjustments={...s.adjustments,masks:[m],grade:{dehaze:12}};s.decode={...s.decode,capture:{noise:15,primaries:[25,0,0,0,0,0]}};
  const durable=decodeSidecar(encodeSidecar(s));expect(validateMaskDocument(durable.adjustments.masks)).toBe(true);
  const at=snapshot(durable,null),old=snapshot(newSidecar(),null);expect(decodeHistory(encodeHistory(at,[old],[]),at).undo.length).toBe(1);
  expect(depthSelection(p.depthMap!,{...r,low:0,high:.4}).raster).not.toEqual(p.raster);
  const preset=encodeSettingsClip({groups:['printMasks','adaptiveMasks'],settings:s,sourceName:'private'});
  expect(JSON.stringify(preset)).not.toContain(p.depthMap!.bytes);expect(p.depthMap?.bytes).toBeDefined();
 });
 it('re-finds sky on each target, retains manual edits, and fails atomically on a missing target',async()=>{
  mock.smartMask.mockImplementation(async(id:string)=>{if(id==='absent')throw Error('No matching target');return result(id==='right');});
  const m=newMask('sky',false);m.parts=[{...base,...smartSelection(result(false),{type:'smart',target:'sky'})},{...base,id:'stroke',kind:'brush',join:'subtract',points:[{x:.48,y:.48}]}];m.deltas.exposure=-1;
  const [a]=await adaptLayers([m],'left'),[b]=await adaptLayers([m],'right');expect(a!.parts[0]!.raster).not.toEqual(b!.parts[0]!.raster);expect(b!.parts[1]).toEqual(m.parts[1]);expect(b!.deltas.exposure).toBe(-1);
  const touched={...b!,parts:[...b!.parts,{...base,id:'target-eraser',kind:'brush' as const,join:'subtract' as const,points:[{x:.2,y:.8}]}]};
  const again=await adaptLayers([m],'right',[touched]);expect(again[0]!.parts.at(-1)?.id).toBe('target-eraser');
  const before=structuredClone(m);await expect(adaptLayers([m],'absent')).rejects.toThrow();expect(m).toEqual(before);
 });
});

import {afterEach,describe,expect,it} from 'vitest';
import i18n,{resolveLanguage,setLanguage,t,tz,tl,tf} from '../i18n';
import en from '../i18n/en.json';import ja from '../i18n/ja.json';import traditional from '../i18n/zh-Hant.json';
import {lcpForFrame,matchLCP,radialProfile,validateLCP,type LCPProfile} from './lensProfiles';
import {decodePair,encodePair,newHole,newPair,resolvePairParams} from './pair';
import {decodeSidecar,encodeSidecar,newSidecar} from './sidecar';
import {decodeWire} from './whiteBalance';
import {MASK_ZERO,maskCoverage,newMask,validateMaskDocument} from './localMasks';
import {DEFAULT_RECIPES,decodeRecipes,estimateFileBytes,wireHDR,wireSize} from '../export/recipes';
import {StockCatalog} from './stocks';
import {GEOMETRY_DEFAULT} from './geometry';import {outputFor} from '../export/exporter';
afterEach(()=>setLanguage('english'));
describe('four live interface languages',()=>{
 it('uses the first supported system preference and distinguishes traditional locales',()=>{
  for(const region of ['zh-TW','zh-HK','zh-Hant'])expect(resolveLanguage('system',[region])).toBe('zh-Hant');
  expect(resolveLanguage('system',['en-US','zh-CN'])).toBe('en');expect(resolveLanguage('system',['de','ja-JP','en'])).toBe('ja');
  expect(Object.keys(ja).sort()).toEqual(Object.keys(en).sort());expect(Object.keys(traditional).sort()).toEqual(Object.keys(en).sort());
 });
 it('updates keyed, bilingual, Windows and interpolated phrases without re-importing modules',()=>{
  setLanguage('simplifiedChinese');expect(tl('图库')).toBe('图库');
  setLanguage('traditionalChinese');expect(tl('编辑历史')).toBe('編輯歷程');expect(tz('Flip Horizontally','水平翻转')).toBe('水平翻轉');
  setLanguage('japanese');expect(tz('Reset crop','重置裁剪')).toBe('トリミングをリセット');expect(tf('{{n0}} of {{n1}} processed','已处理 {{n0}} / {{n1}}',{n0:2,n1:5})).toBe('5 枚中 2 枚を処理済み');
  expect(t('setLanguage')).toBe(ja.setLanguage);expect(i18n.language).toBe('ja');
  setLanguage('english');expect(tl('双重曝光')).toBe('Double exposure');
 });
});
const profile:LCPProfile={Make:'Synthetic',Model:'Camera A',Lens:'Lens A',LensPrettyName:'Lens A',ProfileName:'Synthetic LCP',raw:false,SensorFormatFactor:1,ImageWidth:6000,ImageLength:4000,entries:[{focal:30,distance:10000,aperture:4,fx:1,fy:1,cx:.5,cy:.5,k:[.1,0,0]},{focal:60,distance:10000,aperture:4,fx:1,fy:1,cx:.5,cy:.5,k:[.3,0,0]}]};
describe('portable radial profiles',()=>{
 it('interpolates focal length and only automatically matches the same camera, lens and source kind',()=>{
  const size={width:6000,height:4000},lo=lcpForFrame(profile,{focal_mm:30},size),hi=lcpForFrame(profile,{focal_mm:60},size),mid=lcpForFrame(profile,{focal_mm:45},size);
  expect(mid.values[256]).toBeCloseTo((lo.values[256]!+hi.values[256]!)/2,8);
  expect(matchLCP([profile],{model:'Camera A',lens:'Lens A'},false)).toHaveLength(1);expect(matchLCP([profile],{model:'Camera A',lens:'Lens B'},false)).toHaveLength(0);expect(matchLCP([profile],{model:'Camera A',lens:'Lens A'},true)).toHaveLength(0);
 });
 it('saves the resolved profile with the photograph and includes it in raster and RAW decode snapshots',()=>{
  const sc=structuredClone(newSidecar());sc.decode={...sc.decode,lensCorrection:true,lensStrength:.7,lensHideEdges:false,lensProfile:lcpForFrame(profile,null,{width:4000,height:6000})};
  const roundtrip=decodeSidecar(JSON.parse(JSON.stringify(encodeSidecar(sc))));expect(roundtrip.decode).toEqual(sc.decode);
  for(const raw of [false,true])expect(decodeWire(roundtrip.decode,raw)).toMatchObject({lens_profile:sc.decode.lensProfile,lens_strength:.7,lens_hide_edges:false});
  expect(()=>radialProfile({...sc.decode.lensProfile,values:[1,NaN]})).toThrow();expect(()=>validateLCP([{...profile,entries:[{...profile.entries[0],k:[1]}]}])).toThrow();
 });
});
describe('double exposure and saved automatic masks',()=>{
 it('round trips independent source decode/geometry with overlaid gates, and rejects unknown source schemas',()=>{
  const p={...newPair('/synthetic'),kind:'doubleExposure' as const,schemaVersion:2,mix:.25,aspect:1.5,left:newHole('/synthetic/a.png'),right:newHole('/synthetic/b.png')};p.left.geometry={...GEOMETRY_DEFAULT,flipH:true,vertical:8};p.right.exposureEV=2;
  const restored=decodePair(JSON.parse(JSON.stringify(encodePair(p))))!;expect(restored.kind).toBe('doubleExposure');expect(restored.left?.geometry.flipH).toBe(true);expect(restored.right?.exposureEV).toBe(2);expect(restored.mix).toBe(.25);
  expect(decodePair({...p,schemaVersion:3})).toBeNull();expect(decodePair({...p,kind:'unknown'})).toBeNull();
  expect(resolvePairParams(newSidecar().params,p,null,null,new StockCatalog([])).filmEdge.pair).toBe(false);
 });
 it('retains raster confidence, interpolation and subtractive manual refinement across sidecar save',()=>{
  const mask=newMask('Synthetic subject',false);mask.deltas={...MASK_ZERO,exposure:1};mask.parts=[{id:'seg',kind:'raster',join:'add',on:true,points:[{x:0,y:0},{x:1,y:1}],radius:.1,hardness:1,flow:1,raster:{width:2,height:2,values:[0,255,0,255]}}];
  expect(validateMaskDocument([mask])).toBe(true);expect(maskCoverage(mask,{x:.5,y:.5},1.5)).toBeCloseTo(.5);expect(maskCoverage(mask,{x:.01,y:.5},1.5)).toBe(0);
  const sc=structuredClone(newSidecar());sc.adjustments.masks=[mask];expect(decodeSidecar(JSON.parse(JSON.stringify(encodeSidecar(sc)))).adjustments.masks).toEqual([mask]);
  mask.parts.push({...mask.parts[0]!,id:'erase',join:'subtract'});expect(maskCoverage(mask,{x:.5,y:.5},1.5)).toBeCloseTo(.25);
 });
});
describe('new output recipes',()=>{
 it('uses short edge or megapixels without upscaling, and gives a content-dependent estimate',()=>{
  const r={...DEFAULT_RECIPES[0]!,id:'custom-test',sizeMode:'shortEdge' as const,longEdge:2000};expect(wireSize(r)).toEqual({long_edge:0,short_edge:2000});expect(outputFor(r,GEOMETRY_DEFAULT,{width:6000,height:4000})).toEqual({width:3000,height:2000});
  const mp={...r,sizeMode:'megapixels' as const,longEdge:12};expect(wireSize(mp)).toEqual({long_edge:0,megapixels:12});expect(outputFor(mp,GEOMETRY_DEFAULT,{width:100,height:80})).toEqual({width:100,height:80});
  const [lo,hi]=estimateFileBytes(r,{width:1000,height:800});expect(hi).toBeGreaterThan(lo);
 });
 it('retains HEIF HDR intent and bounds restored headroom',()=>{
  const r={...DEFAULT_RECIPES[0]!,id:'custom-hdr',format:'heif' as const,hdr:true,hdrHeadroom:80};const saved=decodeRecipes([r])[0]!;expect(saved.hdrHeadroom).toBe(16);expect(wireHDR(saved)).toEqual({hdr:true,hdr_headroom:16});expect(wireHDR({...saved,format:'png'}).hdr).toBe(false);
 });
});

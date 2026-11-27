import {create} from 'zustand';
import {host} from '../host/client';
import type {SettingsClip} from '../shared/clipboard';
import {type LocalMask,type MaskPart,validateMaskDocument} from '../shared/localMasks';
import {renderBrush,renderRange,type PixelGuide,type SmartRecipe} from '../shared/maskRaster';
import {smartSelection,refinePart} from '../shared/smartSelection';

export const useAdaptiveJobs=create<{running:boolean;cancelled:boolean;active?:{session:string;job:string};completed:string[];failed:{path:string;reason:string}[];done:number;total:number;clip?:SettingsClip}>(()=>({running:false,cancelled:false,completed:[],failed:[],done:0,total:0}));
export function checkAdaptiveCancel(){
 if(useAdaptiveJobs.getState().running&&useAdaptiveJobs.getState().cancelled)throw Error('已取消');
}
export function cancelAdaptive(){
 const {active}=useAdaptiveJobs.getState();useAdaptiveJobs.setState({cancelled:true});
 if(active)void host().cancel(active.session,active.job).catch(()=>{});
}
export async function adaptLayers(layers:LocalMask[],session:string,previous:LocalMask[]=[]){
 let guide:Promise<PixelGuide>|undefined;
 const source=()=>guide??=host().renderSource(session,{long_edge:512,display:'srgb',generation:0});
 const predictions=new Map<string,Promise<Awaited<ReturnType<ReturnType<typeof host>['smartMask']>>>>();
 const infer=(recipe:SmartRecipe)=>{
   checkAdaptiveCancel();const key=JSON.stringify(recipe);
   if(!predictions.has(key)){
     const job=crypto.randomUUID();useAdaptiveJobs.setState({active:{session,job}});
     predictions.set(key,host().smartMask(session,recipe,job).finally(()=>useAdaptiveJobs.setState({active:undefined})));
   }
   return predictions.get(key)!;
 };
 const result:LocalMask[]=[];
 for(const layer of layers){
   checkAdaptiveCancel();
  const old=previous.find(m=>m.id===layer.id),inherited=new Set(old?.adaptivePartIds??[]);
  const parts:MaskPart[]=[];let groupDone=false;
  for(const part of layer.parts){
   let next=part;const recipe=part.recipe;if(!recipe){parts.push(next);continue;}
   if(recipe.type==='smart'){
     const group=layer.smartGroup&&recipe.target==='instance'&&!part.edgeSteps?.length&&part.join==='add'&&part.on;
     if(group&&groupDone)continue;const rule=group?layer.smartGroup!:recipe;
     next={...part,...smartSelection(await infer(rule),rule),edgeSteps:undefined};
     if(group)groupDone=true;
   }else if(recipe.type==='colour'||recipe.type==='luminance'){next={...part,...renderRange(await source(),recipe),edgeSteps:undefined};}
   else if(recipe.type==='brush'){
     next=!recipe.follow&&recipe.density===1&&recipe.flow===1?{...part,kind:'brush',points:recipe.path,radius:recipe.radius,hardness:recipe.hardness,flow:1,raster:undefined,edgeSteps:undefined}:
       {...part,...renderBrush(await source(),recipe),kind:'raster',flow:1,edgeSteps:undefined};
   }
   const local=old?.parts.find(p=>p.id===part.id);
   for(const step of local?.edgeSteps??part.edgeSteps??[])next=refinePart(next,await source(),step);
   parts.push(next);
  }
  const ids=parts.map(p=>p.id);
  if(old?.adaptivePartIds)parts.push(...old.parts.filter(p=>!inherited.has(p.id)&&!ids.includes(p.id)));
  result.push({...layer,parts,adaptivePartIds:ids});
 }
 result.push(...previous.filter(m=>!layers.some(incoming=>incoming.id===m.id)));
 if(!validateMaskDocument(result))throw Error('选区超过本机蒙版容量。');return result;
}

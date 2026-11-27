import { smartSelection,refinePart } from '../shared/smartSelection';
import { create } from 'zustand';
import { beginGesture, startRecognition, finishRecognition, sessionStore, setAdjustments, setParams, shownAdjustments, shownDecode } from './session';
import { host } from '../host/client';
import { defaultRange, renderBrush, renderRange, rgbAt, type PixelGuide, type RangeRecipe, type MaskRecipe } from '../shared/maskRaster';
import { newMask, type BrushStroke, type LocalMask, type MaskJoin, type MaskKind, type MaskPart, type MaskPoint, type MaskStage } from '../shared/localMasks';
import { tz } from '../i18n';

export type DrawingTool = Exclude<MaskKind,'raster'> | 'colour' | 'luminance' | 'objectPoint' | 'objectBox' | 'objectStroke';
export const BRUSH_DEFAULTS = {A:{radius:.04,hardness:.5,flow:1,density:1,follow:false},B:{radius:.012,hardness:.8,flow:1,density:1,follow:false}};
export const OVERLAY_OPACITY_DEFAULT = .45;
export const useMaskTool = create<{
  pending?:LocalMask; pendingPhoto?:string|null; draftErase?:boolean; eraser:boolean; mode:'color'|'colorMono'|'onBlack'|'onWhite'|'onGray'|'whiteBlack'; color:string; alpha:number; pins:boolean;
  brushSlot:'A'|'B'; addSample:boolean; drawing:boolean;
  stage: MaskStage; id: string; part: string; kind: DrawingTool; join: MaskJoin; radius: number; hardness: number; flow: number;
  density: number; follow: boolean; draft: MaskPoint[]; overlay: boolean; monochrome: boolean; error: string; job:string;
}>(() => ({ stage: 'scene', eraser:false, id: '', part: '', kind: 'brush', join: 'add', ...BRUSH_DEFAULTS.A,
  mode:'color',color:'#ff3c50',alpha:OVERLAY_OPACITY_DEFAULT,pins:true,brushSlot:'A',addSample:false,drawing:false,job:'', draft: [], overlay: true, monochrome: false, error: '' }));

const remembered: Partial<Record<MaskStage,{id:string;part:string}>>={};
useMaskTool.subscribe(s=>{if(s.id&&!s.pending)remembered[s.stage]={id:s.id,part:s.part};});
export function restoreMaskStage(stage:MaskStage){
  useMaskTool.setState({stage,...(remembered[stage]??{id:'',part:''}),pending:undefined,draft:[],addSample:false,drawing:false});
}
const brushes = { ...BRUSH_DEFAULTS };
export function switchBrush(slot:'A'|'B'){
  const {brushSlot,radius,hardness,flow,density,follow}=useMaskTool.getState();
  brushes[brushSlot]={radius,hardness,flow,density,follow};useMaskTool.setState({brushSlot:slot,eraser:false,...brushes[slot]});
}
export function changeLayers(stage:MaskStage,fn:(layers:LocalMask[])=>LocalMask[]){
  if(stage==='scene')setParams(p=>({...p,sceneMasks:fn(p.sceneMasks)}));
  else setAdjustments(a=>({...a,masks:fn(a.masks)}));
}
export function startMaskPart(stage:MaskStage,kind:DrawingTool,join:MaskJoin,layer?:LocalMask){
  const s=sessionStore.getState();
  const pending=layer?undefined:newMask(tz('Mask','蒙版')+' '+((stage==='scene'?s.sidecar.params.sceneMasks:shownAdjustments(s).masks).length+1),shownDecode(s).lensCorrection);
  useMaskTool.setState({stage,id:(layer??pending)!.id,part:kind==='brush'?crypto.randomUUID():'',kind,join,pending,pendingPhoto:s.selection,eraser:false,drawing:true,addSample:false,draft:[],error:''});
}
export type MaskDestination={id:string;join:MaskJoin};
export function installSmartMasks(stage:MaskStage,items:LocalMask[],destination?:MaskDestination){
  if(!items.length)return;
  const s=sessionStore.getState(),layers=stage==='scene'?s.sidecar.params.sceneMasks:shownAdjustments(s).masks;
  const parent=destination?layers.find(m=>m.id===destination.id):undefined;
  if(destination&&!parent)throw Error('原蒙版已移除，请重新选择。');
  if(items.some(m=>m.parts.length>256)||(parent&&parent.parts.length+items.reduce((n,m)=>n+m.parts.length,0)>256))throw Error('此蒙版的组件过多，可以分别创建。');
  const id=destination?.id??items[0]!.id;
  const groupId=crypto.randomUUID();
  const parts=items.flatMap(m=>m.parts.map(p=>({...p,name:p.name??m.name,...(destination?{
    groupId,groupJoin:destination.join,groupInvert:items.length===1&&m.invert,
  }:{})})));
  beginGesture();
  changeLayers(stage,layers=>destination?layers.map(m=>m.id===id?{...m,parts:[...m.parts,...parts]}:m):[...layers,...items]);
  useMaskTool.setState({stage,id,part:parts[0]?.id??'',pending:undefined,overlay:true,drawing:false,addSample:false});
}
export function updateMask(stage: MaskStage, id: string, change: (m: LocalMask) => LocalMask) {
  const pending=useMaskTool.getState().pending;
  if(pending?.id===id){useMaskTool.setState({pending:change(pending)});return;}
  if (stage === 'scene') setParams(p => ({ ...p, sceneMasks: p.sceneMasks.map(m => m.id === id ? change(m) : m) }));
  else setAdjustments(a => ({ ...a, masks: a.masks.map(m => m.id === id ? change(m) : m) }));
}
export function selectMaskComponent(stage:MaskStage, layer:LocalMask, p:MaskPart) {
  const brush=p.kind==='brush'||p.recipe?.type==='brush';
  useMaskTool.setState({stage,id:layer.id,part:p.id,pending:undefined,draft:[],drawing:brush,addSample:false,
    ...(brush?{kind:'brush',join:p.join}: {})});
}
export function editPart(stage: MaskStage, id: string, part: string, change: (p: MaskPart) => MaskPart) {
  updateMask(stage,id,m => ({...m,parts:m.parts.map(p=>p.id===part?change(p):p)}));
}
function sourceKey() {
  const s=sessionStore.getState();
  return JSON.stringify([s.engineSession,s.selection,s.sidecar.decode,s.pair,s.pairLayer]);
}
let guide: { key: string; image: Promise<PixelGuide> } | undefined;
export async function sourceGuide(): Promise<PixelGuide> {
  const s=sessionStore.getState(), key=sourceKey();
  if(!s.engineSession) throw Error(tz('Open a photo first.', '请先打开照片。'));
  if(guide?.key!==key){
    const image=host().renderSource(s.engineSession,{long_edge:512,display:'srgb',generation:0}).then(img=>{
      if(img.format==='rgba16'||img.data.length!==img.width*img.height*4)throw Error('Invalid mask guide pixels');
      return img;
    });
    guide={key,image};
  }
  try {return await guide.image;} catch(e){if(guide?.key===key)guide=undefined;throw e;}
}
const versions=new Map<string,number>();
export async function changeRecipe(stage:MaskStage, layer:string, part:MaskPart, recipe:MaskRecipe) {
  if(recipe.type==='smart')return;
  const key=sourceKey(), version=(versions.get(part.id)??0)+1;versions.set(part.id,version);
  try {
    if(recipe.type==='brush'&&!recipe.follow&&recipe.density===1&&recipe.flow===1&&!part.edgeSteps?.length){
      editPart(stage,layer,part.id,p=>({...p,kind:'brush',points:recipe.path,radius:recipe.radius,hardness:recipe.hardness,flow:1,recipe,raster:undefined}));
      return;
    }
    const input=await sourceGuide();
    if(sourceKey()!==key||versions.get(part.id)!==version)return;
    const baked=recipe.type==='brush'?renderBrush(input,recipe):renderRange(input,recipe);
    editPart(stage,layer,part.id,p=>{
      let updated:MaskPart={...p,...baked,kind:'raster',flow:1,recipe,edgeSteps:undefined};
      for(const step of p.edgeSteps??[])updated=refinePart(updated,input,step);
      return updated;
    });
  } catch(e){useMaskTool.setState({error:String(e)});}
  finally {if(versions.get(part.id)===version) versions.delete(part.id);}
}
let strokeQueue:Promise<void>=Promise.resolve();
export function finishMaskStroke(points:MaskPoint[],erase=false) {
  const s=sessionStore.getState(),tool=useMaskTool.getState(),key=sourceKey();
  const apply=()=>commitMaskStroke(s,tool,key,points,erase);
  if(tool.kind!=='brush')return apply();
  strokeQueue=strokeQueue.then(apply,apply);
  return strokeQueue;
}
async function commitMaskStroke(s:ReturnType<typeof sessionStore.getState>,tool:ReturnType<typeof useMaskTool.getState>,
    key:string,points:MaskPoint[],erase:boolean) {
  if(key!==sourceKey()||useMaskTool.getState().id!==tool.id)return;
  if(s.batchExporting||s.tool!=='mask'||!points.length||tool.job)return;
  const part:MaskPart={id:tool.kind==='brush'&&tool.part?tool.part:crypto.randomUUID(),kind:'brush',join:tool.join,on:true,points,radius:tool.radius,hardness:tool.hardness,flow:tool.flow};
  useMaskTool.setState({draft:[],error:''});
  try {
    if(tool.kind==='linear'||tool.kind==='radial'){
      if(points.length<2)return;
      part.kind=tool.kind;part.points=[points[0]!,points.at(-1)!];
    } else if(tool.kind==='objectPoint'||tool.kind==='objectBox'||tool.kind==='objectStroke'){
      if(!s.engineSession)return;const first=points[0]!,last=points.at(-1)!;
      const prompt=tool.kind==='objectBox'?'box':tool.kind==='objectStroke'?'stroke':'point';
      const selected=prompt==='box'?[{x:Math.min(first.x,last.x),y:Math.min(first.y,last.y)},{x:Math.max(first.x,last.x),y:Math.max(first.y,last.y)}]:prompt==='point'?[first]:points.filter((_,i)=>i%Math.max(1,Math.ceil(points.length/48))===0);
      const recipe={type:'smart' as const,target:'object',prompt,points:selected} as const;
      const job=crypto.randomUUID();useMaskTool.setState({job});
      startRecognition(s.engineSession,job);
      const result=await host().smartMask(s.engineSession,recipe,job).then(r=>sessionStore.getState().recognition?.id===job?r:null).finally(()=>{
        finishRecognition(job);if(useMaskTool.getState().job===job)useMaskTool.setState({job:''});
      });if(!result||key!==sourceKey())return;
      Object.assign(part,smartSelection(result,recipe),{kind:'raster',flow:1});
    } else if(tool.kind==='brush'&&!tool.follow&&tool.density===1&&tool.flow===1){
      part.recipe={type:'brush',path:points,radius:tool.radius,hardness:tool.hardness,flow:1,density:1,follow:false};
    } else {
      const img=await sourceGuide();
      if(key!==sourceKey() || sessionStore.getState().batchExporting)return;
      if(tool.kind==='brush'){
        const recipe={type:'brush' as const,path:points,radius:tool.radius,hardness:tool.hardness,flow:tool.flow,density:tool.density,follow:tool.follow};
        Object.assign(part,renderBrush(img,recipe),{recipe});
      } else {
        const sample=rgbAt(img,points[0]!);
        if(tool.kind==='colour'&&points.length>1){
          const a=points[0]!,b=points.at(-1)!, loX=Math.floor(Math.min(a.x,b.x)*img.width),hiX=Math.min(img.width-1,Math.floor(Math.max(a.x,b.x)*img.width));
          const loY=Math.floor(Math.min(a.y,b.y)*img.height),hiY=Math.min(img.height-1,Math.floor(Math.max(a.y,b.y)*img.height));
          const sum=[0,0,0];let count=0;
          for(let y=loY;y<=hiY;y++)for(let x=loX;x<=hiX;x++){for(let k=0;k<3;k++)sum[k]!+=img.data[4*(y*img.width+x)+k]!;count++;}
          if(count)sum.forEach((v,k)=>sample[k]=v/(count*255));
        }
        const recipe:RangeRecipe={type:tool.kind,sample,...defaultRange(sample)};
        Object.assign(part,renderRange(img,recipe),{recipe});
      }
      part.kind='raster';part.flow=1;
    }
    const state=sessionStore.getState();
    const layer=(tool.stage==='scene'?state.sidecar.params.sceneMasks:shownAdjustments(state).masks).find(m=>m.id===tool.id)??(tool.pendingPhoto===state.selection?tool.pending:undefined);
    if(key!==sourceKey()||useMaskTool.getState().id!==tool.id||useMaskTool.getState().stage!==tool.stage||!layer||state.batchExporting)return;
    if(tool.kind==='brush'&&useMaskTool.getState().part!==tool.part)return;
    if(tool.addSample&&tool.kind==='colour'&&part.recipe?.type==='colour'){
      const prev=layer.parts.find(p=>p.id===tool.part);
      if(prev?.recipe?.type==='colour'){
        const samples=prev.recipe.samples??[prev.recipe.sample];
        if(samples.length<5){beginGesture();await changeRecipe(tool.stage,layer.id,prev,{...prev.recipe,samples:[...samples,part.recipe.sample]});}
      }
      useMaskTool.setState({addSample:false});return;
    }
    const currentBrush=tool.kind==='brush' && layer.parts.find(p=>p.id===tool.part && (p.kind==='brush'||p.recipe?.type==='brush'));
    if (currentBrush) {
      const stroke: BrushStroke = {kind:part.kind==='raster'?'raster':'brush', points:part.points,
        radius:part.radius, hardness:part.hardness, flow:part.flow, erase,
        ...(part.raster?{raster:part.raster}:{}), ...(part.recipe?.type==='brush'?{recipe:part.recipe}:{})};
      beginGesture();
      editPart(tool.stage,layer.id,currentBrush.id,p=>({...p,additionalStrokes:[...(p.additionalStrokes??[]),stroke]}));
      return;
    }
    if(tool.kind==='brush'&&erase)return;
    if(layer.parts.length>=256)throw Error('每层最多支持 256 个组件。');
    beginGesture();
    if(tool.pending){changeLayers(tool.stage,ms=>[...ms,{...layer,parts:[part]}]);useMaskTool.setState({pending:undefined});}
    else updateMask(tool.stage,tool.id,m=>({...m,parts:[...m.parts,part]}));
    if(useMaskTool.getState().id===tool.id)useMaskTool.setState({part:part.id});
  } catch(e){useMaskTool.setState({error:String(e)});}
}

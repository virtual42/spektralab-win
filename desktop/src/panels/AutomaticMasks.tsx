import { useCallback, useEffect, useRef, useState } from 'react';
import { host } from '../host/client';
import { tz } from '../i18n';
import { newMask, type LocalMask, type MaskStage, type MaskPart } from '../shared/localMasks';
import { rasterBytes, type SmartRecipe } from '../shared/maskRaster';
import { smartSelection } from '../shared/smartSelection';
import { installSmartMasks, type MaskDestination } from '../state/maskTools';
import { sessionStore, shownDecode, startMaskDrawing, useSession, startRecognition, finishRecognition, stopRecognition } from '../state/session';
import { ModelInstall, useModelReady } from './ModelInstall';
import { DetectionPicker } from './SmartMasks';
import { MaskCheck, toolLabel, type SmartTool } from './MaskToolsMenu';

const body = {face:['Face skin','面部皮肤'],skin:['Body skin','身体皮肤'],hair:['Hair','头发'],eyes:['Eyes','眼部'],brows:['Eyebrows','眉毛'],lips:['Lips','嘴唇'],teeth:['Teeth','牙齿'],beard:['Facial hair','胡须'],clothes:['Clothing','衣服']} as const;
const scenery = {sky:['Sky','天空'],water:['Water','水面'],plants:['Vegetation','植被'],mountains:['Mountains','山体'],buildings:['Buildings','建筑'],snow:['Snow','雪'],ground:['Natural ground','自然地面'],pavement:['Artificial ground','人工地面']} as const;
type Body = keyof typeof body;
type Landscape = keyof typeof scenery;
type Hit = Awaited<ReturnType<ReturnType<typeof host>['segmentSource']>>['instances'][number];
type Job={sid:string;id:ReturnType<typeof crypto.randomUUID>;current:()=>boolean};
const label=(pair:readonly [string,string])=>tz(pair[0],pair[1]);
const fromLeft=(a:Hit,b:Hit)=>(a.bounds[0]+a.bounds[2])-(b.bounds[0]+b.bounds[2]);
function layer(name:string,parts:MaskPart[]){
  const m=newMask(name,shownDecode(sessionStore.getState()).lensCorrection);m.parts=parts;return m;
}
function instancePart(hit:Hit,recipe:SmartRecipe,name:string):MaskPart{
  const [x,y,r,b]=hit.bounds;
  return {id:crypto.randomUUID(),name,kind:'raster',join:'add',on:true,radius:.04,hardness:1,flow:1,points:[{x,y},{x:r,y:b}],raster:hit.raster,recipe};
}
function message(e:unknown){
  const text=e instanceof Error?e.message:String(e);
  if(/no face found/i.test(text))return tz('No visible face was found for this person. Try Entire person or another person.','未找到这位人物的可辨识面部。可以选择整个人或其他人物。');
  if(/no matching target|not found on|selected person or object not found|no selection found|未识别到所选目标/i.test(text))return tz('The selected feature was not found in this photo.','这张照片中未找到所选目标。');
  if(/missing|not installed|cannot find.*model/i.test(text))return tz('The required local model is unavailable. Check its installation in Settings.','所需的本机模型不可用，请在设置里重新检查模型。');
  return tz('Recognition failed. ','识别失败。')+text;
}
function toggle<T>(list:T[],item:T){return list.includes(item)?list.filter(v=>v!==item):[...list,item];}

export function AutomaticMasks({stage,destination,tool,done,back}:{stage:MaskStage;destination?:MaskDestination;tool:SmartTool;done:()=>void;back:()=>void}){
  const sid=useSession(s=>s.engineSession),blocked=useSession(s=>s.batchExporting||s.developing||s.redecoding);
  const supported=useSession(s=>!!s.hello?.methods?.includes('segment_source'));
  const primary=tool==='sky'||tool==='landscape'?'landscape':tool==='depth'?'depth':'subject';
  const ready=useModelReady(primary),partsReady=useModelReady('person');
  const [hits,setHits]=useState<Hit[]|null>(null),[chosen,setChosen]=useState<number[]>([]);
  const [parts,setParts]=useState<Body[]>([]),[whole,setWhole]=useState(true),[lands,setLands]=useState<Landscape[]>(['sky']);
  const [split,setSplit]=useState(false),[deviceDepth,setDeviceDepth]=useState(true);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[cancelled,setCancelled]=useState(false);
  const active=useRef<Job|null>(null);
  const [phase,setPhase]=useState('');
  useEffect(()=>host().onEvent(e=>{
    if(e.event==='progress' && e.progress_id===active.current?.id && typeof e.stage==='string')setPhase(e.stage);
  }),[]);
  const stop=useCallback(()=>{
    const job=active.current;active.current=null;
    if(job && sessionStore.getState().recognition?.id===job.id)stopRecognition();
  },[]);
  useEffect(()=>stop,[stop]);
  const run=async(fn:(job:Job)=>Promise<void>)=>{
    if(!sid||blocked||active.current)return;
    const photo=sessionStore.getState().selection;
    const job:Job={sid,id:crypto.randomUUID(),current:()=>active.current===job&&sessionStore.getState().recognition?.id===job.id&&sessionStore.getState().selection===photo&&sessionStore.getState().engineSession===sid&&!sessionStore.getState().batchExporting};
    startRecognition(sid,job.id);setPhase('mask-source');active.current=job;setBusy(true);setError('');setCancelled(false);
    try{await fn(job);}catch(e){if(job.current())setError(message(e));}
    finally{finishRecognition(job.id);if(active.current===job){active.current=null;setBusy(false);}}
  };
  const finish=(items:LocalMask[],job:Job,merge=false)=>{
    if(!job.current()||!items.length)return;
    if(merge&&!destination&&items.length>1){
      const first=items[0]!;first.name=items.map(m=>m.name).join('、');first.parts=items.flatMap(m=>m.parts);
      installSmartMasks(stage,[first]);
    }else installSmartMasks(stage,items,destination);
    startMaskDrawing();done();
  };
  const fromRecipe=async(recipe:SmartRecipe,name:string,job:Job)=>{
    const result=await host().smartMask(job.sid,recipe,job.id);
    if(!job.current())return;
    const pick=smartSelection(result,recipe);
    if(!pick.raster||!rasterBytes(pick.raster).some(v=>v>0))throw Error(tz('No selection found','未识别到所选目标')+' · '+name);
    return layer(name,[{id:crypto.randomUUID(),name,kind:'raster',join:'add',on:true,points:[],radius:.04,flow:1,hardness:1,...pick}]);
  };
  const detect=()=>void run(async job=>{
    if(tool==='sky'){
      const mask=await fromRecipe({type:'smart',target:'sky'},toolLabel('sky'),job);
      if(mask)finish([mask],job);return;
    }
    const {instances}=await host().segmentSource(job.sid,job.id);if(!job.current())return;
    if(tool==='people'||tool==='objects'){
      const rows=tool==='people'?instances.filter(v=>v.classId===1).sort(fromLeft):instances;
      setHits(rows);setChosen(rows.length?[0]:[]);return;
    }
    if(!instances.length){setHits([]);return;}
    const name=toolLabel(tool);
    const selected=layer(name,instances.map(hit=>instancePart(hit,{type:'smart',target:'instance',classId:hit.classId,
      person:instances.filter(p=>p.classId===hit.classId).sort(fromLeft).indexOf(hit)},name)));
    selected.invert=tool==='background';selected.smartGroup={type:'smart',target:'foreground'};
    finish([selected],job);
  });
  // Keep one automatic request for this explicit tool choice, including when an installation finishes.
  const detectRef=useRef(detect);useEffect(()=>{detectRef.current=detect;});
  const started=useRef(false);
  useEffect(()=>{
    if(started.current||!sid||blocked||!supported||!ready||tool==='landscape'||tool==='depth')return;
    const timer=setTimeout(()=>{started.current=true;detectRef.current();},0);
    return()=>clearTimeout(timer);
  },[sid,blocked,supported,ready,tool]);
  const create=()=>void run(async job=>{
    const layers:LocalMask[]=[];
    if(tool==='people'||tool==='objects'){
      for(const n of chosen){
        const hit=hits?.[n];if(!hit||!job.current())return;
        const person=tool==='people',name=(person?toolLabel('people'):toolLabel('object'))+' '+(n+1);
        if(!person||whole){
          const rank=person?n:hits!.filter(p=>p.classId===hit.classId).sort(fromLeft).indexOf(hit);
          layers.push(layer(name,[instancePart(hit,{type:'smart',target:person?'person':'instance',person:rank,...(person?{}:{classId:hit.classId})},name)]));
        }else for(const part of parts){
          if(!job.current())return;
          const mask=await fromRecipe({type:'smart',target:part,person:n},name+' · '+label(body[part]),job);
          if(mask)layers.push(mask);
        }
      }
    }else for(const k of tool==='depth'?['depth'] as const:lands){
      if(!job.current())return;
      const depth=k==='depth',recipe:SmartRecipe={type:'smart',target:k,...(depth?{deviceDepth,low:0,high:.5,softness:.05}:{})};
      const mask=await fromRecipe(recipe,depth?toolLabel('depth'):label(scenery[k]),job);if(mask)layers.push(mask);
    }
    finish(layers,job,!split);
  });
  const browse=tool==='people'||tool==='objects';
  const canCreate=browse?!!chosen.length&&(tool==='objects'||whole||(parts.length>0&&partsReady)):tool==='landscape'?lands.length>0:tool==='depth';
  const multiple=browse?chosen.length*(whole||tool==='objects'?1:parts.length)>1:lands.length>1;
  const automatic=tool!=='landscape'&&tool!=='depth';
  const retry=()=>{if(browse&&hits?.length&&canCreate)create();else detect();};
  return <div className="mask-task" aria-label={toolLabel(tool)}>
    <button type="button" className="mask-back" onClick={back}>‹ {tz('Selection tools','选区工具')}</button>
    <strong>{toolLabel(tool)}</strong>
    <ModelInstall group={primary}/>
    {!sid?<p role="status">{tz('Open a photo first.','请先打开照片。')}</p>:!supported?<p role="alert">{tz('This engine does not provide local recognition.','当前引擎不提供本机识别。')}</p>:null}
    {sid&&supported&&ready&&blocked&&!busy&&<p role="status">{tz('Waiting for the photo to be ready…','正在等待照片准备就绪…')}</p>}
    {busy&&<div className="mask-status" role="status">{phase==='mask-source'?tz('Preparing recognition image…','正在准备识别图…'):tool==='people'&&!hits?tz('Finding people…','正在查找人物…'):tool==='people'?tz('Analyzing selected parts…','正在分析所选部位…'):tz('Recognizing locally…','正在本机识别…')}<button type="button" className="mask-link" onClick={()=>{stop();setBusy(false);setCancelled(true);}}>{tz('Cancel','取消')}</button></div>}
    {error&&<p role="alert">{error}</p>}{cancelled&&<p role="status">{tz('Cancelled','已取消')}</p>}
    {hits?.length===0&&<p role="status">{tool==='people'?tz('No people found in this photo.','这张照片中未找到人物。'):tz('No matching subject found in this photo.','这张照片中未找到可识别的主体。')}</p>}
    {automatic&&!busy&&(error||cancelled||hits?.length===0)&&<button className="btn" disabled={blocked} onClick={retry}>{tz('Try again','重新识别')}</button>}
    {browse&&hits&&hits.length>0&&<fieldset disabled={busy}><legend>{tool==='people'?tz('Detected people','检测到的人物'):tz('Detected objects','检测到的对象')}</legend>
      <DetectionPicker hits={hits} people={tool==='people'} choose={n=>setChosen([n])}/>
      <div className="mask-options">{hits.map((_,n)=><MaskCheck key={n} label={(tool==='people'?toolLabel('people'):toolLabel('object'))+' '+(n+1)} on={chosen.includes(n)} onChange={()=>setChosen(toggle(chosen,n))}/>)}</div>
      {tool==='people'&&<><MaskCheck label={tz('Entire person','整个人')} on={whole} onChange={()=>{setWhole(!whole);if(!parts.length)setParts(['face']);}}/>
        <div className="mask-options">{(Object.keys(body) as Body[]).map(k=><MaskCheck key={k} label={label(body[k])} on={!whole&&parts.includes(k)} onChange={()=>{const next=toggle(whole?[]:parts,k);setWhole(!next.length);setParts(next);}}/>)}</div>
        {!whole&&<ModelInstall group="person"/>}</>}
    </fieldset>}
    {tool==='landscape'&&<div className="mask-options">{(Object.keys(scenery) as Landscape[]).map(k=><MaskCheck key={k} label={label(scenery[k])} on={lands.includes(k)} onChange={()=>setLands(toggle(lands,k))}/>)}</div>}
    {tool==='depth'&&<MaskCheck label={tz('Prefer embedded depth','优先使用内嵌深度图')} on={deviceDepth} onChange={()=>setDeviceDepth(!deviceDepth)}/>}
    {!destination&&multiple&&canCreate&&<MaskCheck label={tz('Create separate masks','分别创建蒙版')} on={split} onChange={()=>setSplit(!split)}/>}
    {canCreate&&<button type="button" className="btn primary" disabled={!sid||!supported||busy||blocked||(!ready&&!(tool==='depth'&&deviceDepth))} onClick={create}>{tz('Create mask','创建蒙版')}</button>}
  </div>;
}

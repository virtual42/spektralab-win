import { BRUSH_DEFAULTS } from '../state/maskTools';
import { defaultRange } from '../shared/maskRaster';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { useRef, useState, type KeyboardEvent } from 'react';
import { EdgeControls } from './SmartMasks';
import { MaskIcon, MaskCheck } from './MaskToolsMenu';
import { ScrubSlider } from '../controls/controls';
import { tz } from '../i18n';
import { type LocalMask, type MaskPart, type MaskStage, type MaskJoin } from '../shared/localMasks';
import type { RangeRecipe } from '../shared/maskRaster';
import { changeRecipe, editPart, selectMaskComponent, updateMask, useMaskTool } from '../state/maskTools';
import { settingsStore } from '../state/settings';
import { beginGesture, setParams, setAdjustments, startMaskDrawing } from '../state/session';

export type MaskCommand = {label:string;run:()=>void;disabled?:boolean};
export function MaskMore({label,items}:{label:string;items:MaskCommand[]}){
  const renameAction=useRef(false);
  return <Menu.Root><Menu.Trigger asChild><button type="button" className="mask-row-icon" title={label} aria-label={label}><MaskIcon name="more"/></button></Menu.Trigger>
    <Menu.Portal><Menu.Content className="menu mask-popup" align="end" sideOffset={3} collisionPadding={8} onCloseAutoFocus={e=>{if(renameAction.current){e.preventDefault();renameAction.current=false;}}}>
      {items.map(item=><Menu.Item className="menu-item" key={item.label} disabled={item.disabled} onSelect={()=>{renameAction.current=item.label===tz('Rename','重命名');item.run();}}>{item.label}</Menu.Item>)}
    </Menu.Content></Menu.Portal></Menu.Root>;
}
export function MaskVisibility({on,label,change}:{on:boolean;label:string;change:()=>void}){
  return <button type="button" className="mask-row-icon" aria-pressed={on} aria-label={label} title={label} onClick={change}><MaskIcon name={on?'eye':'eyeOff'}/></button>;
}
export function RenameMask({name,done}:{name:string;done:(value?:string)=>void}){
  const [value,setValue]=useState(name);
  const closed=useRef(false);
  function finish(next?:string){if(!closed.current){closed.current=true;done(next);}}
  const key=(e:KeyboardEvent)=>{if(e.key==='Escape'||e.key==='Enter'){e.preventDefault();e.stopPropagation();finish(e.key==='Enter'?value:undefined);}};
  return <input className="mask-rename" aria-label={tz('New name','新名称')} autoFocus onFocus={e=>e.target.select()} value={value} onChange={e=>setValue(e.target.value)} onKeyDown={key} onBlur={()=>finish(value)}/>;
}
export function copyLayer(stage:MaskStage,mask:LocalMask,invert:boolean,cross:boolean){
    beginGesture();
    const clone=structuredClone(mask);clone.id=crypto.randomUUID();clone.name+=invert?tz(' · inverse',' · 反相'):tz(' · copy',' · 副本');
    clone.invert=invert?!clone.invert:clone.invert;
    const adaptive=new Set(clone.adaptivePartIds);
    if(clone.adaptivePartIds)clone.adaptivePartIds=[];
    for(const p of clone.parts){const previous=p.id;p.id=crypto.randomUUID();if(adaptive.has(previous))clone.adaptivePartIds?.push(p.id);}
    const target=cross?(stage==='scene'?'finished':'scene'):stage;
    if(cross){for(const key of Object.keys(clone.deltas) as (keyof typeof clone.deltas)[])clone.deltas[key]=0;delete clone.grade;delete clone.amount;}
    if(target==='scene')setParams(p=>({...p,sceneMasks:[...p.sceneMasks,clone]}));
    else setAdjustments(a=>({...a,masks:[...a.masks,clone]}));
    useMaskTool.setState({stage:target,id:clone.id,part:'',pending:undefined,drawing:false,addSample:false});
    if(cross){settingsStore.getState().set('maskTab',target==='scene'?'preDev':'postDev');startMaskDrawing();}
}
export function componentName(p:MaskPart){
  if(p.name)return p.name;
  const k=p.recipe?.type??p.kind;
  return k==='colour'?tz('Color range','颜色范围'):k==='luminance'?tz('Luminance range','亮度范围'):k==='brush'?tz('Brush','画笔'):
    k==='linear'?tz('Linear gradient','线性渐变'):k==='radial'?tz('Radial gradient','径向渐变'):tz('Automatic selection','智能选区');
}
function componentIcon(p:MaskPart){
  const recipe=p.recipe;
  if(recipe?.type==='smart'){
    if(recipe.target==='sky'||recipe.target==='foreground'||recipe.target==='background')return recipe.target;
    if(recipe.target==='instance'||recipe.target==='object')return 'object';
    if(recipe.target==='depth')return 'range';
    return ['water','plants','mountains','buildings','snow','ground','pavement'].includes(recipe.target)?'landscape':'people';
  }
  if(p.kind==='linear'||p.kind==='radial'||p.kind==='brush')return p.kind;
  return recipe?.type==='brush'?'brush':'range';
}
export function MaskComponents({stage,mask,onDropPart}:{stage:MaskStage;mask:LocalMask;onDropPart:(e:React.DragEvent,part:string)=>void}){
 const chosen=useMaskTool(s=>s.part),[renaming,rename]=useState('');
 function duplicate(p:MaskPart,invert:boolean){
   if(mask.parts.length>=256)return;
   beginGesture();const copy={...structuredClone(p),id:crypto.randomUUID(),invert:invert?!p.invert:p.invert};
   updateMask(stage,mask.id,m=>({...m,parts:m.parts.flatMap(item=>item.id===p.id?[item,copy]:[item])}));useMaskTool.setState({part:copy.id});
 }
 return <div className="mask-children">{mask.parts.map(p=>{
   const name=componentName(p);
   const edit=(fn:(q:MaskPart)=>MaskPart)=>{beginGesture();editPart(stage,mask.id,p.id,fn);};
   const commands:MaskCommand[]=[
     {label:tz('Rename','重命名'),run:()=>rename(p.id)},
     {label:tz('Invert component','反相组件'),run:()=>edit(q=>({...q,invert:!q.invert}))},
     {label:tz('Duplicate part','复制组件'),run:()=>duplicate(p,false),disabled:mask.parts.length>=256},
     {label:tz('Duplicate inverted component','复制并反相组件'),run:()=>duplicate(p,true),disabled:mask.parts.length>=256},
     ...(['add','subtract','intersect'] as MaskJoin[]).map((join,i)=>({label:[tz('Combine by adding','组合为添加'),tz('Combine by subtracting','组合为减去'),tz('Combine by intersecting','组合为相交')][i]!,run:()=>edit(q=>({...q,join}))})),
     {label:tz('Remove part','移除组件'),run:()=>{beginGesture();updateMask(stage,mask.id,m=>({...m,parts:m.parts.filter(v=>v.id!==p.id)}));if(chosen===p.id)useMaskTool.setState({part:''});}},
   ];
   return <div key={p.id} className={'mask-item component'+(chosen===p.id?' selected':'')} draggable={renaming!==p.id} onDragStart={e=>{e.stopPropagation();e.dataTransfer.setData('application/spektralab-mask',JSON.stringify({stage,layer:mask.id,part:p.id}));}} onDragOver={e=>e.preventDefault()} onDrop={e=>onDropPart(e,p.id)}>
     {renaming===p.id?<RenameMask name={name} done={value=>{if(value?.trim()&&value.trim()!==name)edit(q=>({...q,name:value.trim()}));rename('');}}/>:
       <button type="button" className="mask-item-name" title={name} onDoubleClick={()=>rename(p.id)} onKeyDown={e=>{if(e.key==='F2'){e.preventDefault();rename(p.id);}}} aria-pressed={chosen===p.id} onClick={()=>{selectMaskComponent(stage,mask,p);if(p.kind==='brush'||p.recipe?.type==='brush')startMaskDrawing();}}><span className="mask-component-symbol"><MaskIcon name={componentIcon(p)}/><small>{p.join==='add'?'+':p.join==='subtract'?'−':'∩'}</small></span><span>{name}</span></button>}
     <MaskVisibility on={p.on} label={tz('Component visibility','显示组件')+' · '+name} change={()=>edit(q=>({...q,on:!q.on}))}/><MaskMore label={tz('Component actions','组件操作')} items={commands}/>
   </div>;
 })}</div>;
}

export function ComponentControls({stage,mask,selected}:{stage:MaskStage;mask:LocalMask;selected:MaskPart}){
  const edit=(fn:(p:MaskPart)=>MaskPart)=>editPart(stage,mask.id,selected.id,fn);
  const brush=selected?.recipe?.type==='brush'?selected.recipe:selected?.kind==='brush'?{type:'brush' as const,density:1,follow:false,path:selected.points,radius:selected.radius,hardness:selected.hardness,flow:selected.flow}:null;
  const range=selected?.recipe?.type==='colour'||selected?.recipe?.type==='luminance'?selected.recipe:null;
  const setRange=(patch:Partial<RangeRecipe>)=>{if(selected&&range)void changeRecipe(stage,mask.id,selected,{...range,...patch});};
  return <div className="mask-component-settings">
    {range?.type==='colour'&&<button className="btn" disabled={(range.samples?.length??1)>=5} onClick={()=>{useMaskTool.setState({kind:'colour',addSample:true});startMaskDrawing();}}>{tz('Add color sample','补充颜色取样')} ({range.samples?.length??1}/5)</button>}
    {selected.kind==='raster'&&!selected.additionalStrokes?.length&&<EdgeControls stage={stage} layer={mask.id} part={selected}/>}
    {selected.kind==='linear'&&<ScrubSlider label={tz('Transition width','过渡宽度')} range={[.01,2]} value={selected.transition??1} zero={1} onChange={transition=>edit(p=>({...p,transition}))}/>}
    {selected.kind==='radial'&&<><ScrubSlider label={tz('Rotation','旋转')} range={[-180,180]} value={selected.angle??0} onChange={angle=>edit(p=>({...p,angle}))}/>
    <ScrubSlider label={tz('Feather','羽化')} range={[0,1]} value={1-selected.hardness} zero={1-BRUSH_DEFAULTS.A.hardness} onChange={v=>edit(p=>({...p,hardness:1-v}))}/></>}
    {brush&&!selected.additionalStrokes?.length&&<>{(['density','flow','hardness','radius'] as const).map((key,i)=><ScrubSlider key={key} label={['笔触密度','笔触流量','笔触硬度','笔触半径'][i]!} range={key==='radius'?[.001,.25]:[0,1]} value={brush[key]} zero={BRUSH_DEFAULTS.A[key]} onChange={v=>void changeRecipe(stage,mask.id,selected,{...brush,[key]:v})}/>)}
       <MaskCheck label="此笔触自动贴边" on={brush.follow} onChange={follow=>void changeRecipe(stage,mask.id,selected,{...brush,follow})}/></>}
    {range&&<>{range.type==='colour'?<ScrubSlider label={tz('Color tolerance','颜色容差')} range={[0,1]} value={range.tolerance} zero={defaultRange(range.sample).tolerance} onChange={tolerance=>setRange({tolerance})}/>:
      <><ScrubSlider label={tz('Lower luminance','亮度下限')} range={[0,1]} value={range.low} zero={defaultRange(range.sample).low} onChange={low=>setRange({low:Math.min(low,range.high)})}/>
      <ScrubSlider label={tz('Upper luminance','亮度上限')} range={[0,1]} value={range.high} zero={defaultRange(range.sample).high} onChange={high=>setRange({high:Math.max(high,range.low)})}/></>}
      <ScrubSlider label={tz('Range falloff','范围过渡')} range={[0,1]} value={range.soft} zero={defaultRange(range.sample).soft} onChange={soft=>setRange({soft})}/></>}

  </div>;
}

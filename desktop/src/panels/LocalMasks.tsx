import { OVERLAY_OPACITY_DEFAULT } from '../state/maskTools';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { useState, useMemo, useRef, useEffect } from 'react';
import { useSettings } from '../state/settings';
import { maskPreview } from '../shared/maskPreview';
import { MaskComponents, MaskMore, MaskVisibility, RenameMask, copyLayer, type MaskCommand } from './MaskComponents';
import { AutomaticMasks } from './AutomaticMasks';
import { MaskCheck, MaskIcon, MaskToolsMenu, type SmartTool } from './MaskToolsMenu';
import { MaskInspector } from './MaskInspector';
import { ScrubSlider, Section } from '../controls/controls';
import { tz } from '../i18n';
import { newMask, type LocalMask, type MaskStage, type MaskJoin } from '../shared/localMasks';
import { beginGesture, pauseFullView, startMaskDrawing, shownAdjustments, shownDecode, useSession } from '../state/session';
import { changeLayers, updateMask, useMaskTool, startMaskPart, type DrawingTool } from '../state/maskTools';

function MaskThumb({mask,aspect}:{mask:LocalMask;aspect:number}){
  const src=useMemo(()=>{
    const c=document.createElement('canvas');c.width=36;c.height=28;
    const ctx=c.getContext('2d');if(!ctx)return;
    const image=ctx.createImageData(c.width,c.height),sample=maskPreview({...mask,on:true},aspect,36);
    for(let i=0;i<c.width*c.height;i++){
      const v=Math.round(255*sample({x:(i%c.width+.5)/c.width,y:(Math.floor(i/c.width)+.5)/c.height}));
      image.data.set([v,v,v,255],4*i);
    }
    ctx.putImageData(image,0,0);return c.toDataURL();
  },[mask,aspect]);
  return src?<img width={36} height={28} alt="" src={src}/>:null;
}
export function LocalMasksSection({stage}:{stage:MaskStage}){
  const active=useSettings(s=>s.rightModule==='masks'&&(s.maskTab==='follow'?s.parametersTab:s.maskTab)===(stage==='scene'?'preDev':'postDev'));
  const source=useSession(s=>JSON.stringify([s.selection,s.engineSession,s.pairLayer,shownDecode(s)]));
  return active?<MaskWorkspace key={source} stage={stage}/>:null;
}

const useListWindow=create(()=>({floating:false,position:{x:0,y:0}}));
function move(position:{x:number;y:number}){useListWindow.setState({position});}

function MaskWorkspace({stage}:{stage:MaskStage}){
  const s=useSession(s=>s),tool=useMaskTool();
  const layers=stage==='scene'?s.sidecar.params.sceneMasks:shownAdjustments(s).masks;
  const selected=tool.stage===stage?(layers.find(m=>m.id===tool.id)??(s.tool==='mask'&&tool.pendingPhoto===s.selection?tool.pending:undefined)):undefined;
  const [menu,openMenu]=useState<'new'|MaskJoin|null>(null),[smart,pickSmart]=useState<SmartTool|null>(null);
  const [dismissed,dismiss]=useState(false),[query,search]=useState(''),[searching,showSearch]=useState(false);
  const [closed,collapse]=useState(''),[renaming,rename]=useState('');
  const {position,floating}=useListWindow();
  const drag=useRef<{x:number;y:number}|null>(null),rail=useRef<HTMLDivElement>(null);
  const chooser=!!menu||(!dismissed&&!layers.length&&!selected&&!!s.selection);
  const choosingAtFit=s.view.fit && !!s.nativeSize && Math.max(s.nativeSize.width,s.nativeSize.height)>2560 && (chooser||!!smart);
  useEffect(()=>{if(choosingAtFit)return pauseFullView();},[choosingAtFit]);
  const dest=menu&&menu!=='new'&&selected?{id:selected.id,join:menu}:undefined;
  const close=()=>{openMenu(null);pickSmart(null);dismiss(true);};
  const open=(goal:'new'|MaskJoin)=>{openMenu(goal);pickSmart(null);useMaskTool.setState({drawing:false,addSample:false,draft:[]});};
  const draw=(kind:DrawingTool)=>{startMaskPart(stage,kind,dest?.join??'add',dest?selected:undefined);useMaskTool.setState({overlay:false});close();startMaskDrawing();};
  const select=(m:LocalMask)=>{useMaskTool.setState({stage,id:m.id,part:'',pending:undefined,drawing:false,addSample:false});collapse('');close();startMaskDrawing();};
  const change=(fn:(items:LocalMask[])=>LocalMask[])=>{beginGesture();changeLayers(stage,fn);};
  const drop=(e:React.DragEvent,target?:LocalMask,partBefore?:string)=>{
    e.preventDefault();e.stopPropagation();let src:{layer:string;part?:string;stage:MaskStage};
    try{src=JSON.parse(e.dataTransfer.getData('application/spektralab-mask'));}catch{return;}
    if(src.stage!==stage)return;const from=layers.find(m=>m.id===src.layer);if(!from)return;
    if(src.part){
      const source=from.parts.find(p=>p.id===src.part);if(!source)return;
      if(target&&target.id!==from.id&&target.parts.length>=256)return;
      const copy=e.ctrlKey?{...source,id:crypto.randomUUID()}:source;
      const to=target??newMask(tz('Mask','蒙版')+' '+(layers.length+1),shownDecode(s).lensCorrection);
      change(ms=>(target?ms:[...ms,to]).map(m=>{
        let parts=m.id===from.id&&!e.ctrlKey?m.parts.filter(p=>p.id!==source.id):m.parts;
        if(m.id===to.id){parts=[...parts];const at=parts.findIndex(p=>p.id===partBefore);parts.splice(at<0?parts.length:at,0,copy);}
        return parts===m.parts?m:{...m,parts};
      }));useMaskTool.setState({stage,id:to.id,part:copy.id,pending:undefined,drawing:false});return;
    }
    if(!target||target.id===from.id)return;change(ms=>{const rest=ms.filter(m=>m.id!==from.id);rest.splice(rest.findIndex(m=>m.id===target.id),0,from);return rest;});
  };
  const anchor=()=>{const r=rail.current?.getBoundingClientRect();return {x:Math.max(0,(r?.left??innerWidth)-Math.min(294,innerWidth)-6),y:Math.min(innerHeight-55,Math.max(0,r?.top??80))};};
  const clamp=(p:{x:number;y:number})=>({x:Math.max(0,Math.min(innerWidth-Math.min(294,innerWidth),p.x)),y:Math.max(0,Math.min(innerHeight-55,p.y))});
  useEffect(()=>{if(!floating)return;const resize=()=>move(clamp(useListWindow.getState().position));window.addEventListener('resize',resize);return()=>window.removeEventListener('resize',resize);},[floating]);
  const toggleFloat=()=>{if(!floating)move(anchor());useListWindow.setState({floating:!floating});};
  function item(m:LocalMask){
    const active=selected?.id===m.id,expanded=active&&closed!==m.id;
    const commands:MaskCommand[]=[
      {label:tz('Rename','重命名'),run:()=>rename(m.id)},
      {label:tz('Duplicate layer','复制图层'),run:()=>copyLayer(stage,m,false,false)},
      {label:tz('Duplicate and invert','复制并反相'),run:()=>copyLayer(stage,m,true,false)},
      {label:tz('Invert mask','反相蒙版'),run:()=>{beginGesture();updateMask(stage,m.id,q=>({...q,invert:!q.invert}));}},
      {label:tz('Intersect with…','与选区相交…'),run:()=>{select(m);open('intersect');}},
      {label:stage==='scene'?tz('Use selection after development','成片复用选区'):tz('Use selection before development','显影前复用选区'),run:()=>copyLayer(stage,m,false,true)},
      {label:tz('Remove mask','移除蒙版'),run:()=>{change(ms=>ms.filter(q=>q.id!==m.id));if(active)useMaskTool.setState({id:'',part:'',pending:undefined,drawing:false});}},
    ];
    return <div className="mask-branch" key={m.id} draggable={renaming!==m.id}
      onDragStart={e=>{e.dataTransfer.setData('application/spektralab-mask',JSON.stringify({stage,layer:m.id}));e.dataTransfer.effectAllowed='copyMove';}}
      onDragOver={e=>e.preventDefault()} onDrop={e=>drop(e,m)}>
      <div className={'mask-item layer'+(active?' selected':'')}>
        <button className="mask-row-icon" aria-label={expanded?tz('Collapse components','折叠组件'):tz('Expand components','展开组件')} aria-expanded={expanded}
          onClick={()=>expanded?collapse(m.id):select(m)}><MaskIcon name={expanded?'down':'right'}/></button>
        {renaming===m.id?<RenameMask name={m.name} done={v=>{if(v?.trim()&&v.trim()!==m.name){beginGesture();updateMask(stage,m.id,q=>({...q,name:v.trim()}));}rename('');}}/>:
        <button className="mask-item-name" title={m.name} onDoubleClick={()=>rename(m.id)} onKeyDown={e=>{if(e.key==='F2'){e.preventDefault();rename(m.id);}}} aria-pressed={active} onClick={()=>select(m)}><MaskThumb mask={m} aspect={s.nativeSize?s.nativeSize.width/s.nativeSize.height:1}/><span>{m.name}</span></button>}
        <MaskVisibility on={m.on} label={tz('Mask visibility','显示蒙版')+' · '+m.name} change={()=>{beginGesture();updateMask(stage,m.id,q=>({...q,on:!q.on}));}}/>
        <MaskMore label={tz('Mask actions','蒙版操作')} items={commands}/>
      </div>
      {expanded&&<MaskComponents mask={m} stage={stage} onDropPart={(e,p)=>drop(e,m,p)}/>}
      {active&&<div className="mask-combine">{(['add','subtract'] as const).map(op=><button className="btn" key={op} onClick={()=>open(op)}><MaskIcon name={op==='add'?'plus':'minus'}/>{op==='add'?tz('Add','添加'):tz('Subtract','减去')}</button>)}</div>}
    </div>;
  }
  const newTitle=tz('+ New mask','＋ 新建蒙版'),listTitle=tz('Mask list','蒙版列表');
  const floatTitle=floating?tz('Dock mask list','停靠蒙版列表'):tz('Float mask list','浮动蒙版列表');
  const visible=layers.filter(m=>[m.name,...m.parts.map(p=>p.name??'')].some(name=>name.toLocaleLowerCase().includes(query.toLocaleLowerCase())));
  const picker=smart?<AutomaticMasks key={smart} stage={stage} destination={dest} tool={smart} done={close} back={()=>pickSmart(null)}/>:
      <div>{dest&&<div className="mask-destination">{selected?.name} · {dest.join==='add'?tz('Add','添加'):dest.join==='subtract'?tz('Subtract','减去'):tz('Intersect','相交')}</div>}
        <MaskToolsMenu draw={draw} smart={pickSmart} cancel={close}/></div>;
  function treeKey(e:React.KeyboardEvent<HTMLDivElement>){
    const target=e.target as HTMLElement;
    if(!target.matches('.mask-item-name'))return;
    const rows=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.mask-item-name'));
    const index=rows.indexOf(target as HTMLButtonElement),branch=target.closest('.mask-branch');
    const toggle=branch?.querySelector<HTMLButtonElement>('.layer button[aria-expanded]');
    let next:HTMLButtonElement|undefined|null;
    switch(e.key){
      case 'ArrowDown':next=rows[index+1];break;
      case 'ArrowUp':next=rows[index-1];break;
      case 'Home':next=rows[0];break;
      case 'End':next=rows.at(-1);break;
      case 'ArrowRight':
        if(!target.closest('.layer'))return;
        if(toggle?.ariaExpanded==='false')toggle.click();
        else next=branch?.querySelector<HTMLButtonElement>('.component .mask-item-name');
        break;
      case 'ArrowLeft':
        if(target.closest('.component'))next=branch?.querySelector<HTMLButtonElement>('.layer .mask-item-name');
        else if(toggle?.ariaExpanded==='true')toggle.click();
        break;
      default:return;
    }
    e.preventDefault();e.stopPropagation();if(next){next.focus();next.click();}
  }
  const organizer=<div className="mask-organizer">
    {floating&&<div className="mask-drag-handle" onPointerDown={e=>{drag.current={x:e.clientX-position.x,y:e.clientY-position.y};e.currentTarget.setPointerCapture(e.pointerId);}}
      onPointerMove={e=>{if(drag.current)move(clamp({x:e.clientX-drag.current.x,y:e.clientY-drag.current.y}));}} onLostPointerCapture={()=>{drag.current=null;}}>{listTitle}</div>}
    <div className="mask-list-bar">
      <button className="mask-new" aria-label={newTitle} aria-expanded={chooser&&!smart} disabled={!s.selection||s.batchExporting} onDragOver={e=>e.preventDefault()} onDrop={e=>drop(e)} onClick={()=>open('new')}><MaskIcon name="plus"/><span>{tz('New mask','新建蒙版')}</span></button>
      {!chooser&&layers.length>0&&<button className="mask-row-icon" title={tz('Search masks','搜索蒙版')} aria-label={tz('Search masks','搜索蒙版')} aria-expanded={searching} onClick={()=>{showSearch(!searching);search('');}}><MaskIcon name="search"/></button>}
      <button className="mask-row-icon" aria-label={floatTitle} title={floatTitle} onClick={toggleFloat}><MaskIcon name="float"/></button>
    </div>
    {(!chooser||floating)&&<>
      {searching&&<input type="search" autoFocus aria-label={tz('Search masks','搜索蒙版')} placeholder={tz('Search masks','搜索蒙版')} value={query} onChange={e=>search(e.target.value)}/>}
      <div className="mask-list" onKeyDown={treeKey}>{visible.map(item)}</div>
      {searching&&!visible.length&&<p role="status">{tz('No matching masks','没有匹配的蒙版')}</p>}
      {(selected||layers.length>0)&&<div className="mask-overlay-tools">
        <div className="mask-overlay-bar"><MaskCheck label={tz('Overlay','叠加显示')} on={tool.overlay} onChange={overlay=>useMaskTool.setState({overlay})}/>
          <input type="color" aria-label={tz('Overlay color','叠加颜色')} value={tool.color} onChange={e=>useMaskTool.setState({color:e.target.value})}/></div>
        <details><summary>{tz('Overlay options','叠加选项')}</summary>
          <select aria-label={tz('Overlay mode','叠加模式')} value={tool.monochrome?'whiteBlack':tool.mode} onChange={e=>useMaskTool.setState({mode:e.target.value as typeof tool.mode,monochrome:e.target.value==='whiteBlack',overlay:true})}>
            {Object.entries({color:tz('Color overlay','彩色叠加'),colorMono:tz('Color on monochrome','彩色叠加于黑白照片'),onBlack:tz('Image on black','照片／黑底'),onWhite:tz('Image on white','照片／白底'),onGray:tz('Image on gray','照片／灰底'),whiteBlack:tz('White on black','白色选区／黑底')}).map(([k,n])=><option value={k} key={k}>{n}</option>)}</select>
          <ScrubSlider label={tz('Overlay opacity','叠加透明度')} range={[0,1]} value={tool.alpha} zero={OVERLAY_OPACITY_DEFAULT} onChange={alpha=>useMaskTool.setState({alpha})}/>
          <MaskCheck label={tz('Show pins','显示控制点')} on={tool.pins} onChange={pins=>useMaskTool.setState({pins})}/>
          <MaskCheck label={tz('Black and white overlay','黑白蒙版预览')} on={tool.monochrome} onChange={monochrome=>useMaskTool.setState({monochrome,mode:monochrome?'whiteBlack':'color',overlay:true})}/>
        </details></div>}
    </>}
  </div>;
  return <Section id={`masks-${stage}`} title={stage==='scene'?tz('Scene masks','显影前蒙版'):tz('Print masks','成片蒙版')}>
    <div ref={rail} className="mask-workspace">
      {floating?<><button className="mask-link" onClick={toggleFloat}>{tz('Dock mask list','停靠蒙版列表')}</button>
        {createPortal(<aside className="floating-masks" role="dialog" aria-label={listTitle} style={{left:position.x,top:position.y,maxHeight:`min(72vh, calc(100vh - ${position.y+3}px))`}}>{organizer}</aside>,document.body)}</>:organizer}
      {chooser&&<div className="mask-organizer mask-creation">{picker}</div>}
      {!chooser&&!selected&&layers.length>0&&<p className="caption">{tz('Select a mask to adjust it.','选择一张蒙版后即可调节。')}</p>}
      {s.pair&&<p className="caption">{tz('Scene masks edit the composed negative. Print masks follow the selected layer.','显影前蒙版作用于拼接底片。成片蒙版跟随所选层。')}</p>}
      {selected&&!chooser&&<MaskInspector key={selected.id} stage={stage} selected={selected} drawing={tool.drawing} finish={()=>useMaskTool.setState({drawing:false})}/>}
    </div>
  </Section>;
}

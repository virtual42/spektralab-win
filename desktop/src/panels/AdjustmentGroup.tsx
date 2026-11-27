import { useEffect, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { MaskIcon } from './MaskToolsMenu';
import { Disclosure, Reset } from '../controls/icons';
import { t, tz } from '../i18n';
import { CURVES_IDENTITY } from '../shared/adjustments';
import type { AdjustmentTarget, AdjustmentGroup as Group } from '../shared/adjustmentGroups';
import { clearAdjustmentGroup, holdAdjustmentGroup, toggleAdjustmentGroup, setAdjustments, useSession, shownAdjustments } from '../state/session';

const titles:Record<Group,[string,string]>={tone:['Tone','色调'],color:['Color','颜色'],points:['Point Color','点颜色'],
  grading:['Color Grading','颜色分级'],curve:['Curve','曲线'],effects:['Effects','效果'],detail:['Detail','细节']};
const initialOrder:Group[]=['tone','color','points','grading','curve','effects','detail'];
interface GroupView {order:Group[];favorites:Group[];solo:boolean;active:string}
const empty:GroupView={order:initialOrder,favorites:[],solo:false,active:''};
type Scope = 'global' | 'scene-mask' | 'print-mask';
function loadView(scope:Scope):GroupView {
  try {
    const v=JSON.parse(localStorage.getItem('classic-grade-groups.'+scope) ?? localStorage.getItem('classic-grade-groups') ?? '{}') as Partial<GroupView>;
    if (!Array.isArray(v.order) || v.order.length !== initialOrder.length || !initialOrder.every(g=>v.order!.includes(g))) return empty;
    return {order:v.order, favorites:initialOrder.filter(k=>v.favorites?.includes(k)), solo:v.solo===true, active:''};
  } catch { return empty; }
}
const views = create<Record<Scope,GroupView>>(()=>({global:loadView('global'),'scene-mask':loadView('scene-mask'),'print-mask':loadView('print-mask')}));
function updateView(scope: Scope, patch:Partial<GroupView>) {
  const next={...views.getState()[scope],...patch};
  views.setState({[scope]:next});
  try { localStorage.setItem('classic-grade-groups.'+scope,JSON.stringify(next)); } catch { /* Read-only preferences. */ }
}
export function GradeGroupList({stage,layer,groups}: {stage:AdjustmentTarget['stage'];layer?:string;groups:Partial<Record<Group,ReactNode>>}) {
  const scope:Scope=layer ? stage==='scene' ? 'scene-mask' : 'print-mask' : 'global';
  const view=views(s=>s[scope]);
  const visible=view.order.filter(g=>Object.hasOwn(groups,g));
  const ordered=[...visible.filter(g=>view.favorites.includes(g)),...visible.filter(g=>!view.favorites.includes(g))];
  const move=(g:Group,other:Group)=>{
    const order=[...view.order],a=order.indexOf(g),b=order.indexOf(other);
    [order[a],order[b]]=[order[b]!,order[a]!];updateView(scope,{order});
  };
  return <div className="grade-groups">{ordered.map((group,i)=>{
    const peer=(at:number)=>{
      const other=ordered[at];
      return other && view.favorites.includes(other)===view.favorites.includes(group) ? ()=>move(group,other) : undefined;
    };
    return <AdjustmentGroup key={group} target={{stage,layer,group}} initial={group==='tone'||group==='color'||(!layer&&group==='curve')}
      view={view} setView={patch=>updateView(scope,patch)} up={peer(i-1)} down={peer(i+1)}>{groups[group]}</AdjustmentGroup>;
  })}</div>;
}
function AdjustmentGroup({target,initial,children,view,setView,up,down}:{target:AdjustmentTarget;initial:boolean;children:ReactNode;
  view:GroupView;setView:(patch:Partial<GroupView>)=>void;up?:()=>void;down?:()=>void}) {
  const [expanded,setOpen]=useState(initial), held=useRef(false);
  const key=[target.stage,target.layer??'',target.group].join('/');
  const open=view.solo?view.active===key:expanded;
  const favorite=view.favorites.includes(target.group);
  const title=tz(...titles[target.group]),compare=tz('Hold to compare','按住对比')+' · '+title;
  const off=useSession(s=>{
    const a=shownAdjustments(s);
    const owner=target.stage==='scene'?s.sidecar.params.sceneMasks.find(m=>m.id===target.layer):target.layer?a.masks.find(m=>m.id===target.layer):a;
    return !!owner?.disabledGroups?.includes(target.group);
  });
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined), consumed=useRef(false);
  const release=(cancelled=false)=>{
    clearTimeout(timer.current);timer.current=undefined;
    if(held.current){held.current=false;holdAdjustmentGroup();}
    if(cancelled)consumed.current=true;
  };
  useEffect(()=>{const cancel=()=>release(true);window.addEventListener('blur',cancel);return()=>{window.removeEventListener('blur',cancel);cancel();};},[target.layer,target.group,target.stage]);
  const press=()=>{
    release();consumed.current=false;
    timer.current=setTimeout(()=>{timer.current=undefined;held.current=true;consumed.current=true;holdAdjustmentGroup(target);},300);
  };
  const click=()=>{if(!consumed.current)toggleAdjustmentGroup(target);consumed.current=false;};
  const help=tz('Click to toggle this group. Hold to compare.','单击开关分组，按住临时对比。');
  return <div data-adjustment-group={target.group} className="adjustment-group">
    <div className="adjustment-heading"><button type="button" className="adjustment-disclosure" aria-expanded={open} onClick={()=>{setOpen(!open);if(view.solo)setView({active:open?'':key});}}><Disclosure size={12}/>{title}</button>
      <Menu.Root><Menu.Trigger asChild><button className="icon-btn" aria-label={title+' · '+tz('Options','选项')}>⋯</button></Menu.Trigger>
      <Menu.Portal><Menu.Content className="menu grade-menu" align="end" sideOffset={3} collisionPadding={8}>
        {!target.layer && target.group==='curve' && <Menu.Item className="menu-item" onSelect={()=>setAdjustments(a=>({...a,curves:CURVES_IDENTITY}))}>{t('helpResetChannels')}</Menu.Item>}
        <Menu.CheckboxItem className="menu-item" checked={favorite} onSelect={()=>setView({favorites:favorite?view.favorites.filter(g=>g!==target.group):[...view.favorites,target.group]})}>{favorite?tz('Remove favorite','取消收藏'):tz('Favorite group','收藏分组')}</Menu.CheckboxItem>
        <Menu.CheckboxItem className="menu-item" checked={view.solo} onSelect={()=>setView({solo:!view.solo,active:key})}>{tz('Solo mode','单组展开')}</Menu.CheckboxItem>
        <Menu.Item className="menu-item" disabled={!up} onSelect={up}>{tz('Move up','上移')}</Menu.Item>
        <Menu.Item className="menu-item" disabled={!down} onSelect={down}>{tz('Move down','下移')}</Menu.Item>
      </Menu.Content></Menu.Portal></Menu.Root>
      <button className="icon-btn group-eye" type="button" title={help} aria-label={compare} aria-description={help} aria-pressed={!off}
        onPointerDown={e=>{if(e.button===0){e.currentTarget.setPointerCapture(e.pointerId);press();}}}
        onPointerUp={()=>release()} onPointerCancel={()=>release(true)} onLostPointerCapture={()=>{if(held.current||timer.current)release(true);}}
        onBlur={()=>release(true)} onClick={click}
        onKeyDown={e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();if(!e.repeat)press();}}}
        onKeyUp={e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();release();click();}}}>
        <MaskIcon name={off?'eyeOff':'eye'}/>
      </button><button className="icon-btn" title={tz('Reset group','重置分组')+' · '+title} aria-label={tz('Reset group','重置分组')+' · '+title} onClick={()=>clearAdjustmentGroup(target)}><Reset size={14}/></button></div>
    {open && <div className="adjustment-content">{children}</div>}
  </div>;
}

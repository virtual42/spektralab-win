import { useState } from 'react';
import { tz } from '../i18n';
import type { DrawingTool } from '../state/maskTools';

export type SmartTool = 'foreground'|'background'|'sky'|'landscape'|'people'|'objects'|'depth';
type Tool = DrawingTool | SmartTool | 'object' | 'range';
const labels:Record<Tool,[string,string]>={
  foreground:['Subject','主体'],sky:['Sky','天空'],background:['Background','背景'],landscape:['Landscape','风景'],
  people:['People','人物'],object:['Objects','对象'],objects:['Detected objects','已检测对象'],
  objectPoint:['Point at object','物体点选'],objectBox:['Object rectangle','物体框选'],objectStroke:['Paint over object','物体粗刷'],
  brush:['Brush','画笔'],linear:['Linear gradient','线性渐变'],radial:['Radial gradient','径向渐变'],
  range:['Range','范围'],colour:['Color range','颜色范围'],luminance:['Luminance range','亮度范围'],depth:['Depth range','深度范围'],
};
export const toolLabel=(tool:Tool)=>tz(...labels[tool]);
const paths={
  foreground:'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5 M7 18c0-5 2-6 5-6s5 1 5 6 M15 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  sky:'M2 4h20v16H2z M3 16l4-5 4 4 4-6 6 7 M7 7h2',background:'M2 4h20v16H2z M7 18c0-4 2-6 5-6s5 2 5 6 M15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  landscape:'m2 19 7-12 5 7 3-5 5 10z M5 5h2',object:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6 M8 8l9 5-4 1-2 4z',
  brush:'m8 15 9-12 3 2-10 12 M9 16c-5-3-4 4-7 4 4 2 9 1 7-4Z',linear:'M3 5h18 M3 12h18 M3 19h18 M9 6v12 M15 6v12',
  radial:'M21 12a9 7 0 1 1-18 0 9 7 0 1 1 18 0Z M12 10v4m-2-2h4',range:'m4 16 10-11 5 5L8 20H4z M14 4l2-2 6 6-2 2',
  people:'M15 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z M5 20v-2c0-6 14-6 14 0v2 M18 5c3 0 3 5 0 5 M20 13c2 1 2 3 2 5',
  eye:'M2 12c5-8 15-8 20 0-5 8-15 8-20 0Z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  eyeOff:'m3 3 18 18 M3 10l-1 2c3 5 8 7 13 5 M8 7c5-2 10 0 14 5l-3 3',
  more:'M5 12h1m5 0h1m5 0h1',float:'M3 7h14v13H3z M9 7V3h12v12h-4',down:'m5 9 7 7 7-7',right:'m9 5 7 7-7 7',
  plus:'M12 4v16 M4 12h16',minus:'M4 12h16',search:'M16 10a6 6 0 1 1-12 0 6 6 0 1 1 12 0Z m-2 5 7 6',
};
export function MaskIcon({name}:{name:keyof typeof paths}){
  return <svg className="mask-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name==='more'?3:1.55} strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>;
}
export function MaskCheck({on,label,onChange}:{on:boolean;label:string;onChange:(value:boolean)=>void}){
  return <label className="mask-check"><input type="checkbox" checked={on} aria-checked={on} onChange={e=>onChange(e.target.checked)}/><span>{label}</span></label>;
}
const drawTools:DrawingTool[]=['brush','linear','radial','colour','luminance','objectPoint','objectBox','objectStroke'];
export function MaskToolsMenu({draw,smart,cancel}:{draw:(t:DrawingTool)=>void;smart:(t:SmartTool)=>void;cancel:()=>void}){
  const [sub,expand]=useState<'object'|'range'|null>(null);
  const [favorites,setFavorites]=useState<string[]>(()=>{try{return JSON.parse(localStorage.getItem('classic-mask-favorites')??'[]');}catch{return [];}});
  const choose=(k:Tool)=>{if(k==='object'||k==='range'){expand(sub===k?null:k);return;}if(drawTools.includes(k as DrawingTool))draw(k as DrawingTool);else smart(k as SmartTool);};
  function row(k:Tool,child=false){
    const group=k==='object'||k==='range';
    const icon=k.startsWith('object')?'object':k==='colour'||k==='luminance'||k==='depth'?'range':k as keyof typeof paths;
    return <button type="button" key={k} className={'mask-tool-row'+(child?' nested':'')} aria-expanded={group?sub===k:undefined} onClick={()=>choose(k)}
      onContextMenu={e=>{if(!drawTools.includes(k as DrawingTool))return;e.preventDefault();const next=favorites.includes(k)?favorites.filter(f=>f!==k):[...favorites,k];setFavorites(next);localStorage.setItem('classic-mask-favorites',JSON.stringify(next));}}>
      <MaskIcon name={icon}/><span>{toolLabel(k)}</span>{group?<MaskIcon name={sub===k?'down':'right'}/>:favorites.includes(k)?<span aria-label={tz('Favorite','收藏')}>★</span>:null}</button>;
  }
  return <div className="mask-tool-picker" aria-label={tz('Selection tools','选区工具')}>
    <div className="mask-quick-tools">{(['foreground','sky','background'] as const).map(k=><button key={k} type="button" onClick={()=>smart(k)}><MaskIcon name={k}/><span>{toolLabel(k)}</span></button>)}</div>
    {row('landscape')}{row('object')}{sub==='object'&&(['objects','objectPoint','objectBox','objectStroke'] as const).map(k=>row(k,true))}
    {(['brush','linear','radial'] as const).map(k=>row(k))}{row('range')}{sub==='range'&&(['colour','luminance','depth'] as const).map(k=>row(k,true))}
    <div className="mask-tool-people">{row('people')}</div><button type="button" className="mask-link" onClick={cancel}>{tz('Cancel','取消')}</button>
  </div>;
}

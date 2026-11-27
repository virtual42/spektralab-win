import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { MaskCheck } from './MaskToolsMenu';
import { ScrubSlider, signed } from '../controls/controls';
import { tz } from '../i18n';
import type { PhotoGrade } from '../shared/photoGrade';
import { MAX_SWATCHES, newPointColor, pointColors, type PointColor } from '../shared/pointColor';
import { colourGuide, pointGuideAdjustments, setupTarget, useColourTarget } from '../state/colourTarget';
import { useSession } from '../state/session';

export function PointColors({grade,change,layer}:{grade:PhotoGrade;change:(fn:(g:PhotoGrade)=>PhotoGrade)=>void;layer?:string}){
  const selection=useSession(s=>s.selection), sid=useSession(s=>s.engineSession);
  const geometry=useSession(s=>s.sidecar.geometry), params=useSession(s=>s.sidecar.params);
  const owner=useId(), target=useColourTarget(), [selected,select]=useState(0);
  const preview=target.rangeOwner===owner;
  const adjustments=useSession(s=>s.sidecar.adjustments);
  const guideSettings=useMemo(()=>preview?JSON.stringify(pointGuideAdjustments(adjustments,layer)):'',[preview,adjustments,layer]);
  const show=(on:boolean)=>useColourTarget.setState({rangeOwner:on?owner:undefined,range:undefined,swatch:undefined});
  const mounted=useRef(true);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const swatches=useMemo(()=>pointColors(grade),[grade]), index=Math.min(selected,swatches.length-1), swatch=swatches[index];
  const set=(fn:(list:PointColor[])=>PointColor[])=>change(g=>({...g,sample:undefined,pointHue:undefined,pointSat:undefined,pointLight:undefined,tolerance:undefined,swatches:fn(pointColors(g))}));
  const update=(patch:Partial<PointColor>)=>set(v=>v.map((q,i)=>i===index?{...q,...patch}:q));
  const pick=(replace:boolean)=>void setupTarget(rgb=>{
    if(!mounted.current)return;
    if(replace){update({rgb});return;}
    set(list=>list.length<MAX_SWATCHES?[...list,newPointColor(rgb)]:list);select(swatches.length);
  },'saturation',layer);
  useEffect(()=>{
    if(!preview||!sid||!selection)return;
    let live=true;void colourGuide(layer).then(image=>{if(live&&image&&useColourTarget.getState().rangeOwner===owner)useColourTarget.setState({range:{selection,image,layer}});}).catch(e=>{if(live)useColourTarget.setState({error:String(e)});});
    return()=>{live=false;};
  },[preview,sid,selection,layer,geometry,params,guideSettings,owner]);
  useEffect(()=>{if(preview)useColourTarget.setState({swatch});},[preview,swatch]);
  useEffect(()=>()=>{if(useColourTarget.getState().rangeOwner===owner)useColourTarget.setState({rangeOwner:undefined,range:undefined,swatch:undefined});},[owner]);
  return <><div className="row" style={{flexWrap:'wrap'}}>{swatches.map((s,i)=><button key={i} className={'btn'+(i===index?' primary':'')}
    aria-label={tz('Color sample','色样')+' '+(i+1)} aria-pressed={i===index} onClick={()=>select(i)}
    style={{borderBottom:'4px solid rgb('+s.rgb.map(v=>Math.round(v*255)).join(' ')+')'}}>{i+1}</button>)}
    <button className="btn" disabled={target.busy||swatches.length>=MAX_SWATCHES} onClick={()=>pick(false)}>{tz('Sample a color','吸取新色样')}</button></div>
    {target.action&&<button className="btn" onClick={()=>useColourTarget.setState({action:undefined})}>{tz('Cancel sampling','取消取样')}</button>}
    {swatch&&<><div className="row"><button className="btn" onClick={()=>pick(true)}>{tz('Resample','重新取样')}</button>
      <button className="btn" onClick={()=>{set(list=>list.filter((_,i)=>i!==index));if(swatches.length===1)show(false);}}>{tz('Remove swatch','移除色样')}</button></div>
      <MaskCheck label={tz('Visualize range on canvas','在成片上预览范围')} on={preview} onChange={show}/>
      <ScrubSlider label={tz('Range','选色范围')} range={[.01,1]} value={swatch.range} zero={newPointColor(swatch.rgb).range} onChange={range=>update({range})}/>
      {(['色相范围','饱和度范围','明度范围'] as const).map((title,i)=><ScrubSlider key={title} label={tz(['Hue range','Saturation range','Luminance range'][i]!,title)}
        value={swatch.widths[i]!} range={[.02,2]} zero={1} onChange={v=>update({widths:swatch.widths.map((x,j)=>j===i?v:x)})}/>)}
      {(['hue','saturation','luminance'] as const).map((key,i)=><ScrubSlider key={key} label={tz(['Hue shift','Saturation shift','Luminance shift'][i]!,['色相偏移','饱和度偏移','明度偏移'][i]!)}
        range={[-100,100]} value={swatch[key]} format={signed(0)} onChange={v=>update({[key]:v})}/>)}</>}
    {target.error&&<p role="alert">{target.error}</p>}</>;
}

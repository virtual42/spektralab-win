import { useRef } from 'react';
import type { MaskCoordinates } from '../shared/maskCoordinates';
import { type Point } from '../shared/geometry';
import type { LocalMask, MaskPart } from '../shared/localMasks';
import { beginGesture } from '../state/session';
import { editPart, useMaskTool } from '../state/maskTools';

type Handle='move'|'axis'|'end'|'rotate'|'falloff';
export function GradientHandles({mask,mapping,style}:{mask:LocalMask;mapping:MaskCoordinates;style:React.CSSProperties}){
  const native=mapping.size;
  const tool=useMaskTool(), part=mask.parts.find(p=>p.id===tool.part), svg=useRef<SVGSVGElement>(null);
  const drag=useRef<{which:Handle;origin:Point;part:MaskPart}|null>(null);
  if(!part||!part.on||(part.kind!=='linear'&&part.kind!=='radial')||part.points.length<2)return null;
  const a=part.points[0]!, b=part.points.at(-1)!, aspect=native.width/native.height;
  const linear=part.kind==='linear', center=linear?{x:(a.x+b.x)/2,y:(a.y+b.y)/2}:a;
  const radians=(part.angle??0)*Math.PI/180;
  const turn=(dx:number,dy:number,t:number)=>({x:dx*Math.cos(t)-dy/aspect*Math.sin(t),y:dx*aspect*Math.sin(t)+dy*Math.cos(t)});
  const fromCenter=(d:Point)=>({x:center.x+d.x,y:center.y+d.y});
  const positions:Partial<Record<Handle,Point>>=linear?{move:center,axis:a,end:b,falloff:{x:center.x+(b.x-a.x)*(part.transition??1)*.25,y:center.y+(b.y-a.y)*(part.transition??1)*.25}}:
    {move:center,end:fromCenter(turn(b.x-a.x,b.y-a.y,radians)),rotate:fromCenter(turn(0,-Math.max(.02,Math.abs(b.y-a.y))*1.2,radians)),falloff:fromCenter(turn(Math.max(.004,Math.abs(b.x-a.x)*part.hardness),0,radians))};
  const pointer=(e:React.PointerEvent)=>{
    const box=svg.current!.getBoundingClientRect();return mapping.source({x:(e.clientX-box.left)/box.width,y:(e.clientY-box.top)/box.height});
  };
  const move=(e:React.PointerEvent)=>{
    if(!drag.current)return;e.stopPropagation();
    const {which,origin,part:old}=drag.current, p=pointer(e), a=old.points[0]!,b=old.points.at(-1)!;
    const clamp=(v:number)=>Math.max(0,Math.min(1,v));
    let patch:Partial<MaskPart>;
    if(which==='move'){
      const dx=Math.max(-Math.min(a.x,b.x),Math.min(1-Math.max(a.x,b.x),p.x-origin.x));
      const dy=Math.max(-Math.min(a.y,b.y),Math.min(1-Math.max(a.y,b.y),p.y-origin.y));
      patch={points:[a,b].map(q=>({x:q.x+dx,y:q.y+dy}))};
    }else if(which==='rotate'){
      patch={angle:Math.atan2((p.x-a.x)*aspect,-(p.y-a.y))*180/Math.PI};
    }else if(which==='falloff'&&!linear){
      const delta=turn(p.x-a.x,p.y-a.y,-(old.angle??0)*Math.PI/180);
      patch={hardness:clamp(Math.abs(delta.x)/Math.max(.001,Math.abs(b.x-a.x)))};
    }else if(which==='falloff'){
      const x=(b.x-a.x)*aspect,y=b.y-a.y;
      const projection=(p.x-(a.x+b.x)/2)*aspect*x+(p.y-(a.y+b.y)/2)*y;
      patch={transition:Math.max(.01,Math.min(2,4*projection/Math.max(1e-12,x*x+y*y)))};
    }else{
      const delta=which==='end'&&!linear?turn(p.x-a.x,p.y-a.y,-(old.angle??0)*Math.PI/180):null;
      const at={x:clamp(delta?a.x+delta.x:p.x),y:clamp(delta?a.y+delta.y:p.y)};
      patch={points:which==='axis'?[at,b]:[a,at]};
    }
    editPart(tool.stage,mask.id,old.id,q=>({...q,...patch}));
  };
  return <svg ref={svg} style={{...style,overflow:'visible',pointerEvents:'none'}} onPointerMove={move}
    onPointerUp={e=>{e.stopPropagation();drag.current=null;}} onPointerCancel={()=>{drag.current=null;}}>
    {Object.entries(positions).map(([which,point])=>{
      const uv=mapping.output(point);
      return <circle key={which} cx={uv.x*100+'%'} cy={uv.y*100+'%'} r={which==='move'?6:5}
        fill={which==='move'?'white':'#e19a42'} stroke="#222" style={{pointerEvents:'all',cursor:'grab'}}
        onPointerDown={e=>{e.stopPropagation();e.currentTarget.setPointerCapture(e.pointerId);beginGesture();drag.current={which:which as Handle,origin:pointer(e),part};}}/>;
    })}
  </svg>;
}

import { create } from 'zustand';
import type { PointColor } from '../shared/pointColor';
import type { Adjustments } from '../shared/adjustments';
import type { PhotoGrade } from '../shared/photoGrade';
import { host } from '../host/client';
import { canvasGeometryFor,sourceGeometryFor } from '../shared/filmEdge';
import { GEOMETRY_DEFAULT } from '../shared/geometry';
import { HSL_BANDS } from '../shared/adjustments';
import { beginGesture,sessionStore,setAdjustments,setTool } from './session';
import { clamp } from '../shared/math';
import type { PixelGuide } from '../shared/maskRaster';

type Action={selection:string|null;image:PixelGuide;start:(rgb:number[],y:number)=>((y:number)=>void)|void};
export const useColourTarget=create<{action?:Action;drag?:((y:number)=>void);busy:boolean;error:string;rangeOwner?:string;range?:{selection:string;image:PixelGuide;layer?:string};swatch?:PointColor}>(()=>({busy:false,error:''}));
/** Preserve adjustments upstream of the selected swatch, including earlier mask layers. */
export function pointGuideAdjustments(a: Adjustments, layer?: string): Adjustments {
  const beforeSwatches=(g?:PhotoGrade):PhotoGrade|undefined=>{
    if(!g)return undefined;
    const {texture,clarity,dehaze,sharpen,denoise,defringe,moire,glow,blend,balance,curveSat,roundness,feather,protect}=g;
    return {texture,clarity,dehaze,sharpen,denoise,defringe,moire,glow,blend,balance,curveSat,roundness,feather,protect};
  };
  const index=layer?a.masks.findIndex(m=>m.id===layer):-1;
  return {...a, grade:index<0?beforeSwatches(a.grade):a.grade, watermarks:a.watermarks.filter(m=>m.stage==='base'),
    masks:a.masks.map((m,i)=>i<index?m:{...m,grade:i===index?beforeSwatches(m.grade):undefined})};
}
export async function colourGuide(layer?:string) {
  const s=sessionStore.getState(),id=s.engineSession;if(!id)return;
  const a=s.sidecar.adjustments;
  const image=await host().colourGuide(id,{adjustments:pointGuideAdjustments(a,layer),
    geometry:canvasGeometryFor(s.sidecar.params,s.sidecar.geometry,s.gate,s.sidecar.noFilm),
    source_geometry:sourceGeometryFor(s.sidecar.params,s.sidecar.geometry,s.gate,s.sidecar.noFilm)??GEOMETRY_DEFAULT,no_film:s.sidecar.noFilm});
  if(sessionStore.getState().engineSession===id)return image;
}
let targetGeneration = 0;
export function cancelColourTarget() {
  targetGeneration++;
  useColourTarget.setState({action:undefined,drag:undefined,busy:false,rangeOwner:undefined,range:undefined,swatch:undefined});
}
export async function setupTarget(onPick?: (rgb:number[])=>void,channel:'hue'|'saturation'|'luminance'='saturation', layer?:string) {
  const s=sessionStore.getState();if(!s.engineSession)return;
  const generation=++targetGeneration;
  const id=s.engineSession;useColourTarget.setState({busy:true,error:'',action:undefined,drag:undefined});if(s.tool!=='mask')setTool('select');
  try{
    const image=await colourGuide(layer);
    if(!image||sessionStore.getState().engineSession!==id||generation!==targetGeneration)return;
    useColourTarget.setState({action:{selection:s.selection,image,start:(rgb,y)=>{
      beginGesture();if(onPick){onPick(rgb);return;}
      const [r,g,b]=rgb as [number,number,number],angle=(Math.atan2(.8660254*(g-b),r-.5*(g+b))*180/Math.PI+360)%360;
      const centers=[0,30,60,120,180,240,270,300,360];
      const lo=Math.max(0,centers.findIndex((_,i)=>i<8&&angle<centers[i+1]!));
      const t=(angle-centers[lo]!)/(centers[lo+1]!-centers[lo]!);
      const weight=t*t*(3-2*t), initial=sessionStore.getState().sidecar.adjustments.hsl;
      const left=HSL_BANDS[lo]!, right=HSL_BANDS[(lo+1)%8]!;
      return (to:number)=>setAdjustments(q=>({...q,hsl:{...q.hsl,
        [left]:{...q.hsl[left],[channel]:clamp(initial[left][channel]+(y-to)*.6*(1-weight),-100,100)},
        [right]:{...q.hsl[right],[channel]:clamp(initial[right][channel]+(y-to)*.6*weight,-100,100)}}}));
    }}});
    return image;
  }catch(e){if(generation===targetGeneration)useColourTarget.setState({error:String(e)});}
  finally{if(generation===targetGeneration)useColourTarget.setState({busy:false});}
}
export function targetDown(x:number,y:number,clientY:number){
  const {action}=useColourTarget.getState();if(!action||action.selection!==sessionStore.getState().selection||x<0||y<0||x>1||y>1)return false;
  const {width,height,data}=action.image,at=4*(Math.min(height-1,Math.floor(y*height))*width+Math.min(width-1,Math.floor(x*width)));
  const move=action.start(Array.from(data.subarray(at,at+3),v=>v/255),clientY);useColourTarget.setState({action:undefined,drag:move||undefined});return true;
}

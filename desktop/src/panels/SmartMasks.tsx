import { MaskCheck } from './MaskToolsMenu';
import {useEffect,useRef,useState} from 'react';
import {type MaskStage,type MaskPart} from '../shared/localMasks';
import {type SmartRecipe,type MaskRaster,type PixelGuide,rasterBytes} from '../shared/maskRaster';
import {depthSelection,refinePart} from '../shared/smartSelection';
import {beginGesture,sessionStore} from '../state/session';
import {editPart,sourceGuide} from '../state/maskTools';
import { ScrubSlider } from '../controls/controls';
import { tz } from '../i18n';

function DepthMap({map}:{map:MaskRaster}){const ref=useRef<HTMLCanvasElement>(null);useEffect(()=>{const c=ref.current?.getContext('2d');if(!c)return;const im=c.createImageData(map.width,map.height),data=rasterBytes(map);
 for(let i=0;i<data.length;i++){im.data[4*i]=im.data[4*i+1]=im.data[4*i+2]=data[i]!;im.data[4*i+3]=255;}c.putImageData(im,0,0);},[map]);return <canvas aria-label="深度图，白近黑远" width={map.width} height={map.height} ref={ref} style={{width:'100%'}}/>;}
export function EdgeControls({stage,layer,part}:{stage:MaskStage;layer:string;part:MaskPart}){
 const [distance,setDistance]=useState(0),[detail,setDetail]=useState(true),[preview,setPreview]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const depth=part.recipe?.type==='smart'&&part.recipe.target==='depth'?part.recipe:null,map=part.depthMap;
 const range=(patch:Partial<SmartRecipe>)=>{if(!map||!depth)return;const recipe={...depth,...patch};editPart(stage,layer,part.id,p=>({...p,...depthSelection(map,recipe),recipe,edgeSteps:undefined}));};
 return <>{depth&&map&&<><p className="caption">{part.origin} · 白近黑远</p><MaskCheck label="显示深度图" on={preview} onChange={setPreview}/>{preview&&<DepthMap map={map}/>}
 <ScrubSlider label="距离下限" value={depth.low??0} range={[0,depth.high??1]} onChange={low=>range({low})}/><ScrubSlider label="距离上限" value={depth.high??.5} zero={.5} range={[depth.low??0,1]} onChange={high=>range({high})}/><ScrubSlider label="距离过渡" value={depth.softness??.05} zero={.05} range={[.001,.5]} onChange={softness=>range({softness})}/></>}
 <details><summary>修整组件边缘</summary><ScrubSlider label="收缩 / 扩张（选区像素）" range={[-8,8]} value={distance} onChange={v=>setDistance(Math.round(v))}/>
 <MaskCheck label="沿原图细化边缘" on={detail} onChange={setDetail}/><button className="btn" disabled={busy||(!detail&&!distance)||(part.edgeSteps?.length??0)>=8} onClick={async()=>{setBusy(true);setError('');const id=sessionStore.getState().engineSession;
 try{const guide=await sourceGuide();if(sessionStore.getState().engineSession!==id)return;beginGesture();editPart(stage,layer,part.id,p=>refinePart(p,guide,{pixels:distance,detail}));}catch(e){setError(String(e));}finally{setBusy(false);}}}>应用修整</button>{error&&<span role="alert">{error}</span>}</details></>;
}
type Instance={bounds:[number,number,number,number];classId:number;raster:MaskRaster};
export function DetectionPicker({hits,choose,people=false}:{hits:Instance[];choose:(i:number)=>void;people?:boolean}){
 const ref=useRef<HTMLCanvasElement>(null),[image,set]=useState<PixelGuide>();useEffect(()=>{let live=true;void sourceGuide().then(v=>{if(live)set(v);}).catch(()=>{});return()=>{live=false;};},[hits]);
 useEffect(()=>{const c=ref.current?.getContext('2d');if(!c||!image)return;const im=c.createImageData(image.width,image.height);im.data.set(image.data);c.putImageData(im,0,0);
 hits.forEach((h,i)=>{const [x,y,x1,y1]=h.bounds;c.strokeStyle='#fbc278';c.lineWidth=2;c.strokeRect(x*image.width,y*image.height,(x1-x)*image.width,(y1-y)*image.height);c.fillStyle='#fbc278';c.font='16px sans-serif';c.fillText(String(i+1),x*image.width+3,y*image.height+15);});},[hits,image]);
 return image?<canvas ref={ref} aria-label={people?tz('Detected people','点选已检测的人物'):tz('Detected objects','点选已检测的物体')} width={image.width} height={image.height} className="mask-detections" onClick={e=>{const r=e.currentTarget.getBoundingClientRect(),x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;let best=-1,score=-1;
 hits.forEach((p,i)=>{const [x0,y0,x1,y1]=p.bounds,u=(x-x0)/(x1-x0),v=(y-y0)/(y1-y0);if(u<0||u>=1||v<0||v>=1)return;const value=rasterBytes(p.raster)[Math.floor(v*p.raster.height)*p.raster.width+Math.floor(u*p.raster.width)]!;if(value>50&&value>score){score=value;best=i;}});if(best>=0)choose(best);}}/>:null;
}

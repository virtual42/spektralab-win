import { packPlane,rasterBytes,type EdgeStep,type MaskRaster,type PixelGuide,type SmartRecipe } from './maskRaster';
import { maskCoverage,newMask,type MaskPart } from './localMasks';
import { clamp } from './math';
export type SmartResult={width:number;height:number;bytes:string;origin:string};
export function depthSelection(map:MaskRaster,recipe:SmartRecipe){
 const bytes=rasterBytes(map),a=clamp(recipe.low??0,0,1),b=clamp(recipe.high??.5,a,1),soft=Math.max(.001,recipe.softness??.05);
 const plane=Uint8Array.from(bytes,x=>255*clamp(Math.min(a===0?1:(x/255-a+soft)/soft,b===1?1:(b+soft-x/255)/soft),0,1));
 return packPlane(plane,map.width,map.height);
}
export function smartSelection(result:SmartResult,recipe:SmartRecipe):Partial<MaskPart>{
 if(!Number.isInteger(result.width)||!Number.isInteger(result.height)||result.width<1||result.height<1||result.width>768||result.height>768||result.bytes.length!==4*Math.ceil(result.width*result.height/3))throw Error('模型返回的选区尺寸无效。');
 const raw={width:result.width,height:result.height,bytes:result.bytes,values:[]};
 if(recipe.target==='depth')return {...depthSelection(raw,recipe),recipe,depthMap:raw,origin:result.origin};
 return {...packPlane(Uint8Array.from(rasterBytes(raw)),raw.width,raw.height),origin:result.origin,recipe};
}
export function refinePart(part:MaskPart,guide:PixelGuide,step:EdgeStep){
 const {width:w,height:h,data}=guide,mask=newMask('',false);mask.parts=[{...part,join:'add',on:true}];
 const plane=new Uint8Array(w*h),out=new Uint8Array(w*h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++)plane[y*w+x]=Math.round(255*maskCoverage(mask,{x:(x+.5)/w,y:(y+.5)/h},w/h));
 const radius=clamp(Math.round(Math.abs(step.pixels)),0,8);
 // Separable square dilation/erosion. The guided refinement uses source colour on both sides of an edge.
 let from=plane,to=out;
 for(const [dx,dy] of [[1,0],[0,1]] as const){for(let y=0;y<h;y++)for(let x=0;x<w;x++){
 let v=from[y*w+x]!;for(let d=-radius;d<=radius;d++){const s=from[clamp(y+d*dy,0,h-1)*w+clamp(x+d*dx,0,w-1)]!;v=step.pixels>=0?Math.max(v,s):Math.min(v,s);}to[y*w+x]=v;}[from,to]=[to,from];}
 if(step.detail){for(let y=0;y<h;y++)for(let x=0;x<w;x++){
 const i=y*w+x;let sum=0,n=0;for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++){const j=clamp(y+dy,0,h-1)*w+clamp(x+dx,0,w-1);let d=0;
 for(let c=0;c<3;c++)d+=(data[4*i+c]!-data[4*j+c]!)**2;const weight=1/((1+d/300)*(1+(dx*dx+dy*dy)/6));sum+=weight*from[j]!;n+=weight;}
 to[i]=clamp((sum/n-127.5)*1.22+127.5,0,255);}from=to;}
 return {...part,...packPlane(from,w,h),kind:'raster' as const,flow:1,edgeSteps:[...(part.edgeSteps??[]),step]};
}

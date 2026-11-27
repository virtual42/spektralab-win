import type { FileMetadata } from './protocol';

export interface RadialLensProfile {version:1;name:string;source?:'lcp'|'embedded';cx:number;cy:number;values:number[]}
export interface LCPEntry {focal:number;distance:number;aperture:number;fx:number;fy:number;cx:number;cy:number;k:number[]}
export interface LCPProfile {Make:string;Model:string;Lens:string;LensPrettyName:string;ProfileName:string;raw:boolean;SensorFormatFactor:number;ImageWidth:number;ImageLength:number;entries:LCPEntry[]}
const finite=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x);
export function radialProfile(raw:unknown):RadialLensProfile|undefined{
 if(raw==null)return undefined;const p=raw as RadialLensProfile;
 if(p.version!==1||typeof p.name!=='string'||p.name.length>2048||!finite(p.cx)||p.cx<0||p.cx>1||!finite(p.cy)||p.cy<0||p.cy>1||!Array.isArray(p.values)||p.values.length<2||p.values.length>1024||p.values.some(x=>!finite(x)||x<.1||x>4))throw new Error('Unsupported or damaged radial lens profile');
 return structuredClone(p);
}
export function validateLCP(raw:unknown):LCPProfile[]{
 if(!Array.isArray(raw)||raw.length>4000)throw new Error('Invalid LCP library');
 for(const p of raw as LCPProfile[]){
  if(!p||['Make','Model','Lens','LensPrettyName','ProfileName'].some(k=>typeof p[k as keyof LCPProfile]!=='string')||typeof p.raw!=='boolean'||!Array.isArray(p.entries)||!p.entries.length||p.entries.length>50000)throw new Error('Invalid LCP profile');
  for(const e of p.entries)if(!e||['focal','distance','aperture','fx','fy','cx','cy'].some(k=>!finite(e[k as keyof LCPEntry]))||!Array.isArray(e.k)||e.k.length!==3||e.k.some(x=>!finite(x)))throw new Error('Invalid LCP sample');
 }
 return raw as LCPProfile[];
}
const normalized=(s:string)=>s.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
export function matchLCP(profiles:LCPProfile[],metadata:FileMetadata|null,raw:boolean){
 if(!metadata?.lens||!metadata.model)return [];
 return profiles.filter(p=>p.raw===raw&&normalized(p.Model)===normalized(metadata.model!)&&[p.Lens,p.LensPrettyName].some(x=>normalized(x)===normalized(metadata.lens!)));
}
function bracket(values:number[],x:number|undefined,key:(v:number)=>number):[number,number][]{
 const sorted=[...new Set(values)].sort((a,b)=>key(a)-key(b));if(!sorted.length)return [];
 if(x===undefined||sorted.length===1)return [[sorted.at(-1)!,1]];
 const q=key(x);if(q<=key(sorted[0]!))return [[sorted[0]!,1]];if(q>=key(sorted.at(-1)!))return [[sorted.at(-1)!,1]];
 const hi=sorted.findIndex(v=>key(v)>=q),a=sorted[hi-1]!,b=sorted[hi]!,t=(q-key(a))/(key(b)-key(a));return [[a,1-t],[b,t]];
}
/** Same three brackets as Mac: focal length, reciprocal focus distance, aperture.
 * Save the resulting table with the photograph, so a library edit cannot change it. */
export function lcpForFrame(profile:LCPProfile,metadata:FileMetadata|null,size:{width:number;height:number}):RadialLensProfile{
 validateLCP([profile]);const pool=profile.entries.filter(e=>e.fx>0||e.focal>0);if(!pool.length)throw new Error('LCP has no calibrated focal scale');
 const weighted:{entry:LCPEntry;weight:number}[]=[];
 for(const [f,wf] of bracket(pool.map(e=>e.focal),metadata?.focal_mm,v=>v)){
  const focal=pool.filter(e=>e.focal===f);
  for(const [d,wd] of bracket(focal.map(e=>e.distance||10000),undefined,v=>-1/Math.max(v,.001))){
   const distance=focal.filter(e=>(e.distance||10000)===d);
   for(const [a,wa] of bracket(distance.map(e=>e.aperture),metadata?.aperture,v=>v)){
    const leaves=distance.filter(e=>e.aperture===a);for(const entry of leaves)weighted.push({entry,weight:wf*wd*wa/leaves.length});
   }
  }
 }
 const lead=weighted.reduce((a,b)=>a.weight>=b.weight?a:b).entry,cx=lead.cx,cy=lead.cy;
 const w=Math.max(size.width,size.height),h=Math.min(size.width,size.height);
 const norm=Math.hypot(Math.max(cx,1-cx)*w,Math.max(cy,1-cy)*h)/(.5*Math.hypot(w,h));
 const sensor=metadata?.focal_35mm&&metadata.focal_mm?metadata.focal_35mm/metadata.focal_mm:profile.SensorFormatFactor||1;
 const pw=profile.ImageWidth||w,ph=profile.ImageLength||h,longSide=43.2666/(profile.SensorFormatFactor||sensor)*Math.max(pw,ph)/Math.hypot(pw,ph);
 const values=Array.from({length:257},(_,i)=>weighted.reduce((sum,{entry:e,weight})=>{const mm=e.fx>0?e.fx*longSide:e.focal,s=norm*.5*43.2666/sensor/mm,r2=(s*i/256)**2;return sum+weight*(1+r2*(e.k[0]!+r2*(e.k[1]!+r2*e.k[2]!)));},0));
 return radialProfile({version:1,source:'lcp',name:profile.ProfileName||profile.LensPrettyName||profile.Lens,cx,cy,values})!;
}

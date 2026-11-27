import { tl } from '../i18n';
import { useEffect, useState } from 'react';
import { Checkbox, PillMenu, ScrubSlider, Section } from '../controls/controls';
import { host } from '../host/client';
import { platform } from '../platform';
import { lcpForFrame, matchLCP, radialProfile, validateLCP, type LCPProfile } from '../shared/lensProfiles';
import { isRawPath } from '../shared/whiteBalance';
import { pairFocus, sessionStore, setDecode, shownDecode, useSession } from '../state/session';

export function LensProfilesSection(){
 const state=useSession(s=>s),decode=shownDecode(state),side=pairFocus(state);
 const path=side?state.pair?.[side]?.path:state.selection;
 const meta=(side?state.pairInfo?.[side]?.metadata:state.metadata)??null;
 const size=side?state.pairInfo?.[side]:state.nativeSize;
 const [profiles,setProfiles]=useState<LCPProfile[]>([]),[chosen,setChosen]=useState('0'),[filter,setFilter]=useState('');
 const [busy,setBusy]=useState(false),[readOnly,setReadOnly]=useState(true),[message,setMessage]=useState('');
 useEffect(()=>{let active=true;void platform().storeRead('LensProfiles','library.json').then(raw=>{
  const library=raw as {version:number;profiles:unknown}|null;if(library&&library.version!==1)throw new Error(tl("未知镜头库版本，已保护原文件"));
  const loaded=library?validateLCP(library.profiles):[];if(active){setProfiles(loaded);setReadOnly(false);}
 }).catch(e=>{if(active)setMessage(String(e));});return ()=>{active=false;};},[]);
 async function run(work:()=>Promise<void>){setBusy(true);setMessage('');try{await work();}catch(e){setMessage(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
 async function add(incoming:unknown){const found=validateLCP(incoming),keys=new Set(profiles.map(p=>JSON.stringify(p))),merged=[...profiles];for(const p of found){const key=JSON.stringify(p);if(!keys.has(key)){merged.push(p);keys.add(key);}}
  if(merged.length>4000||JSON.stringify(merged).length>16*1024*1024)throw new Error(tl("镜头库超过本版容量，请按相机或镜头分组导入"));
  await platform().storeWrite('LensProfiles','library.json',{version:1,profiles:merged});setProfiles(merged);setChosen(String(Math.min(profiles.length,merged.length-1)));setMessage(tl("已导入 {{n0}} 个配置变体。仅保存参数，不复制 Adobe XML。", { n0: merged.length-profiles.length }));
 }
 function apply(profile:LCPProfile){if(!path||!size)throw new Error(tl("请先打开照片"));const lensProfile=lcpForFrame(profile,meta,size);setDecode(d=>({...d,lensCorrection:true,lensProfile,lensStrength:1,lensHideEdges:true}));}
 const candidates=matchLCP(profiles,meta,!!path&&isRawPath(path)),selected=profiles[Number(chosen)];
 const disabled=busy||state.batchExporting,canRead=state.hello?.methods?.includes('read_lcp');
 return <Section id="lens-profiles" title={tl("镜头配置库")}>
  <div className="row"><button className="pill-menu" disabled={disabled||readOnly||!canRead} onClick={()=>void run(async()=>{const all:LCPProfile[]=[];for(const file of await platform().pickFiles(tl("导入 LCP 镜头配置"),['lcp','LCP']))all.push(...validateLCP((await host().transport.request('read_lcp',{path:file})).result));if(all.length)await add(all);})}>{tl("导入 LCP…")}</button>
   <button className="pill-menu" disabled={disabled||readOnly||!canRead} onClick={()=>void run(async()=>{const folder=await platform().pickFolder(tl("选择本机 Adobe / LCP 配置文件夹"));if(!folder)return;const result=(await host().transport.request('read_lcp_directory',{path:folder},{timeoutMs:180000})).result as {profiles:unknown;skipped:number;limited:boolean};await add(result.profiles);if(result.skipped||result.limited)setMessage(tl("导入完成；跳过 {{n0}} 个不支持或损坏的文件。{{n1}}", { n0: result.skipped, n1: result.limited?'已达扫描容量，请分目录导入。':'' }));})}>{tl("导入文件夹…")}</button></div>
  <input className="text-field" aria-label={tl("筛选镜头配置")} placeholder={tl("按相机或镜头筛选")} value={filter} onChange={e=>setFilter(e.target.value)}/>
  <PillMenu label={tl("配置")} value={chosen} options={profiles.map((p,i)=>({value:String(i),label:`${p.Model} · ${p.LensPrettyName||p.Lens} · ${p.raw?'RAW':'JPEG'}`})).filter(p=>p.label.toLocaleLowerCase().includes(filter.toLocaleLowerCase()))} onChange={setChosen} disabled={disabled||!profiles.length}/>
  <div className="row"><button className="pill-menu" disabled={disabled||!selected||!path} onClick={()=>void run(async()=>{apply(selected!);})}>{tl("应用选定配置")}</button><button className="pill-menu" disabled={disabled||candidates.length!==1||!path} onClick={()=>void run(async()=>{apply(candidates[0]!);})}>{tl("匹配当前镜头")}</button></div>
  <button className="pill-menu" disabled={disabled||!path||!isRawPath(path)||!state.hello?.methods?.includes('embedded_lens')} onClick={()=>void run(async()=>{
   const snapshot=path,selection=state.selection,focused=side;
   const result=radialProfile((await host().transport.request('embedded_lens',{path:snapshot})).result);
   const now=sessionStore.getState();if(now.selection!==selection||pairFocus(now)!==focused||shownDecode(now)!==decode)return;
   if(!result)throw new Error(tl("未找到可用的内嵌畸变配置"));
   setDecode(d=>({...d,lensProfile:{...result,source:'embedded'},lensCorrection:true,lensStrength:1,lensHideEdges:true}));
  })}>{tl("读取照片内嵌配置")}</button>
  {decode.lensProfile&&<><div className="caption">{decode.lensProfile.name}</div><Checkbox label={tl("使用此畸变配置")} on={decode.lensCorrection} onChange={v=>setDecode(d=>({...d,lensCorrection:v}))} disabled={disabled}/>
   <ScrubSlider label={tl("畸变强度")} value={(decode.lensStrength??1)*100} range={[0,200]} zero={100} snap={5} format={v=>`${Math.round(v)}%`} disabled={disabled||!decode.lensCorrection} onChange={v=>setDecode(d=>({...d,lensStrength:v/100}))}/>
   <Checkbox label={tl("隐藏校正后的空白边缘")} on={decode.lensHideEdges!==false} onChange={v=>setDecode(d=>({...d,lensHideEdges:v}))} disabled={disabled}/>
   <button className="pill-menu" disabled={disabled} onClick={()=>setDecode(d=>({...d,lensProfile:undefined,lensCorrection:false,lensStrength:undefined,lensHideEdges:undefined}))}>{tl("移除此照片的配置")}</button></>}
  <div className="caption">{tl("LCP 支持直线镜头的径向畸变；内嵌读取支持 Sony ARW 径向参数。鱼眼、切向、色差与暗角不从未验证的配置推测；未选配置时沿用原有 Lensfun。匹配基于相机、镜头和 RAW/JPEG 类型。")}</div>
  {message&&<div role="status" className="caption">{message}</div>}
 </Section>;
}

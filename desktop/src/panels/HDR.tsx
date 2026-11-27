import { tl } from '../i18n';
import { useState } from 'react';
import { Checkbox, PillMenu, ScrubSlider, Section } from '../controls/controls';
import { captureExportFrames, showHDR } from '../export/exporter';
import { settingsStore, useSettings } from '../state/settings';
import { sessionStore, useSession, setGamutCheck } from '../state/session';

export function HDRSection(){
 const gamut=useSession(s=>s.gamutCheck);
 const headroom=useSettings(s=>s.hdrHeadroom),follow=useSettings(s=>s.hdrFollowDisplay);
 const supported=useSession(s=>!!s.hello?.methods?.includes('hdr_view'));
 const ready=useSession(s=>!!s.selection&&!!s.engineSession&&!s.developing);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState<Awaited<ReturnType<typeof showHDR>>|null>(null);
 async function open(){setBusy(true);setError('');try{
  const s=sessionStore.getState(),prefs=settingsStore.getState();if(!s.selection||!s.engineSession)return;
  const selected={path:s.selection,session:s.engineSession,sidecar:structuredClone(s.sidecar),native:s.nativeSize??undefined,metadata:s.metadata,pair:s.pair,pairInfo:s.pairInfo};
  const [item]=await captureExportFrames([s.selection],selected,s.catalog,s.gate,prefs.recalculateEffectsAfterCrop,()=>false,prefs);
  if(!item)throw new Error(tl("没有可显示的照片"));if('error' in item)throw new Error(item.error);
  if(item.frame.noFilm)throw new Error(tl("请启用胶片模拟后查看 HDR"));
  if(item.frame.params.extendedDynamicRange)throw new Error(tl("请先关闭左侧的旧 EDR，HDR 与 EDR 互斥"));
  setResult(await showHDR(item.frame,s.catalog,headroom,follow,prefs.spaceCompare==='toggle'));
 }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
 const bins=result?.histogram??[],max=Math.max(1,...bins);
 return <Section id="hdr-view" title={tl("显示检查")}>
  <PillMenu label={tl("色域检查")} value={gamut} options={[{value:'none',label:tl("关闭")},{value:'srgb',label:'sRGB'},{value:'adobe-rgb',label:'Adobe RGB'}]} onChange={setGamutCheck}/>
  {gamut!=='none'&&<div className="caption">{tl("紫色格纹标记超出所选色域的区域，仅用于画布，不写入导出或照片设置。")}</div>}
  <ScrubSlider label={tl("HDR 峰值倍率")} value={headroom} range={[1.1,16]} zero={4} snap={.1} format={v=>`${v.toFixed(1)}×`} onChange={v=>settingsStore.getState().set('hdrHeadroom',v)}/>
  <Checkbox label={tl("跟随显示器可用亮度")} on={follow} onChange={v=>settingsStore.getState().set('hdrFollowDisplay',v)}/>
  <button className="btn" disabled={!supported||!ready||busy} onClick={()=>void open()}>{busy?tl("正在生成 HDR…"):tl("打开 / 刷新 HDR 查看器")}</button>
  <div className="caption">{tl("原生窗口显示当前成片快照；主画布保持 SDR。滚轮缩放、拖动平移，F 适应、1 原尺寸、空格对比 SDR。峰值与跟随选项会作为本机默认值保存。")}</div>
  {error&&<div role="alert" className="caption">{error}</div>}
  {result&&<><div className="caption">{result.hdr_active?tl("系统 HDR 已启用"):tl("主显示器当前为 SDR")} {tl("· 成片峰值")}{result.peak_relative.toFixed(2)}{tl("× SDR 白")}</div>
   <svg viewBox="0 0 160 48" role="img" aria-label={tl("HDR 亮度直方图，横轴 -8 至 +4 EV")}>{bins.map((v,i)=><rect key={i} x={i} y={48-48*Math.sqrt(v/max)} width={1} height={48*Math.sqrt(v/max)} fill={i>=106?'#edbd70':'#a4b6ca'}/>)}<path d="M106.7 0V48" stroke="white" strokeWidth=".5"/></svg><div className="caption">{tl("−8 EV　　SDR 白（0 EV）　+4 EV")}</div></>}
 </Section>;
}

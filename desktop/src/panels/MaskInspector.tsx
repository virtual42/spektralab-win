import { BRUSH_DEFAULTS } from '../state/maskTools';
import { useEffect, useState } from 'react';
import { platform } from '../platform';
import { tz } from '../i18n';
import { host } from '../host/client';
import { ScrubSlider } from '../controls/controls';
import { MASK_ZERO, type LocalMask, type MaskStage } from '../shared/localMasks';
import { setTool, shownDecode, useSession } from '../state/session';
import { switchBrush, updateMask, useMaskTool } from '../state/maskTools';
import { MaskCheck, toolLabel } from './MaskToolsMenu';
import { ComponentControls, componentName } from './MaskComponents';
import { GradeControls } from './PhotoTools';
import { ModelInstall } from './ModelInstall';

export function MaskInspector({stage,selected,drawing,finish}:{stage:MaskStage;selected:LocalMask;drawing:boolean;finish:()=>void}){
  const s=useSession(s=>s),tool=useMaskTool();
  const part=selected.parts.find(p=>p.id===tool.part);
  type LocalPresets=Record<string,Pick<LocalMask,'deltas'|'grade'|'amount'>>;
  const [presetName,namePreset]=useState(''),[presets,putPresets]=useState<LocalPresets>({}),[presetError,reportPreset]=useState('');
  const [saving,markSaving]=useState(false);
  useEffect(()=>{
    let alive=true;
    const refresh=()=>{void platform().storeRead('Looks','local-effects.json').then(value=>{
      if(alive)putPresets((value??{}) as LocalPresets);
    }).catch(e=>{if(alive)reportPreset(String(e));});};
    refresh();window.addEventListener('local-effect-saved',refresh);
    return ()=>{alive=false;window.removeEventListener('local-effect-saved',refresh);};
  },[]);
  const savedPreset=async(name:string)=>{
    if(saving||!selected||!name.trim())return;
    markSaving(true);reportPreset('');
    try{
      const stored=(await platform().storeRead('Looks','local-effects.json')??{}) as LocalPresets;
      const next={...stored,[name.trim()]:{deltas:selected.deltas,grade:selected.grade??{},amount:selected.amount??100}};
      await platform().storeWrite('Looks','local-effects.json',next);putPresets(next);window.dispatchEvent(new Event('local-effect-saved'));
    }catch(e){reportPreset(String(e));}finally{markSaving(false);}
  };
  return <div className="mask-inspector" aria-label={tz('Mask adjustments','蒙版调整')}>
    <div className="mask-inspector-title"><strong title={selected.name}>{selected.name}</strong>
      <button className="mask-link" onClick={()=>updateMask(stage,selected.id,m=>({...m,grade:undefined,deltas:{...MASK_ZERO},amount:100}))}>{tz('Reset adjustments','重置调整')}</button></div>
    {drawing&&s.tool==='mask'&&<div className="mask-drawing">
      <div className="mask-editing"><strong>{toolLabel(tool.kind)}</strong><button className="btn" onClick={()=>{setTool('select');finish();}}>{tz('Finish mask editing','结束蒙版编辑')}</button></div>
      {tool.kind==='brush'&&<>
        <div className="row">{(['A','B'] as const).map(k=><button key={k} className="btn" aria-pressed={!tool.eraser&&tool.brushSlot===k} onClick={()=>switchBrush(k)}>{tz('Brush','画笔')+' '+k}</button>)}
          <button className="btn" aria-pressed={tool.eraser} title={tz('Hold Alt to erase temporarily','按住 Alt 临时擦除')} onClick={()=>useMaskTool.setState({eraser:true})}>{tz('Erase','擦除')}</button></div>
        <ScrubSlider label={tz('Brush radius','画笔半径')} range={[.001,.25]} value={tool.radius} zero={BRUSH_DEFAULTS[tool.brushSlot].radius} onChange={radius=>useMaskTool.setState({radius})} format={v=>(v*100).toFixed(1)+'%'}/>
        <ScrubSlider label={tz('Density','密度')} range={[0,1]} value={tool.density} zero={BRUSH_DEFAULTS[tool.brushSlot].density} onChange={density=>useMaskTool.setState({density})}/>
        <ScrubSlider label={tz('Hardness','硬度')} range={[0,1]} value={tool.hardness} zero={BRUSH_DEFAULTS[tool.brushSlot].hardness} onChange={hardness=>useMaskTool.setState({hardness})}/>
        <ScrubSlider label={tz('Flow','流量')} range={[0,1]} value={tool.flow} zero={BRUSH_DEFAULTS[tool.brushSlot].flow} onChange={flow=>useMaskTool.setState({flow})}/>
        <MaskCheck label={tz('Auto Mask','自动贴边')} on={tool.follow} onChange={follow=>useMaskTool.setState({follow})}/>
      </>}
      {tool.kind.startsWith('object')&&<ModelInstall group="object"/>}
      {tool.job&&s.engineSession&&<div role="status">{tz('Recognizing the object…','正在识别指定物体…')} <button className="btn" onClick={()=>void host().cancel(s.engineSession!,tool.job)}>{tz('Cancel','取消')}</button></div>}
      {tool.error&&<p role="alert">{tool.error}</p>}
    </div>}
    {part&&<details className="mask-part-properties" key={part.id}><summary>{componentName(part)} · {tz('Component settings','组件设置')}</summary><ComponentControls stage={stage} mask={selected} selected={part}/></details>}
      <details><summary>{tz('Local effect presets','局部效果预设')}</summary><input aria-label={tz('Local preset name','局部预设名称')} placeholder={tz('Preset name','预设名称')} value={presetName} onChange={e=>namePreset(e.target.value)}/><button className="btn" disabled={saving||!presetName.trim()} onClick={()=>void savedPreset(presetName)}>{tz('Save adjustments','保存调整')}</button>{presetError&&<p role="alert">{presetError}</p>}
      {Object.entries(presets).map(([name,preset])=><button key={name} className="btn" onClick={()=>updateMask(stage,selected.id,m=>({...m,...structuredClone(preset)}))}>{name}</button>)}</details>
      <ScrubSlider label={tz('Adjustment amount','整层调整量')} range={[0,200]} zero={100} snap={1} format={v=>Math.round(v)+'%'}
        value={selected.amount??100} onChange={amount=>updateMask(stage,selected.id,m=>({...m,amount}))}/>
      <GradeControls key={selected.id} mask={selected} stage={stage} grade={selected.grade} change={fn=>updateMask(stage,selected.id,m=>({...m,grade:fn(m.grade??{})}))}/>
      {selected.madeOn.lensCorrection !== shownDecode(s).lensCorrection && <p role="status">{tz('Lens correction changed; check this mask’s alignment.', '镜头校正状态已改变，请检查蒙版位置。')}</p>}
    <details><summary>{tz('Selection properties','选区属性')}</summary>
      <ScrubSlider label={tz('Opacity', '不透明度')} range={[0, 1]} value={selected.opacity} zero={1} onChange={opacity => updateMask(stage, selected.id, m => ({ ...m, opacity }))} format={v => `${Math.round(v * 100)}%`} />
      <ScrubSlider label={tz('Feather', '羽化')} range={[0, .1]} value={selected.feather} onChange={feather => updateMask(stage, selected.id, m => ({ ...m, feather }))} format={v => `${(v * 100).toFixed(1)}%`} />
      <MaskCheck label={tz('Invert', '反相')} on={selected.invert} onChange={invert => updateMask(stage, selected.id, m => ({ ...m, invert }))} />
    </details>
  </div>;
}

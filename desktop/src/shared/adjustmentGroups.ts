import { ADJUSTMENTS_DEFAULT, type Adjustments } from './adjustments';
import type { LocalMask, MaskControl, MaskStage } from './localMasks';
import type { PhotoGrade } from './photoGrade';

import type { AdjustmentGroup } from './gradeGroupIds';
export type { AdjustmentGroup } from './gradeGroupIds';
export interface AdjustmentTarget { stage: MaskStage; group: AdjustmentGroup; layer?: string }
export const groupControls: Record<AdjustmentGroup, readonly MaskControl[]> = {
  tone:['exposure','contrast','brightness','highlights','shadows','whitePoint','blackPoint'],
  color:['temperature','tint','saturation','vibrance'], points:[], grading:[], curve:[], effects:[], detail:[],
};
export const gradeKeys: Record<AdjustmentGroup, readonly (keyof PhotoGrade)[]> = {
  tone:[], color:['localHue','colorize','colorizeHue','monochrome','mix'],
  points:['swatches','sample','tolerance','pointHue','pointSat','pointLight'],
  grading:['shadowHue','shadowSat','shadowLum','middleHue','middleSat','middleLum','lightHue','lightSat','lightLum','blend','balance'],
  curve:['curve','channelCurves','curveSat','curveShadows','curveMiddle','curveLights'],
  effects:['texture','clarity','dehaze','glow','grain','roundness','feather','protect'],
  detail:['inputNoise','sharpen','denoise','defringe','moire'],
};
function resetGrade(grade: PhotoGrade|undefined, group: AdjustmentGroup) {
  if(!grade)return undefined;
  const next={...grade};
  for(const k of gradeKeys[group])delete next[k];
  return Object.keys(next).length?next:undefined;
}
export function resetMaskGroup(mask: LocalMask, group: AdjustmentGroup): LocalMask {
  const deltas={...mask.deltas};
  for(const k of groupControls[group])deltas[k]=0;
  return {...mask,deltas,grade:resetGrade(mask.grade,group)};
}
export function resetGlobalGroup(a: Adjustments, group: AdjustmentGroup): Adjustments {
  const next={...a,grade:resetGrade(a.grade,group)};
  for(const k of groupControls[group])next[k]=ADJUSTMENTS_DEFAULT[k];
  if(group==='color'){next.hsl=ADJUSTMENTS_DEFAULT.hsl;next.channelMixer=ADJUSTMENTS_DEFAULT.channelMixer;}
  if(group==='curve')next.curves=ADJUSTMENTS_DEFAULT.curves;
  if(group==='grading')next.colorBalance=ADJUSTMENTS_DEFAULT.colorBalance;
  if(group==='effects')next.vignette=ADJUSTMENTS_DEFAULT.vignette;
  return next;
}
export function resetFinishedGroup(a: Adjustments, target: AdjustmentTarget): Adjustments {
  return target.layer?{...a,masks:a.masks.map(m=>m.id===target.layer?resetMaskGroup(m,target.group):m)}:resetGlobalGroup(a,target.group);
}

export function toggleGroup<T extends {disabledGroups?:AdjustmentGroup[]}>(owner:T,group:AdjustmentGroup):T {
  const previous=owner.disabledGroups??[];
  const next=previous.includes(group)?previous.filter(g=>g!==group):[...previous,group];
  const result={...owner};
  if(next.length)result.disabledGroups=next;else delete result.disabledGroups;
  return result;
}
export function effectiveMask(mask:LocalMask):LocalMask {
  return (mask.disabledGroups??[]).reduce(resetMaskGroup,mask);
}
export function effectiveAdjustments(a:Adjustments):Adjustments {
  const result=(a.disabledGroups??[]).reduce(resetGlobalGroup,a);
  return a.masks?.some(m=>m.disabledGroups?.length)?{...result,masks:a.masks.map(effectiveMask)}:result;
}
/** All GUI, proof, export and agent host requests use the same effective values.
 * Documents retain the editable values while a group is switched off. */
export function renderGroups(params:Record<string,unknown>):Record<string,unknown> {
  let result=params;
  if(params.adjustments && typeof params.adjustments==='object'){
    const original=params.adjustments as Adjustments;
    const effective=effectiveAdjustments(original);
    if(effective!==original)result={...result,adjustments:effective};
  }
  for(const key of ['pair','left','right'] as const){
    const nested=params[key];if(!nested||typeof nested!=='object')continue;
    const next=renderGroups(nested as Record<string,unknown>);
    if(next!==nested)result={...result,[key]:next};
  }
  return result;
}

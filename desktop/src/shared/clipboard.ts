// clipboard.ts — RFC-027's settings clipboard (`Model/SettingsClipboard.swift`):
// what Copy Settings takes and what Paste Settings writes, in groups ticked
// at copy time. Pure: Sidecar in, Sidecar out.
//
// A paste writes *settings, not solved numbers*: the target meters its own
// exposure and fits its own Scene Placement (`placementNeedsFit`).

import { gradeKeys } from './adjustmentGroups';
import { encodeGeometry } from './geometry';
import { type Sidecar, newSidecar } from './sidecar.ts';
import { jsonEqual } from './params.ts';
import { placementIntent } from './latitude.ts';

export const CLIPBOARD_GROUPS = [
  'filmAndPaper',
  'exposure',
  'whiteBalance',
  'inputNoise', 'calibration', 'printFilters', 'grading', 'points', 'effects', 'detail',
  'filmEffects',
  'printEffects',
  'scenePlacement',
  'light',
  'curve',
  'colour',
  'sceneMasks',
  'printMasks',
  'crop',
  'adaptiveMasks',
] as const;
export type ClipboardGroup = (typeof CLIPBOARD_GROUPS)[number];

export const GROUP_PATHS: Record<ClipboardGroup, string[]> = {
  filmAndPaper: ['params.filmStock', 'params.printStock', 'params.manualPrintStock', 'params.scanFilm', 'params.digitalIntermediate', 'params.extendedDynamicRange'],
  exposure: ['params.autoExposure', 'params.autoExposureMethod', 'params.exposureCompensationEV', 'params.exposureBaselineEV', 'params.printBrightnessStops'],
  whiteBalance: ['decode.whiteBalance', 'decode.temperature', 'decode.tint'],
  inputNoise:['decode.capture.noise'], calibration:['decode.capture.primaries'], printFilters:['params.yFilterShift','params.mFilterShift'],
  grading:['adjustments.colorBalance',...gradeKeys.grading.map(k=>'adjustments.grade.'+k)],
  points:gradeKeys.points.map(k=>'adjustments.grade.'+k),
  effects:['adjustments.vignette',...gradeKeys.effects.map(k=>'adjustments.grade.'+k)],
  detail:gradeKeys.detail.map(k=>'adjustments.grade.'+k),
  filmEffects: [
    'params.filmFormatMM',
    'params.filmFrame',
    'params.filmSide',
    'params.sideLengthMM',
    'params.grainActive',
    'params.halationActive',
    'params.glareActive',
    'params.effects',
    'params.diffusionFilter', 'params.spectralMethod', 'params.inputGamut',
    'params.leak',
  ],
  printEffects: ['params.printEffects', 'params.preflashExposure', 'params.enlargerDiffusion', 'params.printCurves',
    'params.scannerBlack', 'params.scannerWhite', 'params.outputGamut'],
  scenePlacement: ['params.sceneCurve', 'params.sceneLatitude', 'placementNeedsFit'],
  light: ['exposure', 'contrast', 'brightness', 'highlights', 'shadows', 'blackPoint', 'whitePoint'].map(k => `adjustments.${k}`),
  crop: ['geometry'],
  adaptiveMasks: [],
  sceneMasks: ['params.sceneMasks'],
  printMasks: ['adjustments.masks'],
  curve: ['adjustments.curves',...gradeKeys.curve.map(k=>'adjustments.grade.'+k)],
  colour: ['temperature', 'tint', 'saturation', 'vibrance', 'hsl', 'channelMixer'].map(k=>'adjustments.'+k).concat(gradeKeys.color.map(k=>'adjustments.grade.'+k)),
};

export interface SettingsClip {
  groups: ClipboardGroup[];
  settings: Sidecar;
  sourceName: string;
}

type Obj = Record<string, unknown>;

function getPath(o: Obj, path: string): unknown {
  return path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Obj)[k] : undefined), o);
}
function setPath(o: Obj, path: string, value: unknown): Obj {
  const [head, ...rest] = path.split('.');
  if (!rest.length) {const next={...o};if(value===undefined)delete next[head!];else next[head!]=value;return next;}
  if(value===undefined && o[head!]===undefined)return o;
  return { ...o, [head!]: setPath(((o[head!] as Obj) ?? {}) as Obj, rest.join('.'), value) };
}

/** The clip applied to a target sidecar. */
export function applyClip(clip: SettingsClip, target: Sidecar): Sidecar {
  let out = target as unknown as Obj;
  const src = clip.settings as unknown as Obj;
  for (const g of clip.groups) {
    for (const path of GROUP_PATHS[g]) {
      if (path === 'placementNeedsFit') continue;
      out = setPath(out, path, structuredClone(getPath(src, path)));
    }
    if (g === 'scenePlacement') {
      // The pull-backs travel; the fitted curve is the source photograph's own
      // and is re-fitted on the target.
      const sl = placementIntent(clip.settings.params.sceneLatitude);
      out = setPath(out, 'params.sceneLatitude', sl);
      const active = sl.highlightPullBack > 0 || sl.shadowPullBack > 0;
      out = setPath(out, 'placementNeedsFit', active);
    }
    if (g === 'exposure') out = setPath(out, 'cameraExposurePreset', 'custom');
  }
  return out as unknown as Sidecar;
}

export function clipChanges(clip: SettingsClip, target: Sidecar): boolean {
  const next = applyClip(clip, target);
  return !jsonEqual(
    { p: next.params, d: next.decode, a: next.adjustments, f: next.placementNeedsFit, g: next.geometry },
    { p: target.params, d: target.decode, a: target.adjustments, f: target.placementNeedsFit, g: target.geometry },
  );
}

/** A preset carries selected settings, never the source photograph's record. */
export function encodeSettingsClip(clip: SettingsClip): { groups: ClipboardGroup[]; settings: Obj } {
  const data=applyClip(clip,newSidecar());
  if(clip.groups.includes('adaptiveMasks')){
    for(const layer of [...data.params.sceneMasks,...data.adjustments.masks])for(const p of layer.parts)if(p.recipe&&p.kind==='raster'){
      p.raster={width:1,height:1,values:[0]};delete p.depthMap;delete p.origin;
    }
  }
  const transferable = data as unknown as Obj;
  let settings: Obj = { schemaVersion: 3 };
  for (const group of clip.groups) for (const path of GROUP_PATHS[group]) {
    settings = setPath(settings, path, path==='geometry'?encodeGeometry(clip.settings.geometry):structuredClone(getPath(transferable, path)));
  }
  return { groups: [...clip.groups], settings };
}

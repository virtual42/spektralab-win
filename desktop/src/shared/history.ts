import { tl } from '../i18n';
import { decodeSidecar, encodeSidecar, newSidecar, type Sidecar } from './sidecar';
import { decodePair, newHole, type HalfFramePair } from './pair';
import { validateMaskDocument } from './localMasks';
import { radialProfile } from './lensProfiles';
import { decodeWatermarks } from './watermarks';

/** Edit snapshots only. The image, derived previews and source identity stay outside history. */
export type EditSnapshot = Pick<Sidecar, 'cameraExposurePreset' | 'noFilm' | 'params' | 'adjustments' | 'geometry' | 'heldCrop' | 'decode' | 'placementNeedsFit'> & { pair?: HalfFramePair | null };
export const HISTORY_LIMIT = 256;
const MAX_BYTES = 32 * 1024 * 1024;
const KEYS = ['cameraExposurePreset', 'noFilm', 'params', 'adjustments', 'geometry', 'heldCrop', 'decode', 'placementNeedsFit', 'pair'] as const;
export function snapshot(sidecar: Sidecar, pair: HalfFramePair | null): EditSnapshot {
  return Object.fromEntries(KEYS.map(k => [k, k === 'pair' ? pair : sidecar[k]])) as EditSnapshot;
}
export function stableJSON(value: unknown): string {
  const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, item]) => [k, sort(item)])) : v;
  return JSON.stringify(sort(value));
}
function signature(value: EditSnapshot): string {
  // Optional defaults and geometry wire fields are normalized by the same
  // codec as the edit file. In-memory undefined and saved null are equivalent.
  const decoded = decodeSidecar(encodeSidecar({ ...newSidecar(), ...value }));
  return stableJSON(snapshot(decoded, value.pair ?? null));
}
type Ref = Record<string, number>;
interface Branch<T> { current: T; undo: T[]; redo: T[] }
interface HistoryDocument extends Branch<Ref> { version: 1; pool: unknown[]; previous?: Branch<Ref> }

/** Intern unchanged parameter groups. Bound large mask histories by encoded bytes as well as step count. */
export function encodeHistory(current: EditSnapshot, undo: EditSnapshot[], redo: EditSnapshot[], previous?: Branch<EditSnapshot>): HistoryDocument {
  const before = undo.slice(-HISTORY_LIMIT), remaining = HISTORY_LIMIT - before.length;
  const after = remaining > 0 ? redo.slice(-remaining) : [];
  for (;;) {
    const pool: unknown[] = [], index = new Map<string, number>();
    const ref = (s: EditSnapshot): Ref => Object.fromEntries(KEYS.filter(k => s[k] !== undefined).map(k => {
      const value = s[k], key = stableJSON(value);
      let n = index.get(key);
      if (n === undefined) { n = pool.length; pool.push(value); index.set(key, n); }
      return [k, n];
    }));
    const document: HistoryDocument = { version: 1, pool, current: ref(current), undo: before.map(ref), redo: after.map(ref) };
    if (previous) document.previous = { current: ref(previous.current), undo: previous.undo.map(ref), redo: previous.redo.map(ref) };
    if (new TextEncoder().encode(JSON.stringify(document)).length <= MAX_BYTES) return document;
    if (before.length) before.shift(); else if (after.length) after.shift(); else throw new Error(tl("历史快照超过 32 MB，未覆盖已保存历史。"));
  }
}
export function decodeHistory(raw: unknown, current: EditSnapshot): { undo: EditSnapshot[]; redo: EditSnapshot[] } {
  if (raw === null) return { undo: [], redo: [] };
  const v = raw as Partial<HistoryDocument>;
  if (!v || v.version !== 1 || !Array.isArray(v.pool) || !Array.isArray(v.undo) || !Array.isArray(v.redo)
    || v.undo.length + v.redo.length > HISTORY_LIMIT || new TextEncoder().encode(JSON.stringify(raw)).length > MAX_BYTES)
    throw new Error(tl("历史文件损坏或版本不兼容，已保留原文件。"));
  const expand = (r: Ref): EditSnapshot => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(tl("无效历史快照"));
    const out = Object.fromEntries(Object.entries(r).map(([k, n]) => {
      if (!KEYS.includes(k as typeof KEYS[number]) || !Number.isInteger(n) || n < 0 || n >= v.pool!.length) throw new Error(tl("无效历史引用"));
      return [k, v.pool![n]];
    })) as EditSnapshot;
    for (const k of ['params', 'adjustments', 'geometry', 'decode'] as const)
      if (!out[k] || typeof out[k] !== 'object' || Array.isArray(out[k])) throw new Error(tl("不完整历史快照"));
    const check=(value:unknown,model:unknown,path:string):void=>{
      // The native gate resolver uses null for an unset optional date-back
      // camera. The interface's default "135" is not its complete type.
      if(path.endsWith('params.dateBack.camera') && value == null)return;
      if(model===undefined||model===null)return;
      if(Array.isArray(model)){
        if(!Array.isArray(value)||value.length<model.length)throw new Error(tl("历史数组损坏"));
        if(model.length)for(const item of value)check(item,model[0],path+'.[]');
        return;
      }
      if(typeof model==='object'){
        if(!value||typeof value!=='object'||Array.isArray(value))throw new Error(tl("历史设置损坏"));
        for(const [key,v]of Object.entries(model))check((value as Record<string,unknown>)[key],v,path+'.'+key);
      }else if(typeof value!==typeof model||(typeof value==='number'&&!Number.isFinite(value)))throw new Error(tl("历史参数损坏"));
    };
    const defaults=newSidecar();
    for(const k of ['params','adjustments','geometry','decode']as const)check(out[k],defaults[k],k);
    if(!validateMaskDocument(out.params.sceneMasks)||!validateMaskDocument(out.adjustments.masks))throw new Error(tl("历史设置损坏"));
    if(stableJSON(decodeWatermarks(out.adjustments.watermarks))!==stableJSON(out.adjustments.watermarks))throw new Error(tl("历史设置损坏"));
    radialProfile(out.decode.lensProfile);
    if(out.pair!=null){
      if(!decodePair(out.pair))throw new Error(tl("历史设置损坏"));
      for(const side of ['left','right']as const){const hole=out.pair[side];if(hole)check(hole,newHole(hole.path),'pair.'+side);}
    }
    return out;
  };
  const wanted = signature(current);
  // A batch stages history first. If atomic replacement of the sidecar failed
  // or the process stopped between writes, its previous branch is still valid.
  for (const branch of [v as HistoryDocument, v.previous]) {
    if (!branch) continue;
    if (!Array.isArray(branch.undo) || !Array.isArray(branch.redo) || branch.undo.length + branch.redo.length > HISTORY_LIMIT)
      throw new Error(tl("无效历史快照"));
    const saved = expand(branch.current), undo = branch.undo.map(expand), redo = branch.redo.map(expand);
    if (signature(saved) === wanted) return { undo, redo };
  }
  return { undo: [], redo: [] };
}
export function historyLabel(a: EditSnapshot, b: EditSnapshot): string {
  if (stableJSON(a.decode) !== stableJSON(b.decode)) return tl("原照解码 / 白平衡");
  if (stableJSON(a.geometry) !== stableJSON(b.geometry)) return tl("取景 / 透视 / 裁剪");
  if (stableJSON(a.pair) !== stableJSON(b.pair)) return tl("半格设置");
  if (a.noFilm !== b.noFilm) return tl("胶片旁路");
  if (stableJSON(a.params) !== stableJSON(b.params)) return tl("胶片 / 显影前设置");
  return tl("成片调色");
}

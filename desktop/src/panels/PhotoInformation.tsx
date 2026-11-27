import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { inTauri } from '../host/transport';
import { useSession } from '../state/session';
import { frameImages } from '../state/frames';
import { canvasGeometryFor, sourceGeometryFor } from '../shared/filmEdge';
import { outputSize } from '../shared/geometry';
import { tz } from '../i18n';

interface Row { key?:string; group:string; name:string; value:string; id?:string }
type Tag = { desc?:string; val?:unknown; id?:string|number; num?:number };
export function metadataRows(records: Record<string,Tag|string|number>[]): Row[] {
  return records.flatMap((record,index)=>Object.entries(record).flatMap(([key,entry])=>{
    const at=key.lastIndexOf(':');
    if(at<0 || key.startsWith('System:Directory') || key.startsWith('ExifTool:ExifToolVersion'))return [];
    const name=key.slice(at+1), group=key.slice(0,at);
    if(['Directory','FilePermissions','FileAccessDate','FileInodeChangeDate'].includes(name))return [];
    const tag=typeof entry==='object' && entry!==null ? entry : undefined;
    const value=tag ? tag.val : entry;
    if(value===undefined||value===null||value==='')return [];
    const text=typeof value==='object'?JSON.stringify(value):String(value);
    return [{group:(index?'XMP 旁车 · ':'')+group, key:name,name:tag?.desc || name,value:text,id:tag?.id===undefined?undefined:String(tag.id)}];
  }));
}

export function PhotoInformation(){
  const path=useSession(s=>s.selection), native=useSession(s=>s.nativeSize), geometry=useSession(s=>s.sidecar.geometry);
  const params=useSession(s=>s.sidecar.params),gate=useSession(s=>s.gate),noFilm=useSession(s=>s.sidecar.noFilm);
  const frames=useSession(s=>s.frames), meta=useSession(s=>s.metadata);
  const [query,search]=useState(''), [result,put]=useState<{path:string;rows:Row[];error?:string}|null>(null);
  const [copied,notice]=useState('');
  useEffect(()=>{
    let live=true;notice('');
    if(path && inTauri())void invoke<Record<string,Tag>[]>('photo_information',{path}).then(tables=>{
      if(live)put({path,rows:metadataRows(tables)});
    }).catch(e=>{if(live)put({path,rows:[],error:String(e)});});
    return ()=>{live=false;};
  },[path]);
  if(!path)return <p className="caption">{tz('Select a photo','请选择照片')}</p>;
  const frame=frames.find(f=>f.path===path), rows:Row[]=[];
  function add(name:string,value:unknown){if(value!==undefined&&value!==null&&value!=='')rows.push({group:'照片',name,value:String(value)});}
  add('文件名',frame?.name);if(frame?.size!==undefined)add('文件大小',frame.size+' B');
  if(native){add('原始尺寸',native.width+' × '+native.height);const printSize=sourceGeometryFor(params,geometry,gate,noFilm)&&frameImages.print?.nativeSize;const out=printSize?outputSize(canvasGeometryFor(params,geometry,gate,noFilm),printSize):outputSize(geometry,native);add('裁剪后尺寸',out.width+' × '+out.height);}
  if(meta){add('相机',meta.model);add('镜头',meta.lens);add('ISO',meta.iso);add('光圈',meta.aperture);add('拍摄时间',meta.datetime_original);}
  const current=result?.path===path?result:null;
  rows.push(...current?.rows??[]);
  const groups=new Map<string,Row[]>();
  for(const r of rows){if(![r.group,r.name,r.key,r.id,r.value].some(v=>v?.toLowerCase().includes(query.trim().toLowerCase())))continue;
    if(!groups.has(r.group))groups.set(r.group,[]);groups.get(r.group)!.push(r);}
  return <section className="rail-scroll photo-information" aria-label={tz('Photo info','图片信息')}>
    <input type="search" value={query} placeholder="搜索字段、标签或数值" aria-label="搜索图片信息" onChange={e=>search(e.target.value)}/>
    {inTauri()&&!current&&<p role="status">正在读取原片信息…</p>}
    {current?.error&&<p role="alert">{current.error}</p>}
    {rows.some(r=>r.key==='GPSLatitude')&&rows.some(r=>r.key==='GPSLongitude')&&<button className="btn" onClick={()=>{
      const coordinate=(k:string,negative:string)=>{const all=rows.filter(r=>r.key===k),v=all.find(r=>r.group.includes('Composite'))??all[0]!;
        const ref=rows.find(r=>r.key===k+'Ref')?.value;return ref===negative?-Math.abs(Number(v.value)):Number(v.value);};
      void navigator.clipboard.writeText(coordinate('GPSLatitude','S')+', '+coordinate('GPSLongitude','W')).then(()=>notice('已复制坐标')).catch(()=>notice('复制失败'));}}>复制 GPS 坐标</button>}
    {[...groups].map(([group,items])=><details key={group} open={!!query||group==='照片'||group==='GPS'}>
      <summary>{group} · {items.length}</summary><dl>{items.map((r,i)=><div key={i}><dt title={r.id}>{r.name}{r.id&&query&&<small> {r.id}</small>}</dt>
        <dd><button type="button" title="复制值" onClick={()=>void navigator.clipboard.writeText(r.value).then(()=>notice('已复制 '+r.name)).catch(()=>notice('复制失败'))}>{r.value}</button></dd></div>)}</dl></details>)}
    <small role="status">{copied}</small></section>;
}

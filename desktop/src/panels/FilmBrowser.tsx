import { useEffect, useMemo, useRef, useState } from 'react';
import { StockList, type StockRow } from './StockList';
import { tz } from '../i18n';
import { platform } from '../platform';
import { host } from '../host/client';
import { pauseFullView, sessionStore, useSession } from '../state/session';
import { useSettings } from '../state/settings';
import { fullDelta, paramsForFilmStock, FILM_EDGE_DEFAULT, DATE_BACK_DEFAULT } from '../shared/params';
import { ADJUSTMENTS_DEFAULT } from '../shared/adjustments';
import { imageData } from '../canvas/colorSpace';
import './film-browser.css';

import { displayCacheKey } from '../state/displayCache';
import { filmComparisons } from '../state/encodedPreviews';
import { modeOf } from '../shared/whiteBalance';

interface Preferences { version: 1; grid: boolean; favourites: string[] }
export function FilmBrowser({ rows, selected, onSelect }: { rows: StockRow[]; selected: string; onSelect: (id: string) => void }) {
  const [prefs, setPrefs] = useState<Preferences>({ version: 1, grid: false, favourites: [] });
  const [ready, setReady] = useState(false), [error, setError] = useState(''), [query, setQuery] = useState(''), [maker, setMaker] = useState(''), [onlyFavourites, setOnlyFavourites] = useState(false);
  const [visible, setVisible] = useState<string[]>([]);
  const [progress, setProgress] = useState('');
  const [retry, setRetry] = useState(0);
  const writing = useRef(Promise.resolve()), queue = useRef(Promise.resolve());
  const grid = useRef<HTMLDivElement>(null);
  const paperRule = useSettings(s => s.filmPaperRule);
  const photo = useSession(s=>s.selection), sid = useSession(s=>s.engineSession);
  const params = useSession(s=>s.sidecar.params), geometry = useSession(s=>s.sidecar.geometry), catalog = useSession(s=>s.catalog);
  const decode = useSession(s=>s.sidecar.decode), pair = useSession(s=>!!s.pair);
  const blocked = useSession(s=>!!s.recognition || s.exportOpen || s.batchExporting || s.developing || s.redecoding || s.tool==='crop');
  // Cache by the paper each card will actually use. A compatible manual paper
  // stays shared across cards, while a change of paper invalidates the previews.
  const recipe = useMemo(()=>JSON.stringify([photo,modeOf(decode)==='As Shot'?{...decode,temperature:0,tint:0}:decode,{...params,filmStock:null,printStock:null,scanFilm:null,
    manualPrintStock:null,digitalIntermediate:null,filmEdge:null,dateBack:null},{...geometry,printCrop:undefined},
    catalog.films.map(film=>[film.id,film.type==='positive'?null:paramsForFilmStock(params,film.id,catalog,paperRule).printStock])]),
  [photo,decode,params,geometry,catalog,paperRule]);
  const cache = useMemo(()=>({recipe,sid,images:new Map<string,string>()}),[recipe,sid]).images;
  const [,refresh] = useState(0);
  useEffect(() => { let alive = true; void platform().storeRead('FilmBrowser', 'preferences.json').then(raw => {
    if (!alive) return;
    if (raw !== null) {
      const v = raw as Preferences;
      if (v.version !== 1 || typeof v.grid !== 'boolean' || !Array.isArray(v.favourites) || v.favourites.some(x => typeof x !== 'string')) throw new Error('Unsupported film browser preferences');
      setPrefs(v);
    }
    setReady(true);
  }).catch(e => alive && setError(String(e))); return () => { alive = false; }; }, []);
  const save = (next: Preferences) => {
    if (!ready) return;
    setPrefs(next);
    writing.current = writing.current.catch(() => {}).then(() => platform().storeWrite('FilmBrowser', 'preferences.json', next)).catch(e => setError(String(e)));
  };
  const stocks = rows.filter(r => !r.header);
  const makers = [...new Set(stocks.map(s => s.name.split(' ')[0]!))].sort();
  const filtered = stocks.filter(s => s.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()) && (!maker || s.name.startsWith(maker + ' ')) && (!onlyFavourites || prefs.favourites.includes(s.id)));
  const shown = query || maker || onlyFavourites ? filtered : rows;
  const stockIds=filtered.map(stock=>stock.id).join('|');
  useEffect(()=>{
    const el=grid.current;
    if(!prefs.grid || !el){setVisible([]);return;}
    const rail=el.closest('.rail-scroll') ?? el.closest('.rail');
    let animation=0;
    function measure(){
      if(animation)return;
      animation=requestAnimationFrame(()=>{
        animation=0;
        const bounds=rail?.getBoundingClientRect(), top=Math.max(0,bounds?.top??0), bottom=Math.min(innerHeight,bounds?.bottom??innerHeight);
        const ids=Array.from(el!.querySelectorAll<HTMLElement>('[data-stock]')).filter(card=>{
          const r=card.getBoundingClientRect();return r.width>0 && r.height>0 && r.bottom>top && r.top<bottom;
        }).map(card=>card.dataset.stock!);
        setVisible(previous=>previous.length===ids.length && previous.every((id,i)=>id===ids[i])?previous:ids);
      });
    }
    const resize=new ResizeObserver(measure);resize.observe(el);if(rail)resize.observe(rail);
    window.addEventListener('scroll',measure,true);window.addEventListener('resize',measure);measure();
    return ()=>{resize.disconnect();window.removeEventListener('scroll',measure,true);window.removeEventListener('resize',measure);cancelAnimationFrame(animation);};
  },[prefs.grid,stockIds]);

  useEffect(()=>{
    setProgress('');setError('');
    const needed=visible.filter(id=>!cache.has(id));
    if(!prefs.grid||!photo||!sid||pair||blocked||!needed.length)return;
    let cancelled=false, request:{sid:string;id:string}|undefined;
    const render=async()=>{
      if(cancelled)return;
      const state=sessionStore.getState();
      if(state.engineSession!==sid||state.selection!==photo)return;
      const frame=state.sidecar, framing={...frame.geometry,printCrop:undefined};
      const verified=await displayCacheKey({kind:'print',sources:[photo],configuration:{surface:'stock-grid-v2',recipe}});
      if(cancelled)return;
      const missing=needed.filter(stock=>{
        const saved=verified?filmComparisons.get(verified+':'+stock):undefined;
        if(saved)cache.set(stock,saved);
        return !saved;
      });
      if(missing.length<needed.length)refresh(n=>n+1);
      if(!missing.length)return;
      const release=pauseFullView();
      let preview:string|undefined;
      try {
        const base={...frame.params,filmEdge:{...FILM_EDGE_DEFAULT},dateBack:{...DATE_BACK_DEFAULT}};
        const opened=await host().openStockPreview(photo,sid,{...fullDelta(base,state.gate,state.catalog),preview_long_edge:800});
        preview=opened.session;
        for(const stock of missing){
          if(cancelled)break;
          const profile=state.catalog.stock(stock);
          const material=paramsForFilmStock({...base,digitalIntermediate:false},stock,state.catalog,paperRule);
          await host().setParams(preview,{...fullDelta(material,state.gate,state.catalog),preview_long_edge:800});
          if(cancelled)break;
          setProgress(profile?.name??stock);
          request={sid:preview,id:crypto.randomUUID()};
          const image=await host().renderView(preview,'live',{progress_id:request.id,adjustments:ADJUSTMENTS_DEFAULT,
            geometry:framing,display:'srgb',generation:0,long_edge:192});
          request=undefined;
          if(cancelled)break;
          const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
          const ctx=canvas.getContext('2d');if(!ctx)throw Error('Cannot draw film thumbnail');
          ctx.putImageData(imageData(image),0,0);
          const encoded=canvas.toDataURL('image/png');cache.set(stock,encoded);
          if(verified)filmComparisons.set(verified+':'+stock,encoded);
          refresh(n=>n+1);
        }
      } catch(e){if(!cancelled)setError(String(e));}
      finally{if(preview)await host().close(preview).catch(()=>{});release();if(!cancelled)setProgress('');}
    };
    const timer=setTimeout(()=>{queue.current=queue.current.then(render,render);},250);
    return ()=>{cancelled=true;clearTimeout(timer);if(request)void host().cancel(request.sid,request.id).catch(()=>{});};
  },[photo,sid,pair,blocked,prefs.grid,cache,recipe,visible,retry,paperRule]);
  return <div className="film-browser">
    <div className="row"><input className="text-field" aria-label={tz('Search films', '搜索胶片')} placeholder={tz('Search films', '搜索胶片')} value={query} onChange={e => setQuery(e.target.value)} />
      <button disabled={!ready} aria-pressed={prefs.grid} onClick={() => save({ ...prefs, grid: !prefs.grid })}>{prefs.grid ? tz('List', '列表') : tz('Grid', '网格')}</button></div>
    <div className="row"><select aria-label={tz('Manufacturer', '厂商')} value={maker} onChange={e => setMaker(e.target.value)}><option value="">{tz('All manufacturers', '全部厂商')}</option>{makers.map(m => <option key={m}>{m}</option>)}</select>
      <button aria-pressed={onlyFavourites} onClick={() => setOnlyFavourites(!onlyFavourites)}>{tz('Favourites', '收藏')}</button></div>
    <button className="film-favourite" disabled={!ready} onClick={() => save({ ...prefs, favourites: prefs.favourites.includes(selected) ? prefs.favourites.filter(f => f !== selected) : [...prefs.favourites, selected] })}>{prefs.favourites.includes(selected) ? tz('★ Unfavourite selected', '★ 取消当前收藏') : tz('☆ Favourite selected', '☆ 收藏当前胶片')}</button>
    {prefs.grid ? <>
      <div ref={grid} role="listbox" className="film-grid" data-testid="film-list">{filtered.map(s => <button key={s.id} role="option" aria-selected={s.id === selected} className={s.id === selected ? 'selected' : ''} data-stock={s.id} onClick={() => onSelect(s.id)}>
        <span className="film-picture">{cache.has(s.id) && <img className="film-comparison" src={cache.get(s.id)} alt="" />}</span>
        <span className="film-name" title={s.name}>{prefs.favourites.includes(s.id) && '★ '}{s.name}</span></button>)}</div>
    </> : <StockList rows={shown} selected={selected} onSelect={onSelect} testId="film-list" />}
    {pair && prefs.grid && <p className="caption">{tz('Open a single photo to compare film previews.', '打开单张照片可生成胶片对比预览。')}</p>}
    {progress && <p className="caption" role="status">{progress}</p>}{error && <p className="caption" role="alert">{error} <button onClick={()=>setRetry(n=>n+1)}>{tz('Retry previews','重试预览')}</button></p>}
  </div>;
}

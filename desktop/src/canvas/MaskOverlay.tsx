import { GradientHandles } from './GradientHandles';
import { useEffect, useMemo,useRef } from 'react';
import { maskCoverage } from '../shared/localMasks';
import { maskPreview } from '../shared/maskPreview';
import type { MaskCoordinates } from '../shared/maskCoordinates';
import { type Point, type Size } from '../shared/geometry';
import { useMaskTool } from '../state/maskTools';
import { shownAdjustments, useSession } from '../state/session';

export function MaskOverlay({ mapping, offset, outSize, viewport, dpr }: { viewport:Size; mapping: MaskCoordinates; offset: Point; outSize: Size; dpr: number }) {
  const native=mapping.size;
  const canvas = useRef<HTMLCanvasElement>(null), tool = useMaskTool();
  const layer = useSession(s => (tool.stage === 'scene' ? s.sidecar.params.sceneMasks : shownAdjustments(s).masks).find(m => m.id === tool.id));
  const field=useMemo(()=>{
    const current=layer??tool.pending;if(!current||!tool.overlay)return null;const aspect=native.width/native.height;
    let mask=current;
    if(tool.draft.length && (tool.kind==='brush'||tool.kind==='linear'||tool.kind==='radial')){
      const draft={id:'draft',on:true,kind:tool.kind,join:tool.join,points:tool.draft,radius:tool.radius,hardness:tool.hardness,flow:tool.flow};
      if(tool.kind==='brush' && current.parts.some(p=>p.id===tool.part)){
        const stroke={kind:'brush' as const,points:tool.draft,radius:tool.radius,hardness:tool.hardness,flow:tool.flow,erase:!!tool.draftErase};
        mask={...current, parts:current.parts.map(p=>p.id===tool.part?{...p,additionalStrokes:[...(p.additionalStrokes??[]),stroke]}:p)};
      }else if(!tool.draftErase)mask={...current,parts:[...current.parts,draft]};
    }
    return mask.feather>0?maskPreview(mask,aspect,Math.min(1024,Math.max(320,Math.ceil(4/mask.feather)))):(p:Point)=>maskCoverage(mask,p,aspect);
  },[layer,tool.pending,native.width,native.height,tool.overlay,tool.draft,tool.kind,tool.join,tool.part,tool.draftErase,tool.radius,tool.hardness,tool.flow]);
  const left=Math.max(0,offset.x),top=Math.max(0,offset.y);
  const width=Math.max(1,Math.min(viewport.width,offset.x+outSize.width)-left),height=Math.max(1,Math.min(viewport.height,offset.y+outSize.height)-top);
  const current = layer ?? tool.pending;
  // Only the on-screen overlay is sampled. Saved coverage and export stay in source coordinates.
  const scale=current?.parts.some(p=>p.kind==='raster')?Math.min(1,1024*dpr/Math.max(width,height)):1;
  const pixelsWide=Math.max(1,Math.ceil(width/dpr*scale)),pixelsHigh=Math.max(1,Math.ceil(height/dpr*scale));
  const baseline = useMemo(() => [mapping,current,tool.kind,tool.join,tool.part,tool.draftErase,
    tool.overlay,tool.monochrome,tool.mode,tool.color,tool.alpha,tool.radius,tool.hardness,tool.flow,
    left,top,width,height,pixelsWide,pixelsHigh,offset.x,offset.y,outSize.width,outSize.height], [mapping,current,tool.kind,tool.join,tool.part,tool.draftErase,
    tool.overlay,tool.monochrome,tool.mode,tool.color,tool.alpha,tool.radius,tool.hardness,tool.flow,
    left,top,width,height,pixelsWide,pixelsHigh,offset.x,offset.y,outSize.width,outSize.height]);
  const lastPaint = useRef<{baseline:typeof baseline; draft:Point[]} | null>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d'); if (!ctx) return;
    const previous=lastPaint.current;
    lastPaint.current={baseline,draft:tool.draft};
    if (!field) { ctx.clearRect(0,0,pixelsWide,pixelsHigh); return; }
    let x0=0,y0=0,x1=pixelsWide,y1=pixelsHigh;
    const earlier=previous?.draft;
    if (tool.kind==='brush' && !current?.feather && previous?.baseline===baseline && earlier?.length
      && tool.draft.length>=earlier.length && tool.draft[0]===earlier[0]
      && tool.draft[earlier.length-1]===earlier.at(-1)) {
      // Only appended segments can change this stroke's coverage. A new layer,
      // feather, transform, tool, overlay setting or completed stroke redraws the view.
      const box=mapping.brushBounds(tool.draft.slice(earlier.length-1),tool.radius);
      if (box) {
        const px=(x:number)=>(x*outSize.width+offset.x-left)*pixelsWide/width;
        const py=(y:number)=>(y*outSize.height+offset.y-top)*pixelsHigh/height;
        x0=Math.max(0,Math.floor(px(box.left))-1); x1=Math.min(pixelsWide,Math.ceil(px(box.right))+1);
        y0=Math.max(0,Math.floor(py(box.top))-1); y1=Math.min(pixelsHigh,Math.ceil(py(box.bottom))+1);
      }
    }
    if (x1<=x0 || y1<=y0) return;
    const pixels = ctx.createImageData(x1-x0,y1-y0);
    const rgb=[1,3,5].map(i=>parseInt(tool.color.slice(i,i+2),16));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const p = mapping.source({ x: (left-offset.x+(x+.5)*width/pixelsWide)/outSize.width, y:(top-offset.y+(y+.5)*height/pixelsHigh)/outSize.height }), i = ((y-y0)*pixels.width+x-x0)*4;
      const coverage=p.x>=0&&p.y>=0&&p.x<=1&&p.y<=1?field(p):0;
      if (tool.monochrome || tool.mode==='whiteBlack') {
        pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=Math.round(255*coverage);pixels.data[i+3]=255;
      } else if(tool.mode==='onBlack'||tool.mode==='onWhite'||tool.mode==='onGray'){
        pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=tool.mode==='onWhite'?255:tool.mode==='onGray'?128:0;
        pixels.data[i+3]=Math.round(255*(1-coverage));
      } else {
        for(let k=0;k<3;k++)pixels.data[i+k]=rgb[k]!;
        pixels.data[i+3]=Math.round(255*tool.alpha*coverage);
      }
    }
    ctx.putImageData(pixels,x0,y0);
  }, [baseline,current,tool.kind,tool.draft,tool.radius,mapping,tool.monochrome,tool.mode,tool.color,tool.alpha,field,left,top,width,height,pixelsWide,pixelsHigh,offset.x,offset.y,outSize.width,outSize.height]);
  const ring=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const root=canvas.current?.parentElement,el=ring.current;if(!root||!el||(!tool.drawing||tool.kind!=='brush'))return;
    const track=(event:PointerEvent)=>{
      const bounds=root.getBoundingClientRect(),uv={x:((event.clientX-bounds.left)*dpr-offset.x)/outSize.width,y:((event.clientY-bounds.top)*dpr-offset.y)/outSize.height};
      if(uv.x<0||uv.y<0||uv.x>1||uv.y>1){el.hidden=true;return;}
      const p=mapping.source(uv),edge=Math.max(native.width,native.height);
      const x=mapping.output({x:p.x+tool.radius*edge/native.width,y:p.y}),y=mapping.output({x:p.x,y:p.y+tool.radius*edge/native.height});
      el.hidden=false;el.style.left=event.clientX-bounds.left+'px';el.style.top=event.clientY-bounds.top+'px';
      el.style.width=2*Math.hypot((x.x-uv.x)*outSize.width,(y.x-uv.x)*outSize.width)/dpr+'px';
      el.style.height=2*Math.hypot((x.y-uv.y)*outSize.height,(y.y-uv.y)*outSize.height)/dpr+'px';
    };
    const hide=()=>{el.hidden=true;};root.addEventListener('pointermove',track);root.addEventListener('pointerleave',hide);
    return ()=>{root.removeEventListener('pointermove',track);root.removeEventListener('pointerleave',hide);};
  },[tool.drawing,tool.kind,tool.radius,dpr,offset.x,offset.y,outSize.width,outSize.height,mapping,native]);
  const style:React.CSSProperties={position:'absolute',pointerEvents:'none',left:offset.x/dpr,top:offset.y/dpr,width:outSize.width/dpr,height:outSize.height/dpr};
  const prompt=tool.kind.startsWith('object')?tool.draft.map(p=>mapping.output(p)):[],a=prompt[0],b=prompt.at(-1);
  return <>{tool.drawing&&tool.kind==='brush'&&tool.pins&&<div ref={ring} hidden className="mask-brush-ring"><i style={{inset:(1-tool.hardness)*50+'%'}}/></div>}{tool.overlay&&tool.mode==='colorMono'&&<div style={{...style,backdropFilter:'grayscale(1)'}}/>}<canvas ref={canvas} width={pixelsWide} height={pixelsHigh} data-testid="mask-overlay" style={{...style,left:left/dpr,top:top/dpr,width:width/dpr,height:height/dpr}} />{a&&b&&<svg viewBox="0 0 1 1" preserveAspectRatio="none" style={style}>{tool.kind==='objectBox'?<rect x={Math.min(a.x,b.x)} y={Math.min(a.y,b.y)} width={Math.abs(a.x-b.x)} height={Math.abs(a.y-b.y)} fill="transparent" stroke="#ffa640" strokeWidth={2} vectorEffect="non-scaling-stroke"/>:<polyline points={prompt.map(p=>p.x+','+p.y).join(' ')} fill="none" stroke="#ffa640" strokeWidth={5} vectorEffect="non-scaling-stroke"/>}</svg>}{layer&&tool.pins&&<GradientHandles mask={layer} mapping={mapping} style={style}/>}</>;
}

import {useEffect,useMemo,useRef} from 'react';
import {useColourTarget} from '../state/colourTarget';
import {shownAdjustments,useSession} from '../state/session';
import {maskPreview} from '../shared/maskPreview';
import type {MaskCoordinates} from '../shared/maskCoordinates';
import {swatchWeight} from '../shared/pointColor';

export function PointRangeOverlay({mapping,style}:{mapping:MaskCoordinates;style:React.CSSProperties}){
  const {range,swatch}=useColourTarget(),selection=useSession(s=>s.selection);
  const layer=useSession(s=>range?.layer?shownAdjustments(s).masks.find(m=>m.id===range.layer):undefined);
  const aspect=mapping.size.width/mapping.size.height;
  const coverage=useMemo(()=>layer?.on?maskPreview(layer,aspect):undefined,[layer,aspect]);
  const canvas=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const ctx=canvas.current?.getContext('2d');if(!ctx||!range||!swatch||range.selection!==selection)return;
    const {width,height,data}=range.image, out=ctx.createImageData(width,height);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=4*(y*width+x);
      let w=swatchWeight([data[i]!/255,data[i+1]!/255,data[i+2]!/255],swatch);
      if(range.layer){
        const p=mapping.source({x:(x+.5)/width,y:(y+.5)/height});
        w*=coverage?.(p)??0;
      }
      out.data[i]=255;out.data[i+1]=192;out.data[i+2]=42;out.data[i+3]=Math.round(160*w);
    }
    ctx.putImageData(out,0,0);
  },[range,swatch,selection,coverage,mapping]);
  if(!range||!swatch||selection!==range.selection)return null;
  return <canvas ref={canvas} aria-label="点颜色影响范围" data-testid="point-range-overlay" width={range.image.width} height={range.image.height} style={{...style,position:'absolute',pointerEvents:'none'}}/>;
}

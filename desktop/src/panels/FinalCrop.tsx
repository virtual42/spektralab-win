import { CropRatio } from './CropRatio';
import { ScrubSlider, Section } from '../controls/controls';
import { tz } from '../i18n';
import { GEOMETRY_DEFAULT, MIN_SIDE, outputSize, rotationDegrees, withRotationDegrees, turned } from '../shared/geometry';
import { editPrintCrop } from '../shared/printCrop';
import { sourceGeometryFor } from '../shared/filmEdge';
import { frameImages } from '../state/frames';
import { resetCrop, setGeometry, setTool, useSession } from '../state/session';

/** A second crop on the finished print. The negative's gate and pitch stay fixed. */
export function FinalCropSection() {
  const s = useSession(s => s), g = s.sidecar.geometry, crop = g.printCrop ?? GEOMETRY_DEFAULT;
  const rawSize = s.nativeSize ?? { width: 3000, height: 2000 };
  const size = sourceGeometryFor(s.sidecar.params, g, s.gate, s.sidecar.noFilm) ? frameImages.print?.nativeSize ?? rawSize : outputSize({ ...g, printCrop: undefined }, rawSize);
  const output = outputSize(crop, size);
  if (s.pair) return null;
  return <Section id="finalCrop" title={tz('Final print crop', '成片裁剪')} resetHelp={tz('Reset print crop', '重置成片裁剪')} onReset={() => resetCrop('print')}>
    <p className="caption">{tz('Crops the finished picture and film edge. Does not change the negative’s framing or grain scale.', '裁剪完成的画面和片边，不改变底片取景及颗粒尺度。')}</p>
    <button className="btn" disabled={!s.selection} onClick={()=>setTool(s.tool==='crop'?'select':'crop','print')}>{s.tool==='crop'?tz('Finish framing','完成取景'):tz('Frame on canvas','在画布上取景')}</button>
    <CropRatio geometry={crop} size={size} id="final-crop-aspect" change={fn => {if(s.tool!=='crop')setTool('crop','print');setGeometry(q => ({ ...q, printCrop: fn(q.printCrop ?? GEOMETRY_DEFAULT) }));}} />
    {(['x', 'y', 'width', 'height'] as const).map((key, i) => <ScrubSlider key={key} label={[tz('Left', '左侧'), tz('Top', '顶部'), tz('Width', '宽度'), tz('Height', '高度')][i]!}
      value={crop.crop[key] * 100} zero={GEOMETRY_DEFAULT.crop[key] * 100} range={key === 'x' ? [0, Math.max(0, (crop.crop.x + crop.crop.width - MIN_SIDE / size.width) * 100)] : key === 'y' ? [0, Math.max(0, (crop.crop.y + crop.crop.height - MIN_SIDE / size.height) * 100)] : key === 'width' ? [Math.min(1, MIN_SIDE / size.width) * 100, (1 - crop.crop.x) * 100] : [Math.min(1, MIN_SIDE / size.height) * 100, (1 - crop.crop.y) * 100]}
      format={v => `${v.toFixed(1)}%`} onChange={v => setGeometry(q => ({ ...q, printCrop: editPrintCrop(q.printCrop, key, v / 100, size) }), { coalesce: true })} />)}
    <ScrubSlider angleControl label={tz('Print rotation','成片旋转')} value={rotationDegrees(crop)} range={[-180,180]} snap={0.1}
      testId="print-rotation" format={v=>v.toFixed(1)+'°'} onChange={v => {
        if (s.tool !== 'crop') setTool('crop', 'print');
        setGeometry(q => ({ ...q, printCrop: withRotationDegrees(q.printCrop ?? GEOMETRY_DEFAULT, v, size) }), {coalesce:true});
      }}/>
    <div className="row">{([-1,1] as const).map(step=><button className="btn" key={step} onClick={()=>setGeometry(q=>({...q,printCrop:turned(q.printCrop??GEOMETRY_DEFAULT,step)}))}>{step<0?'↶ −90°':'↷ +90°'}</button>)}
      <button className="btn" onClick={() => setGeometry(q => ({ ...q, printCrop: { ...(q.printCrop ?? GEOMETRY_DEFAULT), flipH: !q.printCrop?.flipH } }))}>{tz('Flip horizontally', '水平翻转')}</button>
      <button className="btn" onClick={()=>setGeometry(q=>({...q,printCrop:{...(q.printCrop??GEOMETRY_DEFAULT),flipV:!q.printCrop?.flipV}}))}>{tz('Flip vertically','垂直翻转')}</button></div>
    <p className="caption">{output.width} × {output.height}</p>
  </Section>;
}

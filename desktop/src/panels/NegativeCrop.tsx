import { CropRatio } from './CropRatio';
import { ScrubSlider, Section, signed } from '../controls/controls';
import { FlipH, FlipV, RotateLeft, RotateRight } from '../controls/icons';
import { t, tz } from '../i18n';
import { resetCrop, setGeometry, setTool, useSession } from '../state/session';
import { startPerspectiveGuides } from '../state/perspectiveTools';
import { edgeEffective } from '@shared/filmEdge';
import { CROP_FULL, GEOMETRY_DEFAULT, outputSize, rotationDegrees, straightened, withRotationDegrees, turned } from '@shared/geometry';

export function NegativeCropSection() {
  const tool = useSession(s => s.tool), selection = useSession(s => s.selection);
  const g = useSession((s) => s.sidecar.geometry);
  const gateHeld = useSession((s) => edgeEffective(s.sidecar.params.filmEdge, s.gate));
  const pair = useSession((s) => s.pair);
  const native = useSession((s) => s.nativeSize);
  const size = native ?? { width: 3000, height: 2000 };
  const out = native ? outputSize({ ...g, printCrop: undefined }, native) : null;
  if (pair) return null;
  return (
    <Section
      id="crop"
      title={gateHeld ? tz('Negative framing', '底片取景') : t('sectionCrop')}
      onReset={() => resetCrop('negative')}
      resetHelp={t('helpResetCrop')}
      menu={[
        { label: t('helpCropWholeFrame'), onSelect: () => setGeometry(q => straightened({ ...q, crop: CROP_FULL, angle: 0, aspect: GEOMETRY_DEFAULT.aspect, customAspect: undefined, aspectBase: undefined, intendedSize: null }, q.angle, size)) },
        { label: t('helpStraightenZero'), onSelect: () => setGeometry((q) => withRotationDegrees(q, 0, size)) },
      ]}
    >
      <button className="btn" disabled={!selection} onClick={() => setTool(tool === 'crop' ? 'select' : 'crop')}>{tool === 'crop' ? tz('Finish framing', '完成取景') : tz('Frame on canvas', '在画布上取景')}</button>
      <CropRatio geometry={g} size={size} disabled={gateHeld} id="crop-aspect" change={fn => {if(tool!=='crop')setTool('crop','negative');setGeometry(fn);}} />
      <ScrubSlider
        label={tz('Rotation / straighten','旋转／拉直')}
        sublabel={tz('Ctrl-drag a horizon or vertical on the canvas', '按住 Ctrl 拖动画布上的水平线或垂直线')}
        value={rotationDegrees(g)}
        range={[-180, 180]}
        angleControl snap={0.1}
        format={(v) => signed(1)(v) + '°'}
        onChange={v => {
          if (tool !== 'crop') setTool('crop', 'negative');
          setGeometry(q => withRotationDegrees(q, v, size), { coalesce: true });
        }}
        testId="straighten"
      />
      <div className="row">
        <span className="row-label">{tz('Orientation','方向')}</span>
        <button className="icon-btn" title={tz('Rotate Left (Ctrl+Alt+[)', '向左旋转（Ctrl+Alt+[）')} onClick={() => setGeometry((q) => turned(q, -1))}>
          <RotateLeft />
        </button>
        <button className="icon-btn" title={tz('Rotate Right (Ctrl+Alt+])', '向右旋转（Ctrl+Alt+]）')} onClick={() => setGeometry((q) => turned(q, 1))} data-testid="rotate-right">
          <RotateRight />
        </button>
        <button className="icon-btn" title={tz('Flip Horizontally', '水平翻转')} onClick={() => setGeometry((q) => ({ ...q, flipH: !q.flipH }))}>
          <FlipH />
        </button>
        <button className="icon-btn" title={tz('Flip Vertically', '垂直翻转')} onClick={() => setGeometry((q) => ({ ...q, flipV: !q.flipV }))}>
          <FlipV />
        </button>
      </div>
      <ScrubSlider angleControl snap={0.1} label={tz('Vertical perspective','垂直透视')} value={g.vertical??0} range={[-30,30]} format={v=>signed(1)(v)+'°'} onChange={v=>setGeometry(q=>({...q,vertical:v}),{coalesce:true})} testId="perspective-vertical" />
      <ScrubSlider angleControl snap={0.1} label={tz('Horizontal perspective','水平透视')} value={g.horizontal??0} range={[-30,30]} format={v=>signed(1)(v)+'°'} onChange={v=>setGeometry(q=>({...q,horizontal:v}),{coalesce:true})} testId="perspective-horizontal" />
      <div className="row"><button className="btn" onClick={()=>startPerspectiveGuides('vertical')}>{tz('Two vertical guides','两条垂直参考线')}</button><button className="btn" onClick={()=>startPerspectiveGuides('horizontal')}>{tz('Two horizontal guides','两条水平参考线')}</button></div>
      <p className="caption">{tz('Draw two lines that should be parallel. Perspective automatically fills the frame.','拖出两条应当平行的参考线，透视校正自动收边。')}</p>
      {out && (
        <div className="caption num" data-testid="crop-size">
          {out.width} × {out.height} · {((out.width * out.height) / 1e6).toFixed(1)} MP
        </div>
      )}
    </Section>
  );
}

// CurveEditor.tsx — `Controls/CurveEditor.swift`: click to add a point, drag
// to move it, double-click (or drag off the plot) to remove it. The output
// histogram sits behind the curve.

import { useMemo, useRef, useState } from 'react';
import { type Curve,type CurveChannel, evaluateCurve, insertPoint, movePoint, removePoint, parametricCurve, PARAMETRIC_DEFAULT } from '@shared/adjustments';
import { beginGesture, setParams, setAdjustments, shownAdjustments, useSession } from '../state/session';
import { useOutput } from '../canvas/output';
import { computeHistogram } from '../canvas/histogram';
import { t } from '../i18n';

const S = 200;
const STROKE: Record<CurveChannel, string> = {
  rgb: 'var(--text)',
  luma: 'var(--hist-y)',
  red: 'var(--hist-r)',
  green: 'var(--hist-g)',
  blue: 'var(--hist-b)',
};

export function CurveEditor({ channel, mode = 'point', source = 'post',local }: { local?:{curve:Curve;change:(fn:(c:Curve)=>Curve)=>void};channel: CurveChannel; mode?: 'point' | 'parametric'; source?: 'post' | 'scene' }) {
  const curves = useSession((s) => source === 'scene' ? s.sidecar.params.sceneCurve : shownAdjustments(s).curves);
  const sceneHistogram = useSession(s => s.latitude.reply?.scene.curve_histogram);
  const curve = local?local.curve:mode === 'point' ? curves[channel] : parametricCurve(curves.parametric?.[channel] ?? PARAMETRIC_DEFAULT);
  const out = useOutput();
  const postHistogram=useMemo(()=>source==='post'&&out?computeHistogram(out.data):null,[out,source]);
  const ref = useRef<SVGSVGElement>(null);
  const drag = useRef<number | null>(null);
  const [readout, setReadout] = useState<string>('');

  const at = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: 1 - (e.clientY - r.top) / r.height };
  };
  const set = (fn: (c: typeof curve) => typeof curve) => local?local.change(fn):source === 'scene' ? setParams(p => ({ ...p, sceneCurve: { ...p.sceneCurve, [channel]: fn(p.sceneCurve[channel]) } })) : setAdjustments((a) => ({ ...a, curves: { ...a.curves, [channel]: fn(a.curves[channel]) } }));

  const near = (p: { x: number; y: number }) => {
    let best = -1;
    let bd = 10 / S;
    curve.points.forEach(([x, y], i) => {
      const d = Math.hypot(x - p.x, y - p.y);
      if (d <= bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  };

  let hist = '';
  if (source === 'scene' && sceneHistogram) {
    const bins = sceneHistogram[channel === 'rgb' ? 'luma' : channel];
    const peak = Math.max(1e-12, ...bins);
    hist = `M0 ${S}` + bins.map((v, i) => ` L${(i + .5) / bins.length * S} ${S - Math.sqrt(v / peak) * S * .9}`).join('') + ` L${S} ${S} Z`;
  }
  if (postHistogram) {
    const h = postHistogram;
    const bins = channel === 'red' ? h.r : channel === 'green' ? h.g : channel === 'blue' ? h.b : h.y;
    const peak = Math.max(1, ...Array.from(bins).sort((a, b) => a - b).slice(-3, -2));
    hist = `M0 ${S}` + Array.from(bins, (v, i) => ` L${(i / 255) * S} ${S - (Math.min(v, peak) / peak) * S * 0.9}`).join('') + ` L${S} ${S} Z`;
  }
  const line = Array.from({ length: 101 }, (_, i) => {
    const x = i / 100;
    return `${i ? 'L' : 'M'}${x * S} ${S - evaluateCurve(curve, x) * S}`;
  }).join(' ');

  return (
    <div>
      <svg
        ref={ref}
        className="plot"
        viewBox={`0 0 ${S} ${S}`}
        style={{ aspectRatio: '1', cursor: 'crosshair', touchAction: 'none' }}
        data-testid={local?"local-curve-editor":"curve-editor"}
        onPointerDown={(e) => {
          if (mode !== 'point') return;
          (e.target as Element).setPointerCapture(e.pointerId);
          const p = at(e);
          beginGesture();
          let i = near(p);
          if (i < 0) {
            const r = insertPoint(curve, p.x, p.y);
            set(() => r.curve);
            i = r.index;
          }
          drag.current = i;
        }}
        onPointerMove={(e) => {
          const p = at(e);
          const input=Math.max(0,Math.min(1,p.x)),value=(n:number)=>source==='scene'?((n-.5)*16).toFixed(2)+' EV':String(Math.round(n*255));
          setReadout(t('curveInput')+' '+value(input)+'  '+t('curveOutput')+' '+value(evaluateCurve(curve,input)));
          const i = drag.current;
          if (i == null) return;
          set((c) => movePoint(c, i, p.x, p.y));
        }}
        onPointerUp={(e) => {
          const p = at(e);
          const i = drag.current;
          drag.current = null;
          // Dragged well off the plot: the point goes.
          if (i != null && (p.y < -0.1 || p.y > 1.1)) set((c) => removePoint(c, i));
        }}
        onDoubleClick={(e) => {
          if (mode !== 'point') return;
          const i = near(at(e as unknown as React.PointerEvent));
          if (i >= 0) set((c) => removePoint(c, i));
        }}
      >
        {[0.25, 0.5, 0.75].map((g) => (
          <g key={g} stroke="var(--plot-grid)" strokeWidth={0.5}>
            <line x1={g * S} y1={0} x2={g * S} y2={S} />
            <line x1={0} y1={g * S} x2={S} y2={g * S} />
          </g>
        ))}
        {hist && <path d={hist} fill={STROKE[channel]} fillOpacity={0.15} />}
        <line x1={0} y1={S} x2={S} y2={0} stroke="var(--plot-mid-grey)" strokeWidth={0.5} />
        <path d={line} fill="none" stroke={STROKE[channel]} strokeWidth={1.4} />
        {mode === 'point' && curve.points.map(([x, y], i) => (
          <circle key={i} cx={x * S} cy={S - y * S} r={3.5} fill="var(--card)" stroke={STROKE[channel]} strokeWidth={1.2} />
        ))}
      </svg>
      <div className="caption num">{readout || ' '}</div>
    </div>
  );
}

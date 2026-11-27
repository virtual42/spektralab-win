import { create } from 'zustand';
import { beginGesture, sessionStore, setGeometry, setTool, startGeometryGuides } from './session';
import type { Point } from '../shared/geometry';
import { solveGuides } from '../shared/perspective';
export const usePerspectiveTool = create<{ axis: 'vertical' | 'horizontal'; points: Point[]; draft: Point[] }>(() => ({ axis: 'vertical', points: [], draft: [] }));
export function startPerspectiveGuides(axis: 'vertical' | 'horizontal') {
  usePerspectiveTool.setState({ axis, points: [], draft: [] });startGeometryGuides();
}
export function finishPerspectiveGuide(a: Point, b: Point) {
  const t = usePerspectiveTool.getState(), s = sessionStore.getState();
  if (s.tool !== 'guide' || s.batchExporting || !s.nativeSize) return;
  const points = [...t.points, a, b];usePerspectiveTool.setState({ points, draft: [] });
  if (points.length < 4) return;
  const g = s.sidecar.geometry, angle = solveGuides(points, t.axis, s.nativeSize, t.axis === 'vertical' ? g.horizontal ?? 0 : g.vertical ?? 0);
  if (angle !== null) { beginGesture();setGeometry(q => ({ ...q, [t.axis]: angle })); }
  setTool('select');
}

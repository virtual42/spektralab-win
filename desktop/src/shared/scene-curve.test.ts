import { describe, expect, it } from 'vitest';
import { newSidecar, decodeSidecar, encodeSidecar } from './sidecar';
import { curveTables } from './adjustments';
import { wire } from './params';
import { validateCurveSplits, document } from '../../agent/schema';

describe('scene EV curve', () => {
  it('keeps old edits on the exact bypass and survives an independent reload', () => {
    const s = structuredClone(newSidecar());
    expect(s.params.sceneCurve).toBeDefined();
    expect(wire(s.params).find(f => f.name === 'scene_curve')?.value).toBe('');
    s.params.sceneCurve = { ...s.params.sceneCurve, luma: { points: [[0, 0], [.5, .6], [1, 1]] } };
    expect(decodeSidecar(encodeSidecar(s)).params.sceneCurve).toEqual(s.params.sceneCurve);
    const table = curveTables(s.params.sceneCurve, 129);
    expect(table.length).toBe(645);
    expect(table[129 + 64]).toBeCloseTo(.6);
    expect(table[2 * 129 + 64]).toBe(.5);
    expect(wire(s.params).find(f => f.name === 'scene_curve')?.layer).toBe('shoot');
  });
  it('rejects invalid partial parametric edits against the complete scene curve', () => {
    const s = structuredClone(newSidecar());
    s.params.sceneCurve = { ...s.params.sceneCurve, parametric: { ...s.params.sceneCurve.parametric!, rgb: { ...s.params.sceneCurve.parametric!.rgb, shadowSplit: .49 } } };
    expect(() => validateCurveSplits(document(s))).toThrow('params.sceneCurve');
  });
});

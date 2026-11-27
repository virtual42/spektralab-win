import { describe, expect, it } from 'vitest';
import {
  ADJUSTMENTS_DEFAULT, PROPHOTO_MID_GREY, applyLayer2, decodeAdjustments, isNeutral,
  curveTables, evaluateCurve, parametricCurve, PARAMETRIC_DEFAULT,
} from './adjustments';

const render = (rgb: number[], raw: unknown = {}) => {
  const data = new Float32Array([...rgb, 1]);
  applyLayer2(data, 1, 1, decodeAdjustments(raw), PROPHOTO_MID_GREY);
  return Array.from(data).slice(0, 3);
};

describe('Mac 2.4.1 global grade controls', () => {
  it('loads old edits with neutral additions and recognises each new edit', () => {
    const old = decodeAdjustments({ exposure: 0 });
    expect(old.vibrance).toBe(0);
    expect(isNeutral(old)).toBe(true);
    for (const raw of [{ vibrance: 20 }, { hsl: { red: { hue: 30 } } },
      { channelMixer: { red: { green: 50 } } }, { curves: { parametric: { rgb: { shadows: 50 } } } }]) {
      expect(isNeutral(decodeAdjustments(raw))).toBe(false);
      expect(render([0.6, 0.3, 0.2], raw)).not.toEqual(render([0.6, 0.3, 0.2]));
    }
  });
  it('leaves grey and fully saturated primaries unchanged under vibrance', () => {
    for (const c of [[0.4, 0.4, 0.4], [1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
      expect(render(c, { vibrance: 100 })).toEqual(render(c));
    }
    expect(render([0.55, 0.4, 0.4], { vibrance: 100 })[0]).toBeGreaterThan(0.56);
  });
  it('keeps HSL greys neutral and gives red luminance control no effect on cyan', () => {
    const hsl = { red: { hue: 100, saturation: -100, luminance: 100 } };
    expect(render([0.4, 0.4, 0.4], { hsl })).toEqual(render([0.4, 0.4, 0.4]));
    expect(render([0.1, 0.5, 0.5], { hsl })).toEqual(render([0.1, 0.5, 0.5]));
    expect(render([0.5, 0.1, 0.1], { hsl: { red: { luminance: 100 } } })[0]).toBeCloseTo(0.75, 5);
  });
  it('uses output rows for the mixer and preserves bypass', () => {
    const channelMixer = { red: { red: -100, green: 100 }, green: { green: -100, blue: 100 }, blue: { blue: -100, red: 100 } };
    const c = [0.2, 0.4, 0.6];
    render(c, { channelMixer }).forEach((v, i) => expect(v).toBeCloseTo([0.4, 0.6, 0.2][i]!, 6));
    expect(render(c, { enabled: false, vibrance: 100, channelMixer })).toEqual(render(c));
  });
  it('composes parameter curves before point curves without changing neutral tables', () => {
    expect(curveTables(decodeAdjustments({}).curves)).toEqual(curveTables(ADJUSTMENTS_DEFAULT.curves));
    const a = decodeAdjustments({ curves: { rgb: { points: [[0, 0], [0.5, 0.7], [1, 1]] }, parametric: { rgb: { shadows: 60 } } } });
    const table = curveTables(a.curves);
    const p = parametricCurve({ ...PARAMETRIC_DEFAULT, shadows: 60 });
    for (const i of [8, 32, 90, 190]) expect(table[i]).toBeCloseTo(evaluateCurve(a.curves.rgb, evaluateCurve(p, i / 255)), 6);
  });
  it('keeps extreme parametric curves ordered and anchored', () => {
    for (let mask = 0; mask < 16; mask++) {
      const values = [0, 1, 2, 3].map(i => mask & (1 << i) ? 100 : -100);
      const c = parametricCurve({ ...PARAMETRIC_DEFAULT, shadows: values[0]!, darks: values[1]!, lights: values[2]!, highlights: values[3]! });
      expect(evaluateCurve(c, 0)).toBe(0); expect(evaluateCurve(c, 1)).toBe(1);
      let previous = 0;
      for (let i = 0; i <= 256; i++) {
        const y = evaluateCurve(c, i / 256);
        expect(y).toBeGreaterThanOrEqual(previous - 1e-10); previous = y;
      }
    }
  });
});

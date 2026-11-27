import { describe, expect, it } from 'vitest';
import { decodeSidecar, encodeSidecar, newSidecar } from './sidecar';
import { fullDelta, FILM_PARAMS_DEFAULT, ownGrain } from './params';
import { applyClip } from './clipboard';
import { decodeWatermarks } from './watermarks';
import { edgeFormat, stockSupportsEdge } from './filmEdge';
import { fields, validate } from '../../agent/schema';
import { EMPTY_CATALOG } from './stocks';

describe('optical alignment documents', () => {
  it('keeps all new optical controls off in old documents', () => {
    const p = decodeSidecar({ params: { filmStock: 'kodak_portra_400' } }).params;
    const wire = fullDelta(p);
    expect(wire.diffusion_filter_active).toBe(false); expect(wire.leak_kind).toBe('off'); expect(wire.leak_edge).toBe(0);
    expect(p.dateBack.brightnessEV).toBe(3.5);
    expect(ownGrain('kodak_portra_400')).toBe(1);
  });
  it('round-trips optical settings and watermark geometry without clamping valid values', () => {
    const s = newSidecar();s.params.diffusionFilter = { ...s.params.diffusionFilter, active: true, family: 'cinebloom', haloWarmth: -.7 };
    s.params.leak = { ...s.params.leak, kind: 'spot', edge: 2, seed: 42 };
    s.adjustments.watermarks = [{ id: 'a', name: 'Logo', path: '/managed/synthetic.png', stage: 'base', enabled: true, x: .8, y: .2, scale: .3, rotation: 30, opacity: .7 }];
    const loaded = decodeSidecar(encodeSidecar(s));
    expect(loaded.params).toEqual(s.params);expect(loaded.adjustments).toEqual(s.adjustments);
  });
  it('copies optical effects while retaining target watermark and crop', () => {
    const source = newSidecar(), target = newSidecar(); source.params.diffusionFilter = { ...source.params.diffusionFilter, active: true };
    source.params.leak = { ...source.params.leak, kind: 'band', seed: 313 };
    const pasted = applyClip({ groups: ['filmEffects'], settings: source, sourceName: 'synthetic' }, target);
    expect(pasted.params.diffusionFilter.active).toBe(true);expect(pasted.params.leak.seed).toBe(313);
    expect(pasted.adjustments).toEqual(target.adjustments);expect(pasted.geometry).toEqual(target.geometry);
  });
  it('uses the selected leak format even when film edge is hidden', () => {
    const p = { ...FILM_PARAMS_DEFAULT, filmEdge: { ...FILM_PARAMS_DEFAULT.filmEdge, active: false, format: '120_6x7', frameSeed: 15 }, leak: { ...FILM_PARAMS_DEFAULT.leak, kind: 'spot' } };
    expect(fullDelta(p)).toMatchObject({ overscan_active: false, overscan_format: '120_6x7', overscan_frame_seed: 15, leak_kind: 'spot' });
  });
  it('offers every new native film format with a physical aspect', () => {
    for (const name of ['135_sprocket', '8_super', '16_super', '35_4perf', '65_5perf', '65_15perf']) {
      const format = edgeFormat(name); expect(format?.long).toBeGreaterThan(format?.short ?? 0); expect(stockSupportsEdge(undefined, name)).toBe(true);
    }
  });
  it('validates optical ranges for external agents', () => {
    expect(fields(EMPTY_CATALOG).find(f => f.path === 'params.leak.seed')?.max).toBe(2147483647);
    expect(() => validate({ params: { diffusionFilter: { family: 'unknown' } } }, EMPTY_CATALOG)).toThrow();
    expect(() => validate({ params: { leak: { seed: -1 } } }, EMPTY_CATALOG)).toThrow();
  });
  it('keeps invalid watermark input finite and bounds the layer count', () => {
    const layer = { id: 'a', path: '/managed/synthetic.png', x: Number.NaN, scale: -3, opacity: 7 };
    expect(decodeWatermarks([layer])[0]).toMatchObject({ x: .5, scale: .001, opacity: 1 });
    expect(decodeWatermarks(Array(30).fill(layer))).toHaveLength(16);
  });
});

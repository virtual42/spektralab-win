import { describe, expect, it } from 'vitest';
import { decodeHistory, encodeHistory, snapshot } from './history';
import { newSidecar } from './sidecar';

const step = (exposure: number) => { const sc = structuredClone(newSidecar()); return snapshot({ ...sc, adjustments: { ...sc.adjustments, exposure } }, null); };
describe('persistent edit history', () => {
  it('recovers the prior undo and redo if the sidecar write of a batch edit fails', () => {
    const [old, before, redo, next] = [step(-1), step(0), step(1), step(2)] as const;
    const stored = encodeHistory(next, [old, before], [], { current: before, undo: [old], redo: [redo] });
    expect(decodeHistory(stored, before)).toEqual({ undo: [old], redo: [redo] });
    expect(decodeHistory(stored, next)).toEqual({ undo: [old, before], redo: [] });
    expect(decodeHistory(stored, step(3))).toEqual({ undo: [], redo: [] });
  });
  it('restores native snapshots whose optional date-back camera is null', () => {
    const current=step(2),previous=step(0);
    current.params.dateBack.camera=null;previous.params.dateBack.camera=null;
    const stored=JSON.parse(JSON.stringify(encodeHistory(current,[previous],[])));
    expect(decodeHistory(stored,current).undo).toHaveLength(1);
  });
  it('round trips undo and redo across a serialized restart and shares unchanged groups', () => {
    const current = step(2), undo = [step(0), step(1)], redo = [step(4), step(3)];
    const disk = JSON.parse(JSON.stringify(encodeHistory(current, undo, redo)));
    expect(decodeHistory(disk, current)).toEqual({ undo: undo.map(x => JSON.parse(JSON.stringify(x))), redo: redo.map(x => JSON.parse(JSON.stringify(x))) });
    expect(disk.pool.length).toBeLessThan(20);
  });
  it('retains the nearest 256 steps and starts a new branch after an external edit', () => {
    const steps = Array.from({ length: 300 }, (_, i) => step(i));
    const stored = encodeHistory(step(300), steps, []);
    const restored = decodeHistory(stored, step(300));
    expect(restored.undo).toHaveLength(256);
    expect(restored.undo[0]!.adjustments.exposure).toBe(44);
    expect(decodeHistory(stored, step(-1))).toEqual({ undo: [], redo: [] });
  });
  it('refuses a future version, missing state and out-of-range reference instead of discarding them', () => {
    const current = step(0), stored = encodeHistory(current, [step(1)], []);
    expect(() => decodeHistory({ ...stored, version: 2 }, current)).toThrow();
    expect(() => decodeHistory({ ...stored, current: {} }, current)).toThrow();
    expect(() => decodeHistory({ ...stored, undo: [{ ...stored.current, params: 999 }] }, current)).toThrow();
  });
  it('refuses malformed nested curve, mask and source snapshots before restoring undo', () => {
    for (const corrupt of [
      (s: ReturnType<typeof step>) => { s.adjustments.curves.red.points = [[0, 0], [1, 'bad' as unknown as number]]; },
      (s: ReturnType<typeof step>) => { s.adjustments.masks = [{ id: 'broken' } as never]; },
      (s: ReturnType<typeof step>) => { s.pair = { schemaVersion: 99, folder: 'synthetic' } as never; },
    ]) {
      const current=step(0),bad=step(1);corrupt(bad);
      const stored=JSON.parse(JSON.stringify(encodeHistory(current,[bad],[])));
      expect(()=>decodeHistory(stored,current)).toThrow();
    }
  });
});

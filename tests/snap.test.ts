import { describe, expect, it } from 'vitest';
import { CadDocument, circle, collectSnapPoints, defineBlock, findSnap, insert, line, measureDistance, viewport } from '../src';
import type { Entity } from '../src';

function indexOf(entities: Entity[], setup?: (doc: CadDocument) => void) {
  const doc = new CadDocument();
  setup?.(doc);
  return collectSnapPoints(doc.addSheet('A', entities).entities, doc.context());
}

describe('snap points', () => {
  it('finds ends, midpoints and centers; an end wins over a midpoint at the same place', () => {
    const index = indexOf([line([0, 0], [100, 0]), line([50, 0], [50, 80]), circle([200, 0], 10)]);
    expect(findSnap(index, [1, 1], 5)).toMatchObject({ point: [0, 0], kind: 'endpoint' });
    expect(findSnap(index, [50, 1], 5)).toMatchObject({ point: [50, 0], kind: 'endpoint' });
    expect(findSnap(index, [200, 1], 5)).toMatchObject({ point: [200, 0], kind: 'center' });
    expect(findSnap(index, [25, 30], 5)).toBeNull();
  });

  it('goes into blocks and skips hidden layers', () => {
    const index = indexOf([insert('B', [100, 0], { scale: 2 }), line([0, 500], [10, 500], { layer: 'H' })], (doc) => {
      doc.layers.create('H', { visible: false });
      doc.blocks.add(defineBlock('B', [line([0, 0], [10, 0])]));
    });
    expect(findSnap(index, [120, 0], 1)?.point).toEqual([120, 0]);
    expect(findSnap(index, [0, 500], 1)).toBeNull();
  });

  it('measures inside a scaled viewport in real units and ignores clipped points', () => {
    const index = indexOf(
      [viewport([line([0, 0], [10, 0]), line([0, 90], [10, 90])], { scale: '1:1', position: [500, 0], clip: { minX: -5, minY: -5, maxX: 20, maxY: 20 } }), line([0, 0], [7, 0])],
      (doc) => doc.updateSettings({ scale: '1:10' }),
    );
    const a = findSnap(index, [500, 0], 1)!;
    const b = findSnap(index, [600, 0], 1)!;
    expect(measureDistance(index, a, b).distance).toBeCloseTo(10);
    expect(findSnap(index, [500, 900], 1)).toBeNull();
    const sheet = findSnap(index, [0, 0], 1)!;
    expect(measureDistance(index, sheet, a).distance).toBeCloseTo(500);
  });
});

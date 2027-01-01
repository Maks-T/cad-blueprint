import { describe, expect, it } from 'vitest';
import { CadDocument, CadDxfError, dimLinear, exportDxf, importDxf, line } from '../src';

const dxf = (...tags: (string | number)[]): string => tags.join('\n') + '\n';
const LINE = [0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 1, 21, 1];
const insert = (name: string): (string | number)[] => [0, 'INSERT', 8, '0', 2, name, 10, 0, 20, 0];

/** Блок B<depth>: каждый уровень вставляет предыдущий десять раз. */
function nested(depth: number, leaf: (string | number)[] = LINE): string {
  const blocks: (string | number)[] = [0, 'BLOCK', 2, 'B0', 10, 0, 20, 0, ...leaf, 0, 'ENDBLK'];
  for (let k = 1; k <= depth; k++) {
    blocks.push(0, 'BLOCK', 2, `B${k}`, 10, 0, 20, 0);
    for (let i = 0; i < 10; i++) blocks.push(...insert(`B${k - 1}`));
    blocks.push(0, 'ENDBLK');
  }
  return dxf(0, 'SECTION', 2, 'BLOCKS', ...blocks, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES', ...insert(`B${depth}`), 0, 'ENDSEC', 0, 'EOF');
}

describe('large drawings', () => {
  it('a sheet of 200 000 entities is created, replaced and exported to DXF', () => {
    const entities = Array.from({ length: 200_000 }, (_, i) => line([i, 0], [i + 1, 5]));
    const doc = new CadDocument();
    const sheet = doc.addSheet('A', entities);
    expect(sheet.set(entities).size).toBe(200_000);
    const out = exportDxf(doc);
    expect(out.match(/\nLINE\n/g)).toHaveLength(200_000);
  }, 60_000);

  it('5 000 dimensions are exported to DXF', () => {
    const doc = new CadDocument();
    doc.addSheet('A', Array.from({ length: 5000 }, (_, i) => dimLinear([i * 50, 0], [i * 50 + 40, 0], { offset: 10 })));
    expect(exportDxf(doc)).toContain('ENTITIES');
  }, 60_000);
});

describe('DXF import limits', () => {
  it('expands nested inserts below the limit', () => {
    expect(importDxf(nested(3)).block.entities).toHaveLength(1000);
  });

  it('stops on a small file that expands beyond maxEntities', () => {
    expect(() => importDxf(nested(3), { maxEntities: 500 })).toThrow(CadDxfError);
    expect(() => importDxf(nested(12))).toThrow(/more than 500000 entities/);
    expect(() => importDxf(nested(12, []))).toThrow(CadDxfError);
  }, 60_000);

  it('rejects an invalid maxEntities', () => {
    expect(() => importDxf(nested(1), { maxEntities: 0 })).toThrow(CadDxfError);
    expect(() => importDxf(nested(1), { maxEntities: Number.NaN })).toThrow(CadDxfError);
  });

  it('reports skipped hatches', () => {
    const file = dxf(0, 'SECTION', 2, 'ENTITIES', 0, 'HATCH', 8, '0', ...LINE, 0, 'ENDSEC', 0, 'EOF');
    const { block, warnings } = importDxf(file);
    expect(block.entities).toHaveLength(1);
    expect(warnings).toEqual(['HATCH entities are skipped']);
  });
});

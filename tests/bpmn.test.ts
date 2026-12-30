import { describe, expect, it } from 'vitest';
import { decodeDocument, exportDxf, renderSvg, stringifyDocument } from '../src';
import { BpmnError, buildBpmn, parseBpmn } from '../src/bpmn';
import type { BpmnDiagram } from '../src/bpmn';

const SALE = `
process "Продажа"   # комментарий
lane buyer "Покупатель"
  start come "Подошёл к кассе"
  user pay "Оплатить"
lane cashier "Кассир"
  user scan "Сканировать товар" @102
  xor more "Ещё товар?"
  xor paid "Оплата прошла?"
  end done "Продано"
lane system "Система"
  service check "Проверить оплату"
  service receipt "Напечатать чек № 1"
come -> scan -> more
more -> scan : да
more -> pay : нет
pay -> check -> paid
paid -> pay : нет
paid -> receipt : да
receipt -> done
`;

/** Стрелки не должны проходить сквозь чужие фигуры, а фигуры — накладываться. */
function expectClean({ layout }: BpmnDiagram): void {
  const boxes = layout.nodes.map((n) => ({ id: n.node.id, x0: n.center[0] - n.width / 2, x1: n.center[0] + n.width / 2, y0: n.center[1] - n.height / 2, y1: n.center[1] + n.height / 2 }));
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1, `${a.id} / ${b.id}`).toBe(false)));
  for (const { flow, points } of layout.flows) {
    for (let i = 1; i < points.length; i += 1) {
      const [[ax, ay], [bx, by]] = [points[i - 1]!, points[i]!];
      expect(ax === bx || ay === by, `${flow.from}->${flow.to} is orthogonal`).toBe(true);
      const hit = boxes.filter((b) => Math.max(ax, bx) > b.x0 + 0.01 && Math.min(ax, bx) < b.x1 - 0.01 && Math.max(ay, by) > b.y0 + 0.01 && Math.min(ay, by) < b.y1 - 0.01);
      expect(hit.map((b) => b.id), `${flow.from}->${flow.to}`).toEqual([]);
    }
  }
}

describe('bpmn: language', () => {
  it('parses lanes, elements, refs, chains and labels', () => {
    const p = parseBpmn(SALE);
    expect(p.name).toBe('Продажа');
    expect(p.lanes.map((l) => l.name)).toEqual(['Покупатель', 'Кассир', 'Система']);
    expect(p.nodes.find((n) => n.id === 'scan')).toEqual({ id: 'scan', kind: 'user', name: 'Сканировать товар', lane: 'cashier', ref: '102' });
    expect(p.flows).toHaveLength(9);
    expect(p.flows[2]).toEqual({ from: 'more', to: 'scan', name: 'да' });
  });

  it.each([
    ['task a\ntask b\na -> c', 'line 3'],
    ['task a\ntask a', 'line 2'],
    ['task a\nfoo b', 'line 2'],
    ['task a\ntask b\ntask c\na -> b -> c : да', 'line 4'],
    ['task a\ntask b\na -> -> b', 'line 3'],
    ['start a\ntask b\nb -> a', 'line 3'],
    ['end a\ntask b\na -> b', 'line 3'],
    ['task a\na -> a', 'line 2'],
    ['task a\nlane l\ntask b', 'line 1'],
  ])('reports the line of the error: %j', (source, field) => {
    let error: unknown;
    try {
      parseBpmn(source);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(BpmnError);
    expect((error as BpmnError).field).toBe(field);
  });
});

describe('bpmn: diagram', () => {
  it('lays out lanes and columns without overlaps', () => {
    const d = buildBpmn(SALE);
    expectClean(d);
    const x = (id: string): number => d.layout.nodes.find((n) => n.node.id === id)!.center[0];
    expect(x('come')).toBeLessThan(x('scan'));
    expect(x('scan')).toBeLessThan(x('more'));
    for (const n of d.layout.nodes) {
      const lane = d.layout.lanes.find((l) => l.lane.id === n.node.lane)!;
      expect(n.center[1] - n.height / 2).toBeGreaterThan(lane.y);
      expect(n.center[1] + n.height / 2).toBeLessThan(lane.y + lane.height);
    }
  });

  it('stays clean on generated processes', () => {
    let seed = 7;
    const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const kinds = ['task', 'user', 'service', 'sub', 'xor', 'and', 'timer'];
    for (let k = 0; k < 25; k += 1) {
      const count = 5 + random(16);
      const lanes = 1 + random(4);
      const lines = Array.from({ length: lanes }, (_, l) => [`lane l${l}`, ...Array.from({ length: count }, (_x, i) => i).filter((i) => i % lanes === l).map((i) => `${kinds[random(kinds.length)]} n${i} "Шаг процесса ${i}"`)]).flat();
      for (let i = 1; i < count; i += 1) lines.push(`n${random(i)} -> n${i}`);
      for (let i = 0; i < 4; i += 1) {
        const a = random(count);
        lines.push(`n${a} -> n${(a + 1 + random(count - 1)) % count} : возврат`);
      }
      expectClean(buildBpmn(lines.join('\n')));
    }
  });

  it('accepts plain data and gives every part of an element its id', () => {
    const { document } = buildBpmn(parseBpmn(SALE));
    expect(document.audit()).toEqual([]);
    const scan = document.requireSheet().entities.filter((e) => e.id === 'scan').map((e) => e.type);
    expect(scan).toEqual(expect.arrayContaining(['rect', 'mtext', 'text']));
  });

  it('handles an empty process', () => {
    expect(buildBpmn('').layout.nodes).toEqual([]);
  });

  it('works with the existing codecs and exporters', () => {
    const { document } = buildBpmn(SALE);
    expect(renderSvg(document)).toContain('Сканировать');
    expect(exportDxf(document)).toContain('BPMN-Tasks');
    expect(renderSvg(decodeDocument(stringifyDocument(document)))).toContain('data-id="scan"');
  });
});

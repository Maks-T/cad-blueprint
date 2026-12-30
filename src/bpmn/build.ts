import { CadDocument } from '../document';
import type { Entity } from '../entities';
import { circle, line, mtext, polygon, polyline, rect, text } from '../primitives';
import type { EntityPropsInit } from '../primitives';
import { measureText } from '../typography';
import { hasIcon, isEvent, isGateway, LANE_HEADER, layoutBpmn, outerLabelBox, POOL_HEADER } from './layout';
import type { BpmnLayout, FlowLayout, NodeLayout, TextBlock } from './layout';
import { parseBpmn, validateBpmn } from './parse';
import type { BpmnNodeKind, BpmnProcess } from './types';

export const BPMN_TEXT_STYLE = 'BPMN';

/** Слои схемы: их можно скрывать во вьюпорте и перекрашивать через `document.layers.update(...)`. */
export const BPMN_LAYERS = Object.freeze({
  lanes: 'BPMN-Lanes',
  flows: 'BPMN-Flows',
  tasks: 'BPMN-Tasks',
  events: 'BPMN-Events',
  gateways: 'BPMN-Gateways',
  text: 'BPMN-Text',
});

export interface BpmnDiagram {
  readonly process: BpmnProcess;
  readonly layout: BpmnLayout;
  /** Обычный документ cad-blueprint: `CadViewer`, `renderSvg`, `exportDxf`, `packVcad`. */
  readonly document: CadDocument;
}

const LAYER_STYLE = [
  [BPMN_LAYERS.lanes, '#94a3b8', 0.25],
  [BPMN_LAYERS.flows, '#334155', 0.35],
  [BPMN_LAYERS.tasks, '#1d4ed8', 0.4],
  [BPMN_LAYERS.events, '#047857', 0.4],
  [BPMN_LAYERS.gateways, '#b45309', 0.4],
  [BPMN_LAYERS.text, '#0f172a', 0.18],
] as const;

const WHITE = '#ffffff';
const END_COLOR = '#b91c1c';

function createDocument(): CadDocument {
  const doc = new CadDocument({ settings: { coordinateSystem: 'screen', scale: '1:1', padding: 8 } });
  for (const [name, color, lineWeight] of LAYER_STYLE) doc.layers.create(name, { color, lineWeight });
  doc.textStyles.create(BPMN_TEXT_STYLE, { height: 2.5, lineHeight: 1.6 });
  return doc;
}

function createWrap(doc: CadDocument): (value: string, maxWidth: number) => TextBlock {
  const style = doc.textStyles.require(BPMN_TEXT_STYLE);
  const measure = (value: string): { width: number; height: number } => measureText(value, style, doc.fonts, { includeDescenders: true });
  return (value, maxWidth) => {
    const lines: string[] = [];
    for (const word of value.split(/\s+/).filter((w) => w !== '')) {
      const last = lines[lines.length - 1];
      if (last !== undefined && measure(`${last} ${word}`).width <= maxWidth) lines[lines.length - 1] = `${last} ${word}`;
      else lines.push(word);
    }
    const wrapped = lines.join('\n');
    if (wrapped === '') return { text: '', width: 0, height: 0 };
    const { width, height } = measure(wrapped);
    return { text: wrapped, width, height };
  };
}

function eventIcon(kind: BpmnNodeKind, x: number, y: number, p: EntityPropsInit): Entity[] {
  if (kind === 'timer') return [circle([x, y], 2.8, p), polyline([[x, y - 2], [x, y], [x + 1.5, y]], p)];
  if (kind === 'message') return [rect(x - 2.6, y - 1.8, 5.2, 3.6, p), polyline([[x - 2.6, y - 1.8], [x, y + 0.4], [x + 2.6, y - 1.8]], p)];
  return [];
}

function gatewayIcon(kind: BpmnNodeKind, x: number, y: number, props: EntityPropsInit): Entity[] {
  const p = { ...props, lineWeight: 0.8 };
  if (kind === 'xor') return [line([x - 2, y - 2], [x + 2, y + 2], p), line([x - 2, y + 2], [x + 2, y - 2], p)];
  if (kind === 'and') return [line([x - 3, y], [x + 3, y], p), line([x, y - 3], [x, y + 3], p)];
  return [circle([x, y], 2.8, p)];
}

/** Значок в левом верхнем углу задачи: человек или шестерёнка. */
function taskIcon(kind: BpmnNodeKind, x: number, y: number, props: EntityPropsInit): Entity[] {
  const p = { ...props, lineWeight: 0.25 };
  if (kind === 'user') return [circle([x, y - 0.9], 0.9, p), polyline([[x - 1.7, y + 1.8], [x - 1.7, y + 1.4], [x - 0.8, y + 0.4], [x + 0.8, y + 0.4], [x + 1.7, y + 1.4], [x + 1.7, y + 1.8]], { ...p, closed: true })];
  const teeth = Array.from({ length: 8 }, (_, i) => {
    const [c, s] = [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)];
    return line([x + 1.3 * c, y + 1.3 * s], [x + 1.9 * c, y + 1.9 * s], p);
  });
  return [circle([x, y], 1.3, p), circle([x, y], 0.5, p), ...teeth];
}

/** Все части элемента, включая подпись, получают его `id`: нажатие в любом месте выбирает элемент. */
function drawNode(n: NodeLayout): Entity[] {
  const { kind, id, ref } = n.node;
  const [x, y] = n.center;
  const label = { id, layer: BPMN_LAYERS.text, style: BPMN_TEXT_STYLE };
  const box = outerLabelBox(n);
  const caption = box ? [mtext([x, box.minY], n.label.text, { ...label, anchor: 'top-center' })] : [];

  if (isEvent(kind)) {
    const r = n.width / 2;
    const p = { id, layer: BPMN_LAYERS.events, ...(kind === 'end' ? { color: END_COLOR, lineWeight: 0.9 } : {}) };
    const ring = kind === 'timer' || kind === 'message' ? [circle([x, y], r - 0.9, p)] : [];
    return [circle([x, y], r, { ...p, fill: WHITE }), ...ring, ...eventIcon(kind, x, y, p), ...caption];
  }
  if (isGateway(kind)) {
    const r = n.width / 2;
    const p = { id, layer: BPMN_LAYERS.gateways };
    return [polygon([[x, y - r], [x + r, y], [x, y + r], [x - r, y]], { ...p, fill: WHITE }), ...gatewayIcon(kind, x, y, p), ...caption];
  }
  const [left, top, bottom] = [x - n.width / 2, y - n.height / 2, y + n.height / 2];
  const p = { id, layer: BPMN_LAYERS.tasks };
  const out: Entity[] = [rect(left, top, n.width, n.height, { ...p, cornerRadius: 2.5, fill: WHITE })];
  if (hasIcon(kind)) out.push(...taskIcon(kind, left + 3.6, top + 3.6, p));
  if (kind === 'sub') out.push(rect(x - 1.7, bottom - 4, 3.4, 3.4, p), line([x - 1, bottom - 2.3], [x + 1, bottom - 2.3], p), line([x, bottom - 3.3], [x, bottom - 1.3], p));
  if (ref !== null) out.push(text([left + n.width - 2.2, top + 2], ref, { ...label, layer: BPMN_LAYERS.tasks, height: 1.9, anchor: 'top-right' }));
  if (n.label.text !== '') out.push(mtext([x, y], n.label.text, { ...label, anchor: 'middle-center' }));
  return out;
}

function drawFlow(f: FlowLayout): Entity[] {
  const id = `${f.flow.from}->${f.flow.to}`;
  const p = { id, layer: BPMN_LAYERS.flows };
  const [ax, ay] = f.points[f.points.length - 2]!;
  const [bx, by] = f.points[f.points.length - 1]!;
  const [dx, dy] = [Math.sign(bx - ax), Math.sign(by - ay)];
  const head = polygon([[bx, by], [bx - 3 * dx - 1.2 * dy, by - 3 * dy - 1.2 * dx], [bx - 3 * dx + 1.2 * dy, by - 3 * dy + 1.2 * dx]], { ...p, fill: 'solid', lineWeight: 0.1 });
  const out: Entity[] = [polyline(f.points, p), head];
  if (f.label) out.push(mtext([f.label.box.minX, f.label.box.minY], f.label.text, { id, layer: BPMN_LAYERS.text, style: BPMN_TEXT_STYLE, anchor: 'top-left' }));
  return out;
}

function drawFrame(process: BpmnProcess, layout: BpmnLayout, wrap: (value: string, maxWidth: number) => TextBlock): Entity[] {
  if (process.name === '' && process.lanes.length === 0) return [];
  const p = { layer: BPMN_LAYERS.lanes };
  const out: Entity[] = [rect(0, 0, layout.width, layout.height, p)];
  const title = (value: string, x: number, y: number, room: number, id: string | null): void => {
    const block = wrap(value, room);
    if (block.text !== '') out.push(mtext([x, y], block.text, { id, layer: BPMN_LAYERS.text, style: BPMN_TEXT_STYLE, rotationDeg: 90, anchor: 'middle-center' }));
  };
  let x = 0;
  if (process.name !== '') {
    title(process.name, POOL_HEADER / 2, layout.height / 2, layout.height - 4, null);
    x = POOL_HEADER;
    out.push(line([x, 0], [x, layout.height], p));
  }
  if (layout.lanes.length > 0) out.push(line([x + LANE_HEADER, 0], [x + LANE_HEADER, layout.height], p));
  layout.lanes.forEach((l, i) => {
    if (i > 0) out.push(line([x, l.y], [layout.width, l.y], p));
    title(l.lane.name, x + LANE_HEADER / 2, l.y + l.height / 2, l.height - 4, l.lane.id);
  });
  return out;
}

/** Собирает схему из текста или готовой модели: расставляет элементы, прокладывает стрелки, рисует. */
export function buildBpmn(source: string | BpmnProcess): BpmnDiagram {
  const process = typeof source === 'string' ? parseBpmn(source) : validateBpmn(source);
  const document = createDocument();
  const wrap = createWrap(document);
  const layout = layoutBpmn(process, wrap);
  document.addSheet(process.name === '' ? 'BPMN' : process.name, [
    ...drawFrame(process, layout, wrap),
    ...layout.flows.flatMap(drawFlow),
    ...layout.nodes.flatMap(drawNode),
  ]);
  return { process, layout, document };
}

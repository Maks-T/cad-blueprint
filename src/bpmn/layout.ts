import { OrthogonalRouter, segmentHitsBox } from './route';
import type { Box, XY } from './route';
import type { BpmnFlow, BpmnLane, BpmnNode, BpmnNodeKind, BpmnProcess } from './types';

export interface TextBlock {
  readonly text: string;
  readonly width: number;
  readonly height: number;
}

/** Переносит текст по словам в заданную ширину и измеряет его, мм. */
export type TextWrap = (text: string, maxWidth: number) => TextBlock;

export interface NodeLayout {
  readonly node: BpmnNode;
  readonly center: XY;
  readonly width: number;
  readonly height: number;
  readonly label: TextBlock;
}

export interface FlowLayout {
  readonly flow: BpmnFlow;
  /** Ломаная от границы до границы фигур. */
  readonly points: readonly XY[];
  readonly label: (TextBlock & { readonly box: Box }) | null;
}

export interface LaneLayout {
  readonly lane: BpmnLane;
  readonly y: number;
  readonly height: number;
}

export interface BpmnLayout {
  readonly width: number;
  readonly height: number;
  readonly lanes: readonly LaneLayout[];
  readonly nodes: readonly NodeLayout[];
  readonly flows: readonly FlowLayout[];
}

export const POOL_HEADER = 9;
export const LANE_HEADER = 9;
/** Расстояние от события до подписи под ним и от развилки до подписи над ней. */
export const LABEL_GAP = 1.6;

const TASK_WIDTH = 42;
const TASK_HEIGHT = 20;
const TASK_PADDING = 3;
/** Место под значок в левом верхнем углу задачи. */
const ICON_ROW = 5;
const EVENT_SIZE = 11;
const GATEWAY_SIZE = 15;
const OUTER_LABEL_WIDTH = 32;
const FLOW_LABEL_WIDTH = 30;
const ROW_GAP = 12;
const LANE_PADDING = 9;
const COLUMN_GAP = 20;
/** Отступ коридоров от фигур: должен вмещать наконечник стрелки. */
const COLUMN_TRACK_MARGIN = 6;

const EVENTS: readonly BpmnNodeKind[] = ['start', 'end', 'timer', 'message'];
const GATEWAYS: readonly BpmnNodeKind[] = ['xor', 'and', 'or'];
export const isEvent = (kind: BpmnNodeKind): boolean => EVENTS.includes(kind);
export const isGateway = (kind: BpmnNodeKind): boolean => GATEWAYS.includes(kind);
export const hasIcon = (kind: BpmnNodeKind): boolean => kind === 'user' || kind === 'service';

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i);
const cumulative = (sizes: readonly number[], offset: number): number[] => {
  let at = offset;
  return sizes.map((s) => (at += s) - s);
};

/** Стрелки, замыкающие цикл (обход в глубину в порядке объявления): в расчёте колонок не участвуют. */
function findBackFlows(process: BpmnProcess, outgoing: ReadonlyMap<string, readonly BpmnFlow[]>): Set<BpmnFlow> {
  const back = new Set<BpmnFlow>();
  const state = new Map<string, 'open' | 'done'>();
  const visit = (id: string): void => {
    state.set(id, 'open');
    for (const flow of outgoing.get(id) ?? []) {
      const s = state.get(flow.to);
      if (s === 'open') back.add(flow);
      else if (s === undefined) visit(flow.to);
    }
    state.set(id, 'done');
  };
  const incoming = new Set(process.flows.map((f) => f.to));
  for (const n of process.nodes) if (!incoming.has(n.id) && !state.has(n.id)) visit(n.id);
  for (const n of process.nodes) if (!state.has(n.id)) visit(n.id);
  return back;
}

/** Колонка — длина самого длинного пути от начала без учёта возвратов. */
function assignColumns(process: BpmnProcess, forward: readonly BpmnFlow[]): Map<string, number> {
  const columns = new Map(process.nodes.map((n) => [n.id, 0]));
  for (let changed = true; changed; ) {
    changed = false;
    for (const f of forward) {
      const next = (columns.get(f.from) ?? 0) + 1;
      if (next > (columns.get(f.to) ?? 0)) {
        columns.set(f.to, next);
        changed = true;
      }
    }
  }
  return columns;
}

/** Ряд внутри дорожки: по возможности тот же, что у предыдущего шага, чтобы основной путь шёл по прямой. */
function assignRows(process: BpmnProcess, columns: ReadonlyMap<string, number>, forward: readonly BpmnFlow[]): { rows: Map<string, number>; counts: Map<string | null, number> } {
  const rows = new Map<string, number>();
  const counts = new Map<string | null, number>();
  const taken = new Set<string>();
  const byId = new Map(process.nodes.map((n) => [n.id, n]));
  const ordered = [...process.nodes].sort((a, b) => (columns.get(a.id) ?? 0) - (columns.get(b.id) ?? 0));
  for (const node of ordered) {
    const column = columns.get(node.id) ?? 0;
    const source = forward.find((f) => f.to === node.id && byId.get(f.from)?.lane === node.lane);
    const wanted = source ? (rows.get(source.from) ?? 0) : 0;
    const free = range(process.nodes.length + wanted + 1).filter((r) => !taken.has(`${node.lane}/${column}/${r}`));
    const row = free.reduce((best, r) => (Math.abs(r - wanted) < Math.abs(best - wanted) ? r : best));
    taken.add(`${node.lane}/${column}/${row}`);
    rows.set(node.id, row);
    counts.set(node.lane, Math.max(counts.get(node.lane) ?? 1, row + 1));
  }
  return { rows, counts };
}

function measureNode(node: BpmnNode, wrap: TextWrap): Omit<NodeLayout, 'center'> {
  if (isEvent(node.kind)) return { node, width: EVENT_SIZE, height: EVENT_SIZE, label: wrap(node.name, OUTER_LABEL_WIDTH) };
  if (isGateway(node.kind)) return { node, width: GATEWAY_SIZE, height: GATEWAY_SIZE, label: wrap(node.name, OUTER_LABEL_WIDTH) };
  const label = wrap(node.name, TASK_WIDTH - 2 * TASK_PADDING);
  const extra = hasIcon(node.kind) || node.kind === 'sub' || node.ref !== null ? 2 * ICON_ROW : 0;
  return { node, width: Math.max(TASK_WIDTH, label.width + 2 * TASK_PADDING), height: Math.max(TASK_HEIGHT, label.height + 2 * TASK_PADDING + extra), label };
}

function symbolBox(n: NodeLayout): Box {
  const [x, y] = n.center;
  return { minX: x - n.width / 2, minY: y - n.height / 2, maxX: x + n.width / 2, maxY: y + n.height / 2 };
}

/** Подпись вне фигуры: под событием, над развилкой. */
export function outerLabelBox(n: NodeLayout): Box | null {
  if (n.label.text === '' || !(isEvent(n.node.kind) || isGateway(n.node.kind))) return null;
  const [x, y] = n.center;
  const top = isEvent(n.node.kind) ? y + n.height / 2 + LABEL_GAP : y - n.height / 2 - LABEL_GAP - n.label.height;
  return { minX: x - n.label.width / 2, minY: top, maxX: x + n.label.width / 2, maxY: top + n.label.height };
}

const pad = (b: Box, d: number): Box => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d });
const overlaps = (a: Box, b: Box): boolean => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;

/** Коридоры для стрелок внутри промежутка: примерно через `step` мм, не ближе `margin` к краям. */
function tracks(from: number, size: number, margin: number, step: number): number[] {
  const free = size - 2 * margin;
  const n = Math.max(1, Math.floor(free / step));
  return range(n + 1).map((i) => from + margin + (free * i) / n);
}

/** Обрезает ломаную «центр → центр» по границам фигур. Крайние отрезки ортогональны, фигуры симметричны. */
function trim(points: readonly XY[], from: NodeLayout, to: NodeLayout): XY[] {
  const cut = (n: NodeLayout, next: XY): XY => {
    const [x, y] = n.center;
    return next[1] === y ? [x + (Math.sign(next[0] - x) * n.width) / 2, y] : [x, y + (Math.sign(next[1] - y) * n.height) / 2];
  };
  const out = [...points];
  out[0] = cut(from, points[1]!);
  out[out.length - 1] = cut(to, points[points.length - 2]!);
  return out;
}

/** Места для подписи стрелки: сначала у выхода из фигуры, затем дальше по ходу. */
function labelCandidates(points: readonly XY[], label: TextBlock): Box[] {
  const { width: w, height: h } = label;
  const boxes: Box[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const [ax, ay] = points[i - 1]!;
    const [bx, by] = points[i]!;
    const at = (minX: number, minY: number): void => void boxes.push({ minX, minY, maxX: minX + w, maxY: minY + h });
    if (ay === by) {
      if (Math.abs(bx - ax) < w + 2) continue;
      const dir = Math.sign(bx - ax);
      for (const x of [dir > 0 ? ax + 1.5 : ax - 1.5 - w, (ax + bx - w) / 2]) {
        at(x, ay - 1.2 - h);
        at(x, ay + 1.2);
      }
    } else {
      if (Math.abs(by - ay) < h + 2) continue;
      for (const y of [by > ay ? ay + 1.5 : ay - 1.5 - h, (ay + by - h) / 2]) {
        at(ax + 1.5, y);
        at(ax - 1.5 - w, y);
      }
    }
  }
  return boxes;
}

/** Расставляет процесс слева направо, дорожки — сверху вниз. Все величины в мм, Y вниз. */
export function layoutBpmn(process: BpmnProcess, wrap: TextWrap): BpmnLayout {
  const outgoing = new Map<string, BpmnFlow[]>();
  for (const f of process.flows) outgoing.set(f.from, [...(outgoing.get(f.from) ?? []), f]);
  const back = findBackFlows(process, outgoing);
  const forward = process.flows.filter((f) => !back.has(f));
  const columns = assignColumns(process, forward);
  const { rows, counts } = assignRows(process, columns, forward);
  const measured = process.nodes.map((n) => measureNode(n, wrap));
  const flowLabels = new Map(process.flows.map((f) => [f, wrap(f.name, FLOW_LABEL_WIDTH)]));

  // --- колонки: ширина по фигурам и подписям, промежуток — ещё и по подписям выходящих стрелок
  const columnCount = Math.max(0, ...columns.values()) + 1;
  const columnWidths = range(columnCount).map(() => EVENT_SIZE);
  const gaps = range(columnCount + 1).map(() => COLUMN_GAP);
  for (const m of measured) {
    const c = columns.get(m.node.id) ?? 0;
    const outer = isEvent(m.node.kind) || isGateway(m.node.kind) ? m.label.width : 0;
    columnWidths[c] = Math.max(columnWidths[c]!, m.width, outer);
  }
  for (const f of process.flows) {
    const c = (columns.get(f.from) ?? 0) + 1;
    gaps[c] = Math.max(gaps[c]!, flowLabels.get(f)!.width + 2 * COLUMN_TRACK_MARGIN);
  }
  const left = (process.name === '' ? 0 : POOL_HEADER) + (process.lanes.length > 0 ? LANE_HEADER : 0);
  const columnStarts = cumulative(range(columnCount).map((c) => gaps[c]! + columnWidths[c]!), left).map((x, c) => x + gaps[c]!);
  const width = columnStarts[columnCount - 1]! + columnWidths[columnCount - 1]! + gaps[columnCount]!;
  const xs = [
    ...columnStarts.map((x, c) => x + columnWidths[c]! / 2),
    ...columnStarts.flatMap((x, c) => tracks(x - gaps[c]!, gaps[c]!, COLUMN_TRACK_MARGIN, 4)),
    ...tracks(width - gaps[columnCount]!, gaps[columnCount]!, COLUMN_TRACK_MARGIN, 4),
  ].sort((a, b) => a - b);

  // --- ряды внутри дорожек
  const laneIds: (string | null)[] = process.lanes.length > 0 ? process.lanes.map((l) => l.id) : [null];
  const rowCenters = new Map<string, number>();
  const ys: number[] = [];
  const lanes: LaneLayout[] = [];
  let y = 0;
  laneIds.forEach((id, i) => {
    const top = y;
    ys.push(...tracks(y, LANE_PADDING, 2.5, 3));
    y += LANE_PADDING;
    for (const row of range(counts.get(id) ?? 1)) {
      if (row > 0) {
        ys.push(...tracks(y, ROW_GAP, 3, 3));
        y += ROW_GAP;
      }
      const inRow = measured.filter((m) => m.node.lane === id && rows.get(m.node.id) === row);
      const label = (m: (typeof measured)[number]): number => (m.label.text === '' ? 0 : m.label.height + LABEL_GAP);
      const up = Math.max(EVENT_SIZE / 2, ...inRow.map((m) => m.height / 2 + (isGateway(m.node.kind) ? label(m) : 0)));
      const down = Math.max(EVENT_SIZE / 2, ...inRow.map((m) => m.height / 2 + (isEvent(m.node.kind) ? label(m) : 0)));
      rowCenters.set(`${id}/${row}`, y + up);
      ys.push(y + up);
      y += up + down;
    }
    ys.push(...tracks(y, LANE_PADDING, 2.5, 3));
    y += LANE_PADDING;
    const lane = process.lanes[i];
    if (!lane) return;
    // короткая дорожка дорастает до длины своего названия, написанного вдоль неё
    y = Math.max(y, top + Math.min(wrap(lane.name, Infinity).width, 40) + 4);
    lanes.push({ lane, y: top, height: y - top });
  });

  const nodes = measured.map((m): NodeLayout => {
    const c = columns.get(m.node.id) ?? 0;
    return { ...m, center: [columnStarts[c]! + columnWidths[c]! / 2, rowCenters.get(`${m.node.lane}/${rows.get(m.node.id)}`)!] };
  });

  // --- стрелки: сначала короткие вперёд, возвраты — последними
  const byId = new Map(nodes.map((n) => [n.node.id, n]));
  const outer = nodes.flatMap((n) => outerLabelBox(n) ?? []);
  const router = new OrthogonalRouter(xs, ys);
  const span = (f: BpmnFlow): number => (columns.get(f.to) ?? 0) - (columns.get(f.from) ?? 0) + (back.has(f) ? 1000 : 0);
  const routes = new Map<BpmnFlow, XY[]>();
  for (const f of [...process.flows].sort((a, b) => span(a) - span(b))) {
    const [from, to] = [byId.get(f.from)!, byId.get(f.to)!];
    const obstacles = [...nodes.filter((n) => n !== from && n !== to).map(symbolBox), ...outer];
    routes.set(f, trim(router.route({ to: f.to, start: from.center, end: to.center, obstacles }), from, to));
  }

  const occupied = [...nodes.map(symbolBox), ...outer].map((b) => pad(b, 0.5));
  // подпись не должна ложиться на границу дорожек
  for (const l of lanes) occupied.push({ minX: left, maxX: width, minY: l.y - 0.4, maxY: l.y + 0.4 });
  const flows = process.flows.map((flow): FlowLayout => {
    const points = routes.get(flow)!;
    const text = flowLabels.get(flow)!;
    if (text.text === '') return { flow, points, label: null };
    const conflicts = (b: Box): number => {
      let n = occupied.filter((o) => overlaps(b, o)).length * 3;
      for (const route of routes.values()) for (let i = 1; i < route.length; i += 1) if (segmentHitsBox(route[i - 1]!, route[i]!, b)) n += 1;
      return n;
    };
    const [px, py] = points[0]!;
    let best: Box = { minX: px + 1.5, minY: py - 1.2 - text.height, maxX: px + 1.5 + text.width, maxY: py - 1.2 };
    let score = Infinity;
    for (const box of labelCandidates(points, text)) {
      const s = conflicts(box);
      if (s < score) [best, score] = [box, s];
      if (s === 0) break;
    }
    occupied.push(pad(best, 0.5));
    return { flow, points, label: { ...text, box: best } };
  });

  return { width, height: y, lanes, nodes, flows };
}

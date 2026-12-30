import { BPMN_NODE_KINDS, BpmnError } from './types';
import type { BpmnFlow, BpmnLane, BpmnNode, BpmnNodeKind, BpmnProcess } from './types';

const ID = '[\\p{L}\\p{N}_]+';
const ID_RE = new RegExp(`^${ID}$`, 'u');
const PROCESS_RE = /^process\s+"([^"]*)"$/u;
const LANE_RE = new RegExp(`^lane\\s+(${ID})(?:\\s+"([^"]*)")?$`, 'u');
const NODE_RE = new RegExp(`^(${BPMN_NODE_KINDS.join('|')})\\s+(${ID})(?:\\s+"([^"]*)")?(?:\\s+@(\\S+))?$`, 'u');

/** Убирает комментарий `# …`, не трогая `#` внутри кавычек. */
function stripComment(line: string): string {
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === '#' && !quoted) return line.slice(0, i);
  }
  return line;
}

/**
 * Проверяет процесс: уникальность имён, ссылки, правила событий.
 * `where` подставляет место ошибки (номер строки при разборе текста).
 */
export function validateBpmn(
  process: BpmnProcess,
  where: (item: BpmnLane | BpmnNode | BpmnFlow) => string = (i) => ('from' in i ? `flow ${i.from} -> ${i.to}` : i.id),
): BpmnProcess {
  const lanes = new Set<string>();
  for (const lane of process.lanes) {
    if (!ID_RE.test(lane.id)) throw new BpmnError(where(lane), `invalid lane id "${lane.id}"`);
    if (lanes.has(lane.id)) throw new BpmnError(where(lane), `lane "${lane.id}" is declared twice`);
    lanes.add(lane.id);
  }
  const nodes = new Map<string, BpmnNode>();
  for (const node of process.nodes) {
    if (!ID_RE.test(node.id)) throw new BpmnError(where(node), `invalid element id "${node.id}"`);
    if (!BPMN_NODE_KINDS.includes(node.kind)) throw new BpmnError(where(node), `unknown element kind "${String(node.kind)}"`);
    if (nodes.has(node.id)) throw new BpmnError(where(node), `element "${node.id}" is declared twice`);
    if (node.lane === null && lanes.size > 0) throw new BpmnError(where(node), `element "${node.id}" must be inside a lane`);
    if (node.lane !== null && !lanes.has(node.lane)) throw new BpmnError(where(node), `unknown lane "${node.lane}"`);
    nodes.set(node.id, node);
  }
  for (const flow of process.flows) {
    const from = nodes.get(flow.from);
    const to = nodes.get(flow.to);
    if (!from || !to) throw new BpmnError(where(flow), `unknown element "${from ? flow.to : flow.from}"`);
    if (from === to) throw new BpmnError(where(flow), `"${from.id}" cannot flow into itself`);
    if (from.kind === 'end') throw new BpmnError(where(flow), `end event "${from.id}" cannot have an outgoing flow`);
    if (to.kind === 'start') throw new BpmnError(where(flow), `start event "${to.id}" cannot have an incoming flow`);
  }
  return process;
}

/**
 * Разбирает текст процесса:
 *
 *     process "Продажа"
 *     lane cashier "Кассир"
 *       start s "Покупатель на кассе"
 *       user scan "Сканировать товар" @102
 *       xor paid "Оплата прошла?"
 *     s -> scan -> paid
 *     paid -> scan : нет
 *
 * Отступы не важны. Элемент относится к последней объявленной дорожке, стрелки можно писать в любом месте.
 */
export function parseBpmn(source: string): BpmnProcess {
  let name = '';
  let lane: string | null = null;
  const lanes: BpmnLane[] = [];
  const nodes: BpmnNode[] = [];
  const flows: BpmnFlow[] = [];
  const places = new Map<object, string>();

  source.split(/\r?\n/).forEach((raw, i) => {
    const at = `line ${i + 1}`;
    const text = stripComment(raw).trim();
    if (text === '') return;

    const node = NODE_RE.exec(text);
    if (node) {
      const item: BpmnNode = { id: node[2] ?? '', kind: node[1] as BpmnNodeKind, name: node[3] ?? '', lane, ref: node[4] ?? null };
      nodes.push(item);
      places.set(item, at);
      return;
    }
    const laneMatch = LANE_RE.exec(text);
    if (laneMatch) {
      const id = laneMatch[1] ?? '';
      const item: BpmnLane = { id, name: laneMatch[2] ?? id };
      lanes.push(item);
      places.set(item, at);
      lane = id;
      return;
    }
    const title = PROCESS_RE.exec(text);
    if (title) {
      name = title[1] ?? '';
      return;
    }
    if (text.includes('->')) {
      const colon = text.indexOf(':');
      const ids = (colon < 0 ? text : text.slice(0, colon)).split('->').map((s) => s.trim());
      const label = colon < 0 ? '' : text.slice(colon + 1).trim();
      const bad = ids.find((id) => !ID_RE.test(id));
      if (bad !== undefined) throw new BpmnError(at, bad === '' ? 'an element id is missing next to "->"' : `invalid element id "${bad}"`);
      if (label !== '' && ids.length > 2) throw new BpmnError(at, 'a label needs a single arrow: write "a -> b : label"');
      for (let k = 1; k < ids.length; k += 1) {
        const item: BpmnFlow = { from: ids[k - 1] ?? '', to: ids[k] ?? '', name: label };
        flows.push(item);
        places.set(item, at);
      }
      return;
    }
    throw new BpmnError(at, `cannot understand "${text}"`);
  });

  return validateBpmn({ name, lanes, nodes, flows }, (item) => places.get(item) ?? 'process');
}

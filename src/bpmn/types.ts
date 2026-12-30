import { CadError } from '../errors';

/** Ошибка описания процесса. Для текста `field` — номер строки (`line 5`), для модели — элемент. */
export class BpmnError extends CadError {
  constructor(field: string, message: string) {
    super(field, message);
    this.name = 'BpmnError';
  }
}

/** Виды элементов BPMN 2.0, которые понимает язык. Имена совпадают с ключевыми словами текста. */
export const BPMN_NODE_KINDS = Object.freeze([
  'start', // начальное событие
  'end', // конечное событие
  'timer', // промежуточное событие «ожидание»
  'message', // промежуточное событие «сообщение»
  'task', // задача без уточнения
  'user', // задача человека
  'service', // задача системы
  'sub', // свёрнутый подпроцесс
  'xor', // развилка: ровно одна ветка
  'and', // параллельные ветки
  'or', // одна или несколько веток
] as const);

export type BpmnNodeKind = (typeof BPMN_NODE_KINDS)[number];

export interface BpmnLane {
  readonly id: string;
  readonly name: string;
}

export interface BpmnNode {
  readonly id: string;
  readonly kind: BpmnNodeKind;
  readonly name: string;
  /** Дорожка; `null` — процесс без дорожек. */
  readonly lane: string | null;
  /** Произвольная внешняя ссылка (`@102` в тексте): номер экрана, ключ задачи и т. п. */
  readonly ref: string | null;
}

export interface BpmnFlow {
  readonly from: string;
  readonly to: string;
  readonly name: string;
}

/** Процесс — обычные данные без координат: можно хранить в БД и собирать без текста. */
export interface BpmnProcess {
  readonly name: string;
  readonly lanes: readonly BpmnLane[];
  readonly nodes: readonly BpmnNode[];
  readonly flows: readonly BpmnFlow[];
}

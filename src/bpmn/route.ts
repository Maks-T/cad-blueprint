export interface Box {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export type XY = readonly [number, number];

export interface RouteRequest {
  readonly to: string;
  /** Центры фигур; обязаны лежать на линиях сетки. */
  readonly start: XY;
  readonly end: XY;
  /** Всё, что нельзя пересекать (без самих фигур начала и конца). */
  readonly obstacles: readonly Box[];
}

const BEND = 12;
const CROSSING = 6;
const BACKWARD_PORT = 15;

// вправо, вниз, влево, вверх
const DX = [1, 0, -1, 0] as const;
const DY = [0, 1, 0, -1] as const;

export function segmentHitsBox(a: XY, b: XY, box: Box): boolean {
  return Math.max(a[0], b[0]) > box.minX && Math.min(a[0], b[0]) < box.maxX && Math.max(a[1], b[1]) > box.minY && Math.min(a[1], b[1]) < box.maxY;
}

/** Двоичная куча «меньший приоритет — первым». */
class Heap {
  private readonly items: { key: number; value: number }[] = [];

  push(key: number, value: number): void {
    const a = this.items;
    a.push({ key, value });
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]!.key <= a[i]!.key) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }

  pop(): number | undefined {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (top === undefined || last === undefined) return undefined;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l]!.key < a[m]!.key) m = l;
        if (r < a.length && a[r]!.key < a[m]!.key) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i]!, a[m]!];
        i = m;
      }
    }
    return top.value;
  }
}

/**
 * Ортогональная прокладка стрелок по сетке «линии × линии» (A*). Штрафует изгибы, пересечения и ход по чужой
 * стрелке; стрелки в одну и ту же фигуру могут сливаться. Помнит уже проложенные стрелки, поэтому порядок важен.
 */
export class OrthogonalRouter {
  private readonly segments = new Map<number, string[]>();
  private readonly visited = new Set<number>();

  constructor(
    private readonly xs: readonly number[],
    private readonly ys: readonly number[],
  ) {}

  route(request: RouteRequest): XY[] {
    const { xs, ys } = this;
    const w = xs.length;
    const [sx, sy] = [xs.indexOf(request.start[0]), ys.indexOf(request.start[1])];
    const [tx, ty] = [xs.indexOf(request.end[0]), ys.indexOf(request.end[1])];
    const size = w * ys.length * 4;
    const cost = new Float64Array(size).fill(Infinity);
    const previous = new Int32Array(size).fill(-1);
    const heap = new Heap();
    const start = sy * w + sx;
    const target = ty * w + tx;
    const rest = (x: number, y: number): number => Math.abs(xs[x]! - xs[tx]!) + Math.abs(ys[y]! - ys[ty]!);

    const relax = (cell: number, state: number, dir: number, base: number): void => {
      const x = (cell % w) + DX[dir]!;
      const y = Math.floor(cell / w) + DY[dir]!;
      if (x < 0 || y < 0 || x >= w || y >= ys.length) return;
      const a: XY = [xs[cell % w]!, ys[Math.floor(cell / w)]!];
      const b: XY = [xs[x]!, ys[y]!];
      if (request.obstacles.some((o) => segmentHitsBox(a, b, o))) return;
      const next = y * w + x;
      const length = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
      let g = base + length;
      for (const used of this.segments.get(this.key(cell, next)) ?? []) g += used === request.to ? length : length * 8 + 10;
      if (next === target) {
        if (dir === 2) g += BACKWARD_PORT;
      } else if (this.visited.has(next)) g += CROSSING;
      const nextState = next * 4 + dir;
      if (g >= cost[nextState]!) return;
      cost[nextState] = g;
      previous[nextState] = state;
      heap.push(g + rest(x, y), nextState);
    };

    for (let dir = 0; dir < 4; dir += 1) relax(start, -1, dir, dir === 2 ? BACKWARD_PORT : 0);
    const done = new Uint8Array(size);
    for (let state = heap.pop(); state !== undefined; state = heap.pop()) {
      if (done[state]) continue;
      done[state] = 1;
      const cell = state >> 2;
      if (cell === target) return this.commit(state, previous, start, request);
      const dir = state & 3;
      for (let d = 0; d < 4; d += 1) {
        if (d === (dir + 2) % 4) continue;
        relax(cell, state, d, cost[state]! + (d === dir ? 0 : BEND));
      }
    }
    // раскладка всегда оставляет свободные коридоры; прямая — страховка для чужих сеток
    return [request.start, request.end];
  }

  private key(a: number, b: number): number {
    return Math.min(a, b) * this.xs.length * this.ys.length + Math.max(a, b);
  }

  private commit(last: number, previous: Int32Array, start: number, request: RouteRequest): XY[] {
    const cells: number[] = [];
    for (let s = last; s >= 0; s = previous[s]!) cells.unshift(s >> 2);
    cells.unshift(start);
    const points: XY[] = [];
    cells.forEach((cell, i) => {
      if (i > 0) {
        const key = this.key(cells[i - 1]!, cell);
        this.segments.set(key, [...(this.segments.get(key) ?? []), request.to]);
        if (i < cells.length - 1) this.visited.add(cell);
      }
      const p: XY = [this.xs[cell % this.xs.length]!, this.ys[Math.floor(cell / this.xs.length)]!];
      const [a, b] = [points[points.length - 2], points[points.length - 1]];
      if (a && b && ((a[0] === b[0] && b[0] === p[0]) || (a[1] === b[1] && b[1] === p[1]))) points[points.length - 1] = p;
      else points.push(p);
    });
    return points;
  }
}

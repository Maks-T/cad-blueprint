import { viewportFactor, viewportMatrix } from '../blocks/viewport';
import { viewportContext } from '../document/context';
import type { RenderContext } from '../document/context';
import type { Entity } from '../entities/types';
import { IDENTITY, applyToPoint, multiply } from '../geometry/matrix';
import type { Matrix2D } from '../geometry/matrix';
import { arcEndpoints, arcSweepDeg, contourSegments, rectVertices } from '../primitives/outline';
import type { PrimitiveEntity } from '../primitives/types';
import type { PathVertex } from '../path-builder';
import { MAX_NESTING, walkEntities } from '../render/walk';
import type { Point2 } from '../settings';
import { fromAngleDeg } from '../geometry/vec';

export type SnapKind = 'endpoint' | 'midpoint' | 'center' | 'quadrant';

export interface SnapPoint {
  readonly point: Point2;
  readonly kind: SnapKind;
  /** Номер видового экрана в `SnapIndex.regions`; `null` — точка самого листа. */
  readonly region: number | null;
}

/** Видовой экран: внутри него расстояния считаются в его масштабе. */
export interface SnapRegion {
  /** Во сколько раз экран увеличивает свою модель на листе. */
  readonly scale: number;
}

export interface SnapIndex {
  readonly points: readonly SnapPoint[];
  readonly regions: readonly SnapRegion[];
}

export interface SnapOptions {
  /** Только видимые слои. По умолчанию `true`. */
  visibleOnly?: boolean;
  /** Предел числа точек: на огромных чертежах привязка не должна занимать всю память. По умолчанию 200 000. */
  maxPoints?: number;
}

const mid = (a: Point2, b: Point2): Point2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

type Add = (kind: SnapKind, p: Point2) => void;

function contourSnaps(vertices: readonly PathVertex[], closed: boolean, add: Add): void {
  const segments = contourSegments(vertices, closed);
  segments.forEach((s, i) => {
    if (i === 0) add('endpoint', s.from);
    if (!closed || i < segments.length - 1) add('endpoint', s.to);
    if (s.type === 'line') add('midpoint', mid(s.from, s.to));
    else add('center', s.center);
  });
}

function primitiveSnaps(e: PrimitiveEntity, add: Add): void {
  switch (e.type) {
    case 'point':
      add('endpoint', e.position);
      break;
    case 'line':
      add('endpoint', e.from);
      add('endpoint', e.to);
      add('midpoint', mid(e.from, e.to));
      break;
    case 'circle':
      add('center', e.center);
      for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]] as const) add('quadrant', [e.center[0] + dx * e.radius, e.center[1] + dy * e.radius]);
      break;
    case 'arc': {
      for (const p of arcEndpoints(e)) add('endpoint', p);
      add('center', e.center);
      const half = (arcSweepDeg(e) / 2) * (e.counterclockwise ? 1 : -1);
      const [c, s] = fromAngleDeg(e.startAngleDeg + half);
      add('midpoint', [e.center[0] + c * e.radius, e.center[1] + s * e.radius]);
      break;
    }
    case 'ellipse':
      add('center', e.center);
      break;
    case 'rect':
      contourSnaps(rectVertices(e), true, add);
      add('center', [e.x + e.width / 2, e.y + e.height / 2]);
      break;
    case 'polyline':
      contourSnaps(e.vertices, e.closed, add);
      for (const hole of e.holes) contourSnaps(hole, true, add);
      break;
    case 'spline':
    case 'bezier': {
      const pts = e.type === 'spline' ? e.controlPoints : e.points;
      const [first, last] = [pts[0], pts[pts.length - 1]];
      if (first) add('endpoint', first);
      if (last) add('endpoint', last);
      break;
    }
  }
}

/** Точки привязки листа в координатах модели: концы, середины, центры и четверти окружностей. */
export function collectSnapPoints(entities: readonly Entity[], ctx: RenderContext, options: SnapOptions = {}): SnapIndex {
  const limit = options.maxPoints ?? 200_000;
  const points: SnapPoint[] = [];
  const regions: SnapRegion[] = [];

  const collect = (
    list: readonly Entity[],
    context: RenderContext,
    place: (p: Point2) => Point2 | null,
    region: number | null,
    scale: number,
    inheritedLayer: string | null,
    depth: number,
  ): void => {
    if (depth > MAX_NESTING) return;
    walkEntities(
      list,
      context,
      {
        primitive: (e, _layer, s) => {
          primitiveSnaps(e, (kind, p) => {
            if (points.length >= limit) return;
            const placed = place(applyToPoint(s.matrix, p));
            if (placed) points.push({ point: placed, kind, region });
          });
        },
        viewport: (vp, _layer, s) => {
          const m: Matrix2D = multiply(s.matrix, viewportMatrix(vp, s.ctx.drawing));
          const own = scale * viewportFactor(vp, s.ctx.drawing);
          const clip = vp.clip;
          regions.push({ scale: own });
          collect(
            vp.entities,
            viewportContext(s.ctx, vp),
            (p) => (clip && (p[0] < clip.minX || p[0] > clip.maxX || p[1] < clip.minY || p[1] > clip.maxY) ? null : place(applyToPoint(m, p))),
            regions.length - 1,
            own,
            s.inheritedLayer,
            depth + 1,
          );
          return false;
        },
      },
      { visibleOnly: options.visibleOnly ?? true, matrix: IDENTITY, inheritedLayer },
    );
  };
  collect(entities, ctx, (p) => p, null, 1, null, 0);
  return { points, regions };
}

/** Важность при равной удалённости: конец линии нужнее её середины. */
const PRIORITY: Record<SnapKind, number> = { endpoint: 0, center: 1, midpoint: 2, quadrant: 3 };

/** Ближайшая точка привязки не дальше `radius` (в единицах модели) или `null`. */
export function findSnap(index: SnapIndex, at: Point2, radius: number): SnapPoint | null {
  let best: SnapPoint | null = null;
  let bestDistance = radius;
  for (const s of index.points) {
    const dx = s.point[0] - at[0];
    const dy = s.point[1] - at[1];
    if (Math.abs(dx) > radius || Math.abs(dy) > radius) continue;
    const d = Math.hypot(dx, dy);
    const closer = d < bestDistance - 1e-9;
    if (closer || (best ? Math.abs(d - bestDistance) <= 1e-9 && PRIORITY[s.kind] < PRIORITY[best.kind] : d <= radius)) {
      best = s;
      bestDistance = d;
    }
  }
  return best;
}

/**
 * Расстояние в единицах чертежа. Если обе точки лежат в одном видовом экране, результат пересчитывается
 * в его масштаб: узел 1:5 на листе 1:10 покажет настоящий размер, а не увеличенный.
 */
export function measureDistance(
  index: SnapIndex,
  from: Pick<SnapPoint, 'point' | 'region'>,
  to: Pick<SnapPoint, 'point' | 'region'>,
): { distance: number; dx: number; dy: number } {
  const scale = from.region !== null && from.region === to.region ? (index.regions[from.region]?.scale ?? 1) : 1;
  const dx = (to.point[0] - from.point[0]) / scale;
  const dy = (to.point[1] - from.point[1]) / scale;
  return { distance: Math.hypot(dx, dy), dx, dy };
}

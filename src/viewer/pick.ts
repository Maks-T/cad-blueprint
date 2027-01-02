import type { Entity } from '../entities/types';

/**
 * Оставляет только объекты с нужными `id`. Видовые экраны сохраняются как оболочка найденных внутри объектов,
 * чтобы те остались на своём месте и в своём масштабе.
 */
export function pickEntities(entities: readonly Entity[], ids: ReadonlySet<string>): Entity[] {
  const out: Entity[] = [];
  for (const e of entities) {
    if (e.id !== null && ids.has(e.id)) out.push(e);
    else if (e.type === 'viewport') {
      const inner = pickEntities(e.entities, ids);
      if (inner.length > 0) out.push({ ...e, entities: inner, title: null, frame: false });
    }
  }
  return out;
}

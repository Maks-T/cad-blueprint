// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CadDocument, circle, defineBlock, insert, line, packVcad, rect, stringifyDocument, viewport } from '../src';
import { CadViewer, CadViewerElement, defineCadViewer } from '../src/viewer';
import type { CadViewerEvent } from '../src/viewer';

defineCadViewer();

function makeDoc(): CadDocument {
  const doc = new CadDocument();
  doc.layers.create('Outline', { color: '#000000' });
  doc.blocks.add(defineBlock('Bolt', [circle([0, 0], 5)]));
  doc.addSheet('Plan', [
    rect(0, 0, 1000, 500, { layer: 'Outline', id: 'frame' }),
    line([10, 10], [60, 10], { id: 'step-1' }),
    insert('Bolt', [900, 400], { id: 'bolt' }),
    viewport([rect(0, 0, 10, 10, { id: 'detail' })], { position: [2000, 0] }),
  ]);
  doc.addSheet('Side', [line([0, 0], [1, 1], { id: 'other' })]);
  return doc;
}

function host(): HTMLElement {
  const el = document.createElement('div');
  document.body.append(el);
  return el;
}

const pointer = (type: string, x: number, y: number) => new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true });
const click = (stage: Element, x: number, y: number) => {
  stage.dispatchEvent(pointer('pointerdown', x, y));
  stage.dispatchEvent(pointer('pointerup', x, y));
};

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute('lang');
  vi.unstubAllGlobals();
});

describe('viewer 0.4', () => {
  it('zoomTo centers the entity, also inside a viewport; an unknown id changes nothing', () => {
    const v = new CadViewer(host(), makeDoc());
    expect(v.zoomTo('step-1')).toBe(true);
    expect(v.viewBox.x + v.viewBox.width / 2).toBeCloseTo(35);
    expect(v.viewBox.y + v.viewBox.height / 2).toBeCloseTo(-10);
    expect(v.viewBox.width).toBeLessThan(200);
    expect(v.zoomTo('detail')).toBe(true);
    expect(v.viewBox.x + v.viewBox.width / 2).toBeCloseTo(2005);
    const before = v.viewBox;
    expect(v.zoomTo('other')).toBe(false); // объект есть, но на другом листе
    expect(v.viewBox).toBe(before);
  });

  it('zoomTo respects maxZoom and keeps the entity in the center', () => {
    const v = new CadViewer(host(), makeDoc(), { maxZoom: 2 });
    v.zoomTo('detail');
    expect(v.zoom).toBeCloseTo(2);
    expect(v.viewBox.x + v.viewBox.width / 2).toBeCloseTo(2005);
  });

  it('highlights entities and block inserts, survives a new document, follows layer visibility', () => {
    const h = host();
    const v = new CadViewer(h, makeDoc());
    const shown = () => h.querySelectorAll('.cad-viewer-highlight svg').length;
    expect(v.highlight('bolt')).toBe(true);
    expect(h.querySelector('.cad-viewer-highlight')!.innerHTML).toContain('#f97316');
    v.setDocument(makeDoc(), { keepView: true });
    expect(shown()).toBe(1);
    expect(v.highlight('nope')).toBe(false);
    expect(shown()).toBe(0);
    v.highlight('frame');
    v.setLayerVisible('Outline', false);
    expect(h.querySelector('.cad-viewer-highlight')!.querySelectorAll('rect,path')).toHaveLength(0);
    v.highlight(null);
    expect(shown()).toBe(0);
  });

  it('dark theme recolors the screen but not the saved files', () => {
    const h = host();
    const v = new CadViewer(h, makeDoc(), { paper: '#ffffff' });
    const [svg, dxf] = [v.toSvgString(), v.toDxfString()];
    expect(h.querySelector('.cad-paper')).toBeTruthy();
    v.zoomIn();
    const zoom = v.zoom;
    v.setTheme('dark');
    expect(v.zoom).toBeCloseTo(zoom);
    expect(h.querySelector('.cad-paper')).toBeNull();
    expect(h.querySelector('.cad-viewer')!.children[1]!.innerHTML).toContain('stroke:#ffffff');
    expect(v.toSvgString()).toBe(svg);
    expect(v.toDxfString()).toBe(dxf);
  });

  it('plot style changes the screen and SVG, not DXF', () => {
    const v = new CadViewer(host(), makeDoc());
    const dxf = v.toDxfString();
    v.setPlotStyle({ 7: '#112233' });
    expect(v.toSvgString()).toContain('#112233');
    expect(v.toDxfString()).toBe(dxf);
  });

  it('measures between snapped points; Esc leaves the mode', () => {
    const h = host();
    const v = new CadViewer(h, makeDoc(), { locale: 'ru' });
    const events: CadViewerEvent[] = [];
    v.on((e) => events.push(e));
    v.zoomTo('step-1');
    v.startMeasure();
    const stage = h.querySelector('.cad-viewer')!.children[1]!;
    const k = v.viewBox.width / 800;
    const at = (x: number, y: number): [number, number] => [(x - v.viewBox.x) / k + 3, (-y - v.viewBox.y) / k + 3];
    click(stage, ...at(10, 10));
    click(stage, ...at(60, 10));
    const m = events.find((e) => e.type === 'measure');
    expect(m).toMatchObject({ from: [10, 10], to: [60, 10], distance: 50, units: 'mm' });
    expect(h.querySelector('.cad-viewer-measure text')!.textContent).toBe('50 мм');
    expect(events.some((e) => e.type === 'select')).toBe(false);
    stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(v.measuring).toBe(false);
    expect(h.querySelector('.cad-viewer-measure')!.children).toHaveLength(0);
  });

  it('speaks English by default, Russian by option or page language', () => {
    const title = (h: HTMLElement) => h.querySelector('button')!.title;
    const a = host();
    new CadViewer(a, makeDoc(), { toolbar: true });
    expect(title(a)).toBe('Fit to view');
    const b = host();
    new CadViewer(b, makeDoc(), { toolbar: true, locale: 'ru' });
    expect(title(b)).toBe('Вписать в окно');
    document.documentElement.lang = 'ru-RU';
    const c = host();
    new CadViewer(c, makeDoc(), { toolbar: true, messages: { fit: 'Всё' } });
    expect(title(c)).toBe('Всё');
  });

  it('full toolbar switches sheets and layers', () => {
    const h = host();
    const v = new CadViewer(h, makeDoc(), { toolbar: 'full' });
    const select = h.querySelector('select')!;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Plan', 'Side']);
    select.value = v.document.sheets[1]!.id;
    select.dispatchEvent(new Event('change'));
    expect(v.sheet).toBe(v.document.sheets[1]!.id);
    h.querySelector<HTMLButtonElement>('button[title="Layers"]')!.click();
    const boxes = [...h.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
    expect(boxes).toHaveLength(v.layers().length);
    boxes[1]!.click();
    expect(v.layers()[1]!.visible).toBe(false);
    v.showAllLayers();
    expect(boxes[1]!.checked).toBe(true);
  });

  it('fit leaves room for the full toolbar', () => {
    const v = new CadViewer(host(), makeDoc(), { toolbar: 'full' });
    const basic = new CadViewer(host(), makeDoc(), { toolbar: true });
    const top = (x: CadViewer) => (-500 - x.viewBox.y) / (x.viewBox.width / 800);
    expect(top(v)).toBeGreaterThanOrEqual(56);
    expect(v.zoom).toBeCloseTo(1);
    expect(basic.viewBox.width / 800).toBeCloseTo(basic.viewBox.height / 600);
    expect(v.viewBox.width / 800).toBeCloseTo(v.viewBox.height / 600);
  });

  it('falls back to the first sheet when the new document has no current one', () => {
    const v = new CadViewer(host(), makeDoc());
    v.setSheet('sheet-2');
    const next = new CadDocument();
    next.addSheet('Only', [line([0, 0], [1, 1])]);
    v.setDocument(next);
    expect(v.sheet).toBe('sheet-1');
  });

  it('moves the ready picture on large drawings and redraws after a pause', () => {
    vi.useFakeTimers();
    try {
      const doc = new CadDocument();
      doc.addSheet('A', Array.from({ length: 1200 }, (_, i) => line([i, 0], [i, 100])));
      const h = host();
      const v = new CadViewer(h, doc);
      const svg = h.querySelector('svg')!;
      const drawn = svg.getAttribute('viewBox');
      v.zoomIn();
      expect(svg.getAttribute('viewBox')).toBe(drawn);
      expect(svg.style.transform).toContain('scale(1.2');
      vi.advanceTimersByTime(200);
      expect(svg.getAttribute('viewBox')).not.toBe(drawn);
      expect(svg.style.transform).toBe('');
      v.zoomIn();
      v.destroy();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves nothing in the container when the drawing is damaged', () => {
    const h = host();
    const doc = makeDoc();
    doc.addSheet('Broken', [insert('Missing', [0, 0])], 'broken');
    expect(() => new CadViewer(h, doc, { sheet: 'broken' })).toThrow();
    expect(h.children).toHaveLength(0);
  });
});

describe('<cad-viewer>', () => {
  const make = (init?: (el: CadViewerElement) => void): CadViewerElement => {
    const el = document.createElement('cad-viewer');
    init?.(el);
    document.body.append(el);
    return el;
  };
  const state = (el: Element) => el.querySelector<HTMLElement>('[role=status]')!.dataset['state'];

  it('takes data as JSON, object, document or .vcad; shows empty and damaged states', () => {
    const el = make();
    expect(state(el)).toBe('empty');
    expect(el.querySelector('[role=status]')!.textContent).toBe('No drawing yet');
    for (const data of [stringifyDocument(makeDoc()), JSON.parse(stringifyDocument(makeDoc())), makeDoc(), packVcad(makeDoc())]) {
      el.data = data;
      expect(el.viewer!.document.sheets).toHaveLength(2);
      expect(state(el)).toBe('');
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const errors: unknown[] = [];
    el.addEventListener('cad-error', (e) => errors.push((e as CustomEvent).detail));
    el.data = '{broken';
    expect(state(el)).toBe('error');
    expect(el.viewer).toBeNull();
    expect(errors).toHaveLength(1);
    el.data = makeDoc();
    expect(state(el)).toBe('');
    el.data = null;
    expect(state(el)).toBe('empty');
    log.mockRestore();
  });

  it.each([
    ['plain', (json: string) => json],
    ['encoded twice, as Blade @json does with a string', (json: string) => JSON.stringify(json)],
  ])('reads the nested JSON script: %s', (_name, encode) => {
    const el = make((e) => {
      const script = document.createElement('script');
      script.type = 'application/json';
      script.textContent = encode(stringifyDocument(makeDoc()));
      e.setAttribute('toolbar', 'none');
      e.append(script);
    });
    expect(el.viewer!.document.sheets).toHaveLength(2);
    expect(el.querySelector('button')).toBeNull();
  });

  it('selects, zooms, reports clicks, syncs attributes', () => {
    const el = make((e) => {
      e.data = makeDoc();
      e.setAttribute('selected', 'step-1');
    });
    expect(el.querySelector('.cad-viewer-highlight svg')).toBeTruthy();
    expect(el.zoomTo('bolt')).toBe(true);
    expect(el.selected).toBe('bolt');
    expect(el.zoomTo('nope')).toBe(false);
    expect(el.selected).toBe('bolt');
    el.theme = 'dark';
    expect(el.viewer!.theme).toBe('dark');
    el.viewer!.setTheme('light');
    expect(el.getAttribute('theme')).toBe('light');
    el.sheet = 'sheet-2';
    expect(el.viewer!.sheet).toBe('sheet-2');
    const picked: unknown[] = [];
    document.body.addEventListener('cad-select', (e) => picked.push((e as CustomEvent).detail.type), { once: true });
    click(el.querySelector('.cad-viewer')!.children[1]!, 1, 1);
    expect(picked).toEqual(['select']);
  });

  it('keeps the drawing when moved in the page and cleans up when removed', () => {
    const el = make((e) => {
      e.data = makeDoc();
    });
    const other = host();
    other.append(el);
    expect(el.viewer!.document.sheets).toHaveLength(2);
    expect(el.querySelectorAll('.cad-viewer')).toHaveLength(1);
    el.remove();
    expect(el.viewer).toBeNull();
    expect(el.children).toHaveLength(0);
  });

  it('loads src, ignores a late answer after new data, reports HTTP errors', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    let answer: (r: unknown) => void = () => {};
    vi.stubGlobal('fetch', () => new Promise((r) => (answer = r)));
    const body = new TextEncoder().encode(stringifyDocument(makeDoc()));
    const ok = { ok: true, arrayBuffer: async () => body.buffer.slice(0, body.byteLength) };
    const el = make((e) => {
      e.src = '/a.json';
    });
    answer(ok);
    await vi.waitFor(() => expect(el.viewer).toBeTruthy());

    el.src = '/b.json';
    const next = new CadDocument();
    next.addSheet('Fresh', [line([0, 0], [1, 1])]);
    el.data = next;
    answer(ok);
    await new Promise((r) => setTimeout(r, 5));
    expect(el.viewer!.document.sheets).toHaveLength(1);

    el.src = '/c.json';
    answer({ ok: false, status: 404 });
    await vi.waitFor(() => expect(state(el)).toBe('error'));
    log.mockRestore();
  });

  it('fits the first real drawing after an empty sheet', () => {
    const blank = new CadDocument();
    blank.addSheet('Empty');
    const el = make((e) => {
      e.data = blank;
    });
    expect(state(el)).toBe('empty');
    el.data = makeDoc();
    expect(el.viewer!.zoom).toBeCloseTo(1);
    expect(state(el)).toBe('');
  });
});

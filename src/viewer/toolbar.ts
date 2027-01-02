import type { CadViewer } from './cad-viewer';

/** Кнопки панели. `sheets` появляется, только если листов больше одного. */
export type CadViewerTool = 'sheets' | 'fit' | 'zoom' | 'measure' | 'layers' | 'theme' | 'svg' | 'dxf';

const BASIC: readonly CadViewerTool[] = ['fit', 'zoom', 'svg', 'dxf'];
const FULL: readonly CadViewerTool[] = ['sheets', 'fit', 'zoom', 'measure', 'layers', 'theme', 'svg', 'dxf'];

export function resolveTools(option: boolean | 'full' | readonly CadViewerTool[] | undefined): readonly CadViewerTool[] {
  if (option === 'full') return FULL;
  if (Array.isArray(option)) return option as readonly CadViewerTool[];
  return option ? BASIC : [];
}

const CONTROL =
  'box-sizing:border-box;height:30px;min-width:30px;padding:0 8px;border:1px solid var(--cad-ui-border);border-radius:6px;background:var(--cad-ui-bg);color:var(--cad-ui-text);font:inherit;cursor:pointer';
const ICON = {
  measure: '<path d="M2 11 11 2l3 3-9 9zM5 8l1.5 1.5M7.5 5.5 9 7"/>',
  layers: '<path d="m8 2 6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3"/>',
  theme: '<path d="M8 2a6 6 0 1 0 0 12z" fill="currentColor"/><circle cx="8" cy="8" r="6"/>',
};

export function buildToolbar(viewer: CadViewer, tools: readonly CadViewerTool[]): HTMLElement {
  const d = viewer.container.ownerDocument;
  const t = viewer.messages;
  const root = d.createElement('div');
  root.className = 'cad-viewer-toolbar';
  root.style.cssText =
    'position:absolute;top:8px;right:8px;left:8px;display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px;font:12px/1 system-ui,sans-serif;z-index:2;pointer-events:none';

  const add = <T extends HTMLElement>(el: T): T => {
    el.style.pointerEvents = 'auto';
    root.append(el);
    return el;
  };
  const button = (content: string, title: string, fn: () => void): HTMLButtonElement => {
    const b = d.createElement('button');
    b.type = 'button';
    if (content.startsWith('<')) {
      b.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true" style="display:block;pointer-events:none">${content}</svg>`;
      b.style.cssText = `${CONTROL};padding:0 6px`;
    } else {
      b.textContent = content;
      b.style.cssText = CONTROL;
    }
    b.title = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', fn);
    return add(b);
  };
  const press = (b: HTMLElement, on: boolean): void => {
    b.setAttribute('aria-pressed', String(on));
    b.style.background = on ? 'var(--cad-ui-active)' : 'var(--cad-ui-bg)';
  };

  const refresh: Partial<Record<'render' | 'layers' | 'measure-mode' | 'theme', () => void>> = {};
  let panel: HTMLElement | null = null;

  for (const tool of tools) {
    if (tool === 'fit') button('⤢', t.fit, () => viewer.fitToView());
    else if (tool === 'zoom') {
      button('+', t.zoomIn, () => viewer.zoomIn());
      button('−', t.zoomOut, () => viewer.zoomOut());
    } else if (tool === 'svg') button('SVG', t.downloadSvg, () => viewer.downloadSvg());
    else if (tool === 'dxf') button('DXF', t.downloadDxf, () => viewer.downloadDxf());
    else if (tool === 'measure') {
      const b = button(ICON.measure, t.measure, () => (viewer.measuring ? viewer.stopMeasure() : viewer.startMeasure()));
      press(b, false);
      refresh['measure-mode'] = () => press(b, viewer.measuring);
    } else if (tool === 'theme') {
      const b = button(ICON.theme, t.theme, () => viewer.setTheme(viewer.theme === 'dark' ? 'light' : 'dark'));
      press(b, viewer.theme === 'dark');
      refresh.theme = () => press(b, viewer.theme === 'dark');
    } else if (tool === 'sheets') {
      const select = d.createElement('select');
      select.setAttribute('aria-label', t.sheet);
      select.title = t.sheet;
      select.style.cssText = `${CONTROL};margin-right:auto;max-width:40%`;
      select.addEventListener('change', () => viewer.setSheet(select.value));
      add(select);
      refresh.render = () => {
        const sheets = viewer.document.sheets;
        select.replaceChildren(
          ...sheets.map((s) => {
            const o = d.createElement('option');
            o.value = s.id;
            o.textContent = s.name;
            return o;
          }),
        );
        select.value = viewer.sheet;
        select.style.display = sheets.length > 1 ? '' : 'none';
      };
    } else if (tool === 'layers') {
      const b = button(ICON.layers, t.layers, () => {
        if (!panel) return;
        const open = panel.hidden;
        panel.hidden = !open;
        panel.style.display = open ? 'block' : 'none';
        b.setAttribute('aria-expanded', String(open));
        press(b, open);
        if (open) fillLayers();
      });
      b.setAttribute('aria-expanded', 'false');
      panel = d.createElement('div');
      panel.hidden = true;
      panel.setAttribute('role', 'group');
      panel.setAttribute('aria-label', t.layers);
      panel.style.cssText =
        'display:none;order:1;box-sizing:border-box;width:220px;max-width:100%;max-height:min(320px,60vh);overflow:auto;padding:6px;border:1px solid var(--cad-ui-border);border-radius:8px;background:var(--cad-ui-bg);color:var(--cad-ui-text)';
      refresh.layers = () => {
        if (panel && !panel.hidden) fillLayers();
      };
    }
  }
  if (panel) {
    const row = d.createElement('div');
    row.style.cssText = 'order:1;flex-basis:100%;display:flex;justify-content:flex-end;pointer-events:none';
    (panel as HTMLElement).style.pointerEvents = 'auto';
    row.append(panel);
    root.append(row);
  }

  const inputs = new Map<string, HTMLInputElement>();
  function fillLayers(): void {
    if (!panel) return;
    const layers = viewer.layers();
    // Галочки обновляем на месте, иначе фокус с клавиатуры теряется после каждого нажатия
    if (layers.length === inputs.size && layers.every((l) => inputs.has(l.name))) {
      for (const l of layers) (inputs.get(l.name) as HTMLInputElement).checked = l.visible;
      return;
    }
    inputs.clear();
    const all = d.createElement('button');
    all.type = 'button';
    all.textContent = t.showAllLayers;
    all.style.cssText = `${CONTROL};width:100%;margin-bottom:4px`;
    all.addEventListener('click', () => viewer.showAllLayers());
    panel.replaceChildren(
      all,
      ...layers.map((l) => {
        const label = d.createElement('label');
        label.style.cssText = 'display:flex;align-items:center;gap:6px;padding:5px 4px;line-height:1.2;cursor:pointer';
        const input = d.createElement('input');
        input.type = 'checkbox';
        input.checked = l.visible;
        input.style.cssText = 'margin:0;flex:none';
        input.addEventListener('change', () => viewer.setLayerVisible(l.name, input.checked));
        const dot = d.createElement('span');
        dot.style.cssText = `flex:none;width:10px;height:10px;border-radius:50%;border:1px solid var(--cad-ui-border);background:${l.color}`;
        const name = d.createElement('span');
        name.textContent = l.name;
        name.style.cssText = 'overflow-wrap:anywhere';
        inputs.set(l.name, input);
        label.append(input, dot, name);
        return label;
      }),
    );
  }

  viewer.on((e) => {
    if (e.type === 'render') {
      refresh.render?.();
      refresh.layers?.();
    } else if (e.type === 'layers' || e.type === 'measure-mode' || e.type === 'theme') refresh[e.type]?.();
  });
  for (const type of ['pointerdown', 'dblclick', 'wheel'] as const) root.addEventListener(type, (e) => e.stopPropagation());
  return root;
}

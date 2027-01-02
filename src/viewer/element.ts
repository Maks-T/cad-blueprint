import { CadDocument } from '../document/document';
import { resolvePlotStyle } from '../plot/plot-style';
import type { PlotStyleInput } from '../plot/plot-style';
import { CadViewer, toDocument } from './cad-viewer';
import type { CadViewerEvent, CadViewerOptions, CadViewerSource, CadViewerTheme } from './cad-viewer';
import { VIEWER_MESSAGES, detectLocale } from './messages';
import type { CadViewerMessages } from './messages';
import type { CadViewerTool } from './toolbar';

// В Node класса HTMLElement нет, а модуль должен импортироваться и при рендере на сервере
const Base: typeof HTMLElement = globalThis.HTMLElement ?? (class {} as unknown as typeof HTMLElement);

const PROPERTIES = ['data', 'plotStyle', 'messages', 'selected', 'src', 'theme', 'sheet'] as const;

/** События элемента: `cad-select`, `cad-measure`, … `detail` — событие `CadViewer`. */
const DOM_EVENTS: Partial<Record<CadViewerEvent['type'], string>> = {
  select: 'cad-select',
  measure: 'cad-measure',
  layers: 'cad-layers',
  theme: 'cad-theme',
  view: 'cad-view',
};

/**
 * `<cad-viewer>` — просмотр чертежа с панелью для Blade, React, Vue и обычной страницы.
 *
 * Чертёж задаётся свойством `data`, атрибутом `src` или вложенным `<script type="application/json">`.
 * Атрибуты: `src`, `sheet`, `selected`, `theme`, `lang`, `toolbar` (`full` | `basic` | `none` | список через пробел),
 * `plot-style`, `paper`, `background`, `dark-background`, `fit-margin`, `file-name`.
 */
export class CadViewerElement extends Base {
  static get observedAttributes(): string[] {
    return ['src', 'sheet', 'selected', 'theme', 'lang', 'toolbar', 'plot-style', 'paper', 'background', 'dark-background', 'fit-margin', 'file-name'];
  }

  private viewerInstance: CadViewer | null = null;
  private dataValue: CadViewerSource | null = null;
  private hasData = false;
  private plotStyleValue: PlotStyleInput | null = null;
  private messagesValue: Partial<CadViewerMessages> = {};
  private host: HTMLDivElement | null = null;
  private status: HTMLDivElement | null = null;
  private request: AbortController | null = null;
  private ready = false;

  /** `CadViewer` внутри элемента; `null`, пока чертежа нет. */
  get viewer(): CadViewer | null {
    return this.viewerInstance;
  }

  get data(): CadViewerSource | null {
    return this.dataValue;
  }

  /** Новый чертёж показывается с прежним зумом и слоями. */
  set data(value: CadViewerSource | null | undefined) {
    this.request?.abort();
    this.request = null;
    this.dataValue = value ?? null;
    this.hasData = true;
    if (this.ready) this.show(true);
  }

  get plotStyle(): PlotStyleInput | null {
    return this.plotStyleValue;
  }

  /** Пресет, правила или байты `.ctb`. Важнее атрибута `plot-style`. */
  set plotStyle(value: PlotStyleInput | null | undefined) {
    const style = value ? resolvePlotStyle(value) : null; // ошибка в файле видна сразу, а не при отрисовке
    this.plotStyleValue = style;
    if (this.ready) this.viewerInstance?.setPlotStyle(this.currentPlotStyle());
  }

  get messages(): Partial<CadViewerMessages> {
    return this.messagesValue;
  }

  set messages(value: Partial<CadViewerMessages> | null | undefined) {
    this.messagesValue = value ?? {};
    if (this.ready) this.rebuild();
  }

  /** `id` подсвеченного объекта. */
  get selected(): string | null {
    return this.getAttribute('selected');
  }

  set selected(id: string | null | undefined) {
    this.reflect('selected', id);
  }

  get src(): string | null {
    return this.getAttribute('src');
  }

  set src(value: string | null | undefined) {
    this.reflect('src', value);
  }

  get sheet(): string | null {
    return this.viewerInstance?.sheet ?? this.getAttribute('sheet');
  }

  set sheet(value: string | null | undefined) {
    this.reflect('sheet', value);
  }

  get theme(): CadViewerTheme {
    const t = this.getAttribute('theme');
    return t === 'dark' || t === 'auto' ? t : 'light';
  }

  set theme(value: CadViewerTheme | null | undefined) {
    this.reflect('theme', value);
  }

  /** Подсвечивает объект и приближает его. `false` — такого объекта на листе нет. */
  zoomTo(id: string): boolean {
    if (!this.viewerInstance?.zoomTo(id)) return false;
    this.selected = id;
    return true;
  }

  connectedCallback(): void {
    // Свойства, заданные до регистрации элемента, лежат прямо на объекте и закрывают сеттеры класса
    const own = this as unknown as Record<string, unknown>;
    for (const name of PROPERTIES) {
      if (!Object.prototype.hasOwnProperty.call(this, name)) continue;
      const value = own[name];
      delete own[name];
      own[name] = value;
    }
    const d = this.ownerDocument;
    if (!this.hasData && !this.hasAttribute('src') && d.readyState === 'loading') {
      // Разбор страницы ещё идёт, вложенного <script> может не быть
      d.addEventListener('DOMContentLoaded', () => this.isConnected && this.start(), { once: true });
      return;
    }
    this.start();
  }

  disconnectedCallback(): void {
    this.request?.abort();
    this.request = null;
    this.ready = false;
    this.viewerInstance?.destroy();
    this.viewerInstance = null;
    this.host?.remove();
    this.host = null;
  }

  attributeChangedCallback(name: string, before: string | null, after: string | null): void {
    if (!this.ready || before === after) return;
    if (name === 'src') void this.load();
    else if (name === 'theme') this.viewerInstance?.setTheme(this.theme);
    else if (name === 'selected') this.viewerInstance?.highlight(after);
    else if (name === 'sheet') {
      const v = this.viewerInstance;
      if (v && after !== null && v.document.getSheet(after)) v.setSheet(after);
    } else if (name === 'plot-style') this.guard(() => this.viewerInstance?.setPlotStyle(this.currentPlotStyle()));
    else this.rebuild();
  }

  private reflect(name: string, value: string | null | undefined): void {
    if (value === null || value === undefined) this.removeAttribute(name);
    else this.setAttribute(name, String(value));
  }

  private start(): void {
    if (this.ready) return;
    const d = this.ownerDocument;
    this.host = d.createElement('div');
    this.host.style.cssText = 'position:absolute;inset:0';
    const style = d.createElement('style');
    // :where() не мешает задать размер обычным CSS
    style.textContent = `:where(${this.localName}){display:block;position:relative;min-height:320px;overflow:hidden}`;
    this.status = d.createElement('div');
    this.status.setAttribute('role', 'status');
    this.status.style.cssText =
      'position:absolute;inset:0;display:none;align-items:center;justify-content:center;padding:16px;text-align:center;font:14px/1.4 system-ui,sans-serif;z-index:1;pointer-events:none';
    this.host.append(style, this.status);
    this.append(this.host);
    this.ready = true;
    if (!this.hasData) {
      if (this.hasAttribute('src')) {
        void this.load();
        return;
      }
      this.dataValue = this.nestedData();
    }
    this.show(false);
  }

  private nestedData(): CadViewerSource | null {
    const script = [...this.children].find((c) => c.localName === 'script' && c.getAttribute('type') === 'application/json');
    const text = script?.textContent?.trim();
    if (!text) return null;
    try {
      // Blade `@json($string)` кодирует готовый JSON ещё раз, поэтому внутри может оказаться строка
      return JSON.parse(text) as CadViewerSource | null;
    } catch {
      return text; // ошибку покажет общий путь
    }
  }

  private async load(): Promise<void> {
    this.request?.abort();
    this.request = null;
    const src = this.getAttribute('src');
    if (!src) return;
    const request = new AbortController();
    this.request = request;
    try {
      const response = await fetch(src, { signal: request.signal });
      if (!response.ok) throw new Error(`[cad-blueprint] ${src}: HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (this.request !== request) return;
      const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
      this.dataValue = zip ? bytes : new TextDecoder().decode(bytes);
      if (this.ready) this.show(true);
    } catch (error) {
      if (this.request === request && !request.signal.aborted) this.fail(error);
    }
  }

  private currentPlotStyle(): PlotStyleInput | null {
    return this.plotStyleValue ?? (this.getAttribute('plot-style') as PlotStyleInput | null) ?? null;
  }

  private options(): CadViewerOptions {
    const a = (name: string): string | undefined => this.getAttribute(name) ?? undefined;
    const toolbar = a('toolbar') ?? 'full';
    const margin = Number(a('fit-margin') ?? Number.NaN);
    const sheet = a('sheet');
    const text = {
      paper: a('paper'),
      background: a('background'),
      darkBackground: a('dark-background'),
      fileName: a('file-name'),
    };
    return {
      toolbar: toolbar === 'full' ? 'full' : toolbar === 'none' ? false : toolbar === 'basic' ? true : (toolbar.split(/\s+/) as CadViewerTool[]),
      theme: this.theme,
      plotStyle: this.currentPlotStyle(),
      locale: detectLocale(this),
      messages: this.messagesValue,
      highlightOnSelect: true,
      ...(Number.isFinite(margin) ? { fitMargin: margin } : {}),
      ...(sheet !== undefined ? { sheet } : {}),
      ...Object.fromEntries(Object.entries(text).filter(([, v]) => v !== undefined)),
    };
  }

  private rebuild(): void {
    this.viewerInstance?.destroy();
    this.viewerInstance = null;
    this.show(false);
  }

  private show(keepView: boolean): void {
    this.guard(() => {
      const source = this.dataValue;
      const empty = source === null || source === '' || (Array.isArray(source) && source.length === 0);
      const doc = empty ? null : toDocument(source);
      if (!doc || doc.sheets.length === 0) {
        this.clear();
        this.say('empty');
        return;
      }
      // После пустого листа сохранять нечего: зум на нём ничего не значит
      const hadDrawing = this.viewerInstance?.document.requireSheet(this.viewerInstance.sheet).entities.length !== 0;
      if (this.viewerInstance) this.viewerInstance.setDocument(doc, { keepView: keepView && hadDrawing });
      else this.mount(doc);
      this.viewerInstance?.highlight(this.selected);
      this.say(doc.sheets.every((s) => s.entities.length === 0) ? 'empty' : null);
      this.fire('cad-ready', { viewer: this.viewerInstance });
    });
  }

  private mount(doc: CadDocument): void {
    const options = this.options();
    if (options.sheet !== undefined && !doc.getSheet(options.sheet)) delete options.sheet;
    const viewer = new CadViewer(this.host as HTMLDivElement, doc, options);
    this.viewerInstance = viewer;
    viewer.on((e) => {
      if (e.type === 'select') this.selected = e.id;
      else if (e.type === 'theme') {
        this.colorStatus(e.theme);
        if (this.theme !== 'auto') this.theme = e.theme;
      }
      const name = DOM_EVENTS[e.type];
      if (name) this.fire(name, e);
    });
  }

  private guard(action: () => void): void {
    try {
      action();
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown): void {
    this.clear();
    this.say('error');
    console.error(error);
    this.fire('cad-error', { error });
  }

  private clear(): void {
    this.viewerInstance?.destroy();
    this.viewerInstance = null;
  }

  private say(kind: 'empty' | 'error' | null): void {
    if (!this.status) return;
    this.status.style.display = kind ? 'flex' : 'none';
    this.status.textContent = kind ? { ...VIEWER_MESSAGES[detectLocale(this)], ...this.messagesValue }[kind] : '';
    this.status.dataset['state'] = kind ?? '';
    this.colorStatus(this.viewerInstance?.theme ?? 'light');
  }

  private colorStatus(theme: 'light' | 'dark'): void {
    // Без чертежа своего фона нет, текст берёт цвет страницы
    if (this.status) this.status.style.color = this.viewerInstance ? (theme === 'dark' ? '#e5e7eb' : '#475569') : '';
  }

  private fire(type: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }
}

/** Регистрирует элемент. Повторный вызов и вызов в Node ничего не делают. */
export function defineCadViewer(tag = 'cad-viewer'): void {
  const registry = globalThis.customElements as CustomElementRegistry | undefined;
  if (!registry || registry.get(tag)) return;
  // Один класс нельзя зарегистрировать под двумя именами
  registry.define(tag, class extends CadViewerElement {});
}

declare global {
  interface HTMLElementTagNameMap {
    'cad-viewer': CadViewerElement;
  }
}

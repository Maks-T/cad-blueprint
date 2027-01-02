import { CadDocument } from '../document/document';
import { exportDxf } from '../dxf/export';
import type { DxfExportOptions } from '../dxf/export';
import { CadError } from '../errors';
import { decodeDocument } from '../format/json-codec';
import type { CompactDocument } from '../format/json-codec';
import { packVcad, unpackVcad } from '../format/zip-codec';
import { LayerManager } from '../layers';
import { entitiesBounds } from '../bounds';
import type { Entity } from '../entities/types';
import { isEmptyBounds } from '../geometry/bounds';
import { DARK_BACKGROUND, createDarkInk } from '../plot/ink';
import type { InkMapper } from '../plot/ink';
import { resolvePlotStyle } from '../plot/plot-style';
import type { PlotStyleInput } from '../plot/plot-style';
import { collectSnapPoints, findSnap, measureDistance } from '../snap';
import type { SnapIndex, SnapPoint } from '../snap';
import { renderEntitiesToSvg } from '../svg/render';
import type { SvgRenderResult } from '../svg/render';
import { VIEWER_MESSAGES, detectLocale } from './messages';
import type { CadViewerLocale, CadViewerMessages } from './messages';
import { pickEntities } from './pick';
import { buildToolbar, resolveTools } from './toolbar';
import type { CadViewerTool } from './toolbar';
import { boundsToViewBox, fitViewBox, panBy, resizeViewBox, screenToSvg, svgToModel, unitsPerPixel, zoomAt } from './view-transform';
import type { ViewBox, ViewportSize } from './view-transform';

/** Источник чертежа: документ, компактный JSON (объект или строка — например, из БД Laravel) или байты `.vcad`. */
export type CadViewerSource = CadDocument | CompactDocument | string | Uint8Array | ArrayBuffer;

/** `dark` — чертёж на тёмном экране, как в AutoCAD; `auto` — по настройке системы. На скачанные файлы тема не влияет. */
export type CadViewerTheme = 'light' | 'dark' | 'auto';

export interface CadViewerOptions {
  /** Лист (id или имя); по умолчанию первый. */
  sheet?: string;
  /** Фон области просмотра (CSS-цвет, в т. ч. `transparent`). По умолчанию `#ffffff`. */
  background?: string;
  /**
   * «Лист бумаги» под чертежом: цвет прямоугольника по габариту с полями `settings.padding` (классы `cad-paper` и `<prefix>-paper`
   * для CSS-тени и рамки). По умолчанию нет — чертёж прямо на фоне `background`.
   */
  paper?: string;
  /** Поля при «вписать в окно», пиксели. По умолчанию 16. */
  fitMargin?: number;
  /** Пределы зума относительно «вписать в окно». По умолчанию 0.05 … 200. */
  minZoom?: number;
  maxZoom?: number;
  /** Шаг зума колесом. По умолчанию 1.2. */
  wheelFactor?: number;
  /**
   * Встроенная панель: `true` — «вписать», «+», «−», SVG, DXF; `'full'` — ещё выбор листа, линейка, слои и тема;
   * массив — свой набор. По умолчанию `false` (только API).
   */
  toolbar?: boolean | 'full' | readonly CadViewerTool[];
  /** Тема. По умолчанию `light`. */
  theme?: CadViewerTheme;
  /** Фон тёмной темы, `#rrggbb`. По умолчанию `#212830`. Лист `paper` на тёмном экране не рисуется. */
  darkBackground?: string;
  /** Стиль печати: замена цветов на светлом экране и в скачанном SVG. Пресет, правила или байты `.ctb`. */
  plotStyle?: PlotStyleInput | null;
  /** Язык подсказок. По умолчанию — атрибут `lang` страницы, иначе английский. */
  locale?: CadViewerLocale;
  /** Свои тексты поверх перевода. */
  messages?: Partial<CadViewerMessages>;
  /** Подсвечивать объект по клику. По умолчанию `false`. */
  highlightOnSelect?: boolean;
  /** Цвет подсветки и линейки. По умолчанию `#f97316`. */
  highlightColor?: string;
  /** Имя файла для скачивания (без расширения). По умолчанию `drawing`. */
  fileName?: string;
  /** Параметры DXF при скачивании. */
  dxf?: DxfExportOptions;
}

export interface CadViewerLayer {
  readonly name: string;
  readonly color: string;
  readonly visible: boolean;
}

/** Результат линейки. Точки — в координатах листа, расстояния — в единицах чертежа. */
export interface CadMeasurement {
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
  readonly distance: number;
  readonly dx: number;
  readonly dy: number;
  readonly units: string;
}

export type CadViewerEvent =
  | { readonly type: 'render' }
  | { readonly type: 'view'; readonly viewBox: ViewBox; readonly zoom: number }
  | { readonly type: 'layers'; readonly layers: readonly CadViewerLayer[] }
  /** Клик по объекту с `id` (атрибут `data-id`); `point` — координаты модели. */
  | { readonly type: 'select'; readonly id: string | null; readonly layer: string | null; readonly point: readonly [number, number] }
  | { readonly type: 'theme'; readonly theme: 'light' | 'dark' }
  | { readonly type: 'measure-mode'; readonly active: boolean }
  | ({ readonly type: 'measure' } & CadMeasurement);

export type CadViewerListener = (event: CadViewerEvent) => void;

let instanceCounter = 0;

/** Прокрутка в пикселях, равная одному щелчку колеса мыши. */
const WHEEL_NOTCH = 100;
/** Сдвиг указателя (пиксели), до которого нажатие остаётся кликом. */
const CLICK_TOLERANCE = 4;
const TOUCH_TOLERANCE = 8;
/** Радиус привязки линейки, пиксели. */
const SNAP_RADIUS = 12;
const TOUCH_SNAP_RADIUS = 24;
/** С этого числа объектов во время жеста двигается готовая картинка, а чётко она перерисовывается после паузы. */
const HEAVY_ELEMENTS = 1000;
const SETTLE_MS = 140;
/** Полоса под большой панелью, которую «вписать» оставляет свободной, пиксели. */
const TOOLBAR_INSET = 40;
const SVG_NS = 'http://www.w3.org/2000/svg';

const UI_COLORS = {
  light: '--cad-ui-bg:#ffffff;--cad-ui-text:#1f2937;--cad-ui-border:#cbd5e1;--cad-ui-active:#dbeafe',
  dark: '--cad-ui-bg:#2d3640;--cad-ui-text:#e5e7eb;--cad-ui-border:#4b5563;--cad-ui-active:#1d4ed8',
};

/** Доля щелчка колеса: тачпад шлёт много мелких событий, мышь одно большое. */
function wheelSteps(e: WheelEvent): number {
  const unit = e.deltaMode === 1 ? WHEEL_NOTCH / 3 : e.deltaMode === 2 ? WHEEL_NOTCH : 1;
  const pinch = e.ctrlKey ? 10 : 1; // щипок на тачпаде приходит как ctrl + wheel с очень малым шагом
  return Math.max(-1, Math.min(1, (-e.deltaY * unit * pinch) / WHEEL_NOTCH));
}

/** Приводит любой источник к документу. Ошибка формата — исключение. */
export function toDocument(source: CadViewerSource): CadDocument {
  if (source instanceof CadDocument) return source;
  if (source instanceof Uint8Array || source instanceof ArrayBuffer) {
    const unpacked = unpackVcad(source);
    if (!unpacked.document) throw new CadError('viewer', 'the .vcad file is a block library without sheets');
    return unpacked.document;
  }
  return decodeDocument(source);
}

/**
 * Интерактивный просмотр чертежа: панорамирование (левая / средняя кнопка, одним пальцем), зум колесом к курсору
 * и щипком, двойной клик — «вписать в окно», видимость слоёв, скачивание SVG / DXF.
 * Подходит для фронтенд-конфигураторов и панели Filament (см. `mountCadViewer`).
 */
export class CadViewer {
  readonly element: HTMLDivElement;
  private readonly stage: HTMLDivElement;
  private readonly layerStyle: HTMLStyleElement;
  private svg: SVGSVGElement | null = null;
  private doc: CadDocument;
  private sheetId: string | undefined;
  private result: SvgRenderResult | null = null;
  private view: ViewBox = { x: 0, y: 0, width: 1, height: 1 };
  private fitView: ViewBox = { x: 0, y: 0, width: 1, height: 1 };
  private size: ViewportSize = { width: 1, height: 1 };
  private readonly visibility = new Map<string, boolean>();
  private readonly listeners = new Set<CadViewerListener>();
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private pinchDistance = 0;
  private dragMoved = false;
  private readonly prefix: string;
  private resizeObserver: { disconnect(): void } | null = null;
  private readonly cleanup: (() => void)[] = [];
  /** Тексты с учётом языка и `options.messages`. */
  readonly messages: CadViewerMessages;
  readonly locale: CadViewerLocale;
  private readonly overlay: SVGSVGElement;
  private readonly highlightLayer: HTMLDivElement;
  private highlighted: readonly string[] = [];
  private themeOption: CadViewerTheme;
  private plotInk: InkMapper | undefined;
  private readonly darkInk: InkMapper;
  /** Область, с которой чертёж нарисован сейчас; отстаёт от `view` во время жеста на большом чертеже. */
  private drawnView: ViewBox | null = null;
  private heavy = false;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private snapIndex: SnapIndex | null = null;
  private measureActive = false;
  private toolbarInset = 0;
  private measureFrom: SnapPoint | null = null;
  private measureTo: SnapPoint | null = null;
  private measureDone = false;

  constructor(
    readonly container: HTMLElement,
    source: CadViewerSource,
    private readonly options: CadViewerOptions = {},
  ) {
    instanceCounter += 1;
    this.prefix = `cbv${instanceCounter}`;
    this.doc = toDocument(source);
    this.sheetId = options.sheet;
    const d = container.ownerDocument;
    this.element = d.createElement('div');
    this.element.className = 'cad-viewer';
    this.element.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;touch-action:none;user-select:none';
    this.themeOption = options.theme ?? 'light';
    this.darkInk = createDarkInk(options.darkBackground);
    this.plotInk = options.plotStyle ? resolvePlotStyle(options.plotStyle).ink : undefined;
    this.locale = options.locale ?? detectLocale(container);
    this.messages = { ...VIEWER_MESSAGES[this.locale], ...options.messages };
    this.stage = d.createElement('div');
    this.stage.style.cssText = 'position:absolute;inset:0;cursor:grab';
    this.layerStyle = d.createElement('style');
    this.highlightLayer = d.createElement('div');
    this.highlightLayer.className = 'cad-viewer-highlight';
    this.highlightLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none';
    this.overlay = d.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
    this.overlay.setAttribute('class', 'cad-viewer-measure');
    this.overlay.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
    this.element.append(this.layerStyle, this.stage, this.highlightLayer, this.overlay);
    this.applyTheme();
    const tools = resolveTools(options.toolbar);
    if (tools.length > 0) this.element.append(buildToolbar(this, tools));
    // У простой панели положение чертежа остаётся таким же, как в прежних версиях
    if (tools.length > 0 && options.toolbar !== true) this.toolbarInset = TOOLBAR_INSET;
    container.append(this.element);
    this.bindEvents();
    try {
      this.render();
    } catch (error) {
      this.destroy(); // иначе от испорченного чертежа в контейнере остаётся пустая оболочка
      throw error;
    }
  }

  /** Текущий документ. После его изменения вызовите `render()`. */
  get document(): CadDocument {
    return this.doc;
  }

  /** Текущий лист (id). */
  get sheet(): string {
    return this.doc.requireSheet(this.sheetId).id;
  }

  get viewBox(): ViewBox {
    return this.view;
  }

  /** Зум относительно «вписать в окно» (1 — весь чертёж). */
  get zoom(): number {
    return this.fitView.width / this.view.width;
  }

  /** Заменяет чертёж. `keepView` — сохранить зум и слои, скрытые или показанные в этом окне. */
  setDocument(source: CadViewerSource, options: { keepView?: boolean } = {}): void {
    this.doc = toDocument(source);
    // Прежнего листа в новом чертеже может не быть
    if (this.sheetId !== undefined && !this.doc.getSheet(this.sheetId)) this.sheetId = undefined;
    if (options.keepView !== true) this.visibility.clear();
    this.render(options);
  }

  setSheet(sheet: string): void {
    this.doc.requireSheet(sheet);
    this.sheetId = sheet;
    this.render();
  }

  /** Перерисовывает чертёж (например, после изменения параметров изделия). `keepView` — не сбрасывать зум. */
  render(options: { keepView?: boolean } = {}): void {
    const sheet = this.doc.requireSheet(this.sheetId);
    const dark = this.theme === 'dark';
    const ink = dark ? this.darkInk : this.plotInk;
    this.result = renderEntitiesToSvg(sheet.entities, this.doc.context(), {
      size: 'none',
      hiddenLayers: 'hide',
      idPrefix: this.prefix,
      padding: this.options.paper !== undefined,
      background: dark ? null : (this.options.paper ?? null),
      ...(ink ? { ink } : {}),
    });
    this.svg = this.mountSvg(this.result.svg);
    if (this.svg) {
      this.svg.setAttribute('width', '100%');
      this.svg.setAttribute('height', '100%');
      this.svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      this.svg.style.display = 'block';
      this.heavy = this.svg.getElementsByTagName('*').length > HEAVY_ELEMENTS;
      if (this.heavy) this.svg.style.cssText += ';overflow:visible;transform-origin:0 0;will-change:transform';
    }
    this.snapIndex = null;
    this.resetMeasure();
    this.measure();
    const keep = options.keepView === true && this.view.width > 0;
    this.fitView = this.fit(this.result.viewBox);
    if (!keep) this.view = this.fitView;
    this.applyLayerStyle();
    this.applyView(true);
    this.renderHighlight();
    this.emit({ type: 'render' });
  }

  fitToView(): void {
    this.measure();
    if (this.result) this.fitView = this.fit(this.result.viewBox);
    this.view = this.fitView;
    this.applyView();
  }

  /**
   * Показывает объект с `id` крупно, по центру окна. `false` — такого объекта на листе нет.
   * `margin` — поля вокруг него, доля окна с каждой стороны (по умолчанию 0.25).
   */
  zoomTo(id: string | readonly string[], options: { margin?: number } = {}): boolean {
    const bounds = entitiesBounds(this.pick(id), this.doc.context());
    if (isEmptyBounds(bounds)) return false;
    this.measure();
    const margin = Math.min(0.45, Math.max(0, options.margin ?? 0.25)) * Math.min(this.size.width, this.size.height);
    const box = boundsToViewBox(bounds, this.doc.settings.coordinateSystem === 'cartesian');
    const fitted = fitViewBox(box, this.size, margin);
    const zoom = this.fitView.width / fitted.width;
    const k = zoom / this.clampZoom(zoom); // точка или короткая линия не должна увеличиваться бесконечно
    const [width, height] = [fitted.width * k, fitted.height * k];
    this.view = { x: fitted.x + (fitted.width - width) / 2, y: fitted.y + (fitted.height - height) / 2, width, height };
    this.applyView();
    return true;
  }

  /** Подсвечивает объекты с `id`; `null` снимает подсветку. Возвращает `true`, если объект есть на листе. */
  highlight(id: string | readonly string[] | null): boolean {
    this.highlighted = id === null ? [] : typeof id === 'string' ? [id] : [...id];
    return this.renderHighlight();
  }

  /** Тема с учётом `auto`. */
  get theme(): 'light' | 'dark' {
    if (this.themeOption !== 'auto') return this.themeOption;
    return this.darkQuery()?.matches ? 'dark' : 'light';
  }

  setTheme(theme: CadViewerTheme): void {
    const before = this.theme;
    this.themeOption = theme;
    if (this.theme !== before) this.themeChanged();
  }

  /** Меняет стиль печати; `null` — цвета документа. */
  setPlotStyle(style: PlotStyleInput | null): void {
    this.plotInk = style ? resolvePlotStyle(style).ink : undefined;
    this.render({ keepView: true });
  }

  get measuring(): boolean {
    return this.measureActive;
  }

  /** Линейка: два клика с привязкой к концам, серединам и центрам. Выход — Esc или `stopMeasure()`. */
  startMeasure(): void {
    if (this.measureActive) return;
    this.measureActive = true;
    this.stage.style.cursor = 'crosshair';
    this.stage.tabIndex = -1;
    this.stage.style.outline = 'none';
    this.stage.focus({ preventScroll: true });
    this.emit({ type: 'measure-mode', active: true });
  }

  stopMeasure(): void {
    if (!this.measureActive) return;
    this.measureActive = false;
    this.resetMeasure();
    this.stage.style.cursor = 'grab';
    this.emit({ type: 'measure-mode', active: false });
  }

  /** Зум в `factor` раз относительно центра окна (или точки экрана `at`). */
  zoomBy(factor: number, at?: { x: number; y: number }): void {
    const target = this.clampZoom(this.zoom * factor) / this.zoom;
    if (!Number.isFinite(target) || target === 1) return;
    this.view = zoomAt(this.view, this.size, target, at?.x ?? this.size.width / 2, at?.y ?? this.size.height / 2);
    this.applyView();
  }

  zoomIn(): void {
    this.zoomBy(this.options.wheelFactor ?? 1.2);
  }

  zoomOut(): void {
    this.zoomBy(1 / (this.options.wheelFactor ?? 1.2));
  }

  /** Слои документа с видимостью в этом окне просмотра. */
  layers(): CadViewerLayer[] {
    return this.doc.layers.list().map((l) => ({ name: l.name, color: l.color, visible: this.visibility.get(l.name.toLowerCase()) ?? l.visible }));
  }

  /** Показать / скрыть слой только в этом окне (документ не меняется). */
  setLayerVisible(name: string, visible: boolean): void {
    const layer = this.doc.layers.require(name);
    this.visibility.set(layer.name.toLowerCase(), visible);
    this.layersChanged();
  }

  toggleLayer(name: string): boolean {
    const current = this.layers().find((l) => l.name.toLowerCase() === name.toLowerCase());
    const next = !(current?.visible ?? true);
    this.setLayerVisible(name, next);
    return next;
  }

  isolateLayer(name: string): void {
    const target = this.doc.layers.require(name).name.toLowerCase();
    for (const l of this.doc.layers) this.visibility.set(l.name.toLowerCase(), l.name.toLowerCase() === target);
    this.layersChanged();
  }

  showAllLayers(): void {
    for (const l of this.doc.layers) this.visibility.set(l.name.toLowerCase(), true);
    this.layersChanged();
  }

  /** Таблица слоёв с видимостью окна (для экспорта «как на экране»). */
  private exportLayers(): LayerManager {
    const copy = LayerManager.fromJSON(JSON.parse(JSON.stringify(this.doc.layers)));
    for (const l of copy.list()) {
      const v = this.visibility.get(l.name.toLowerCase());
      if (v !== undefined && v !== l.visible) copy.update(l.name, { visible: v });
    }
    return copy;
  }

  /** SVG для печати / сохранения: размеры в мм бумаги, скрытые в окне слои не выводятся. */
  toSvgString(): string {
    const sheet = this.doc.requireSheet(this.sheetId);
    return renderEntitiesToSvg(sheet.entities, { ...this.doc.context(), layers: this.exportLayers() }, {
      background: '#ffffff',
      ...(this.plotInk ? { ink: this.plotInk } : {}),
    }).svg;
  }

  /** DXF; скрытые в окне слои записываются выключенными. */
  toDxfString(): string {
    const sheet = this.doc.requireSheet(this.sheetId);
    const doc = CadDocument.fromParts({ settings: this.doc.settings, dimStyles: this.doc.dimStyles, layers: this.exportLayers(), blocks: this.doc.blocks, sheets: [sheet] });
    return exportDxf(doc, this.options.dxf);
  }

  /** Весь документ (все листы и блоки) в `.vcad`; видимость слоёв окна в файл не попадает. */
  toVcadBytes(): Uint8Array {
    return packVcad(this.doc);
  }

  downloadVcad(fileName = this.options.fileName ?? 'drawing'): void {
    this.download(`${fileName}.vcad`, this.toVcadBytes(), 'application/zip');
  }

  downloadSvg(fileName = this.options.fileName ?? 'drawing'): void {
    this.download(`${fileName}.svg`, this.toSvgString(), 'image/svg+xml');
  }

  downloadDxf(fileName = this.options.fileName ?? 'drawing'): void {
    this.download(`${fileName}.dxf`, this.toDxfString(), 'application/dxf');
  }

  on(listener: CadViewerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  destroy(): void {
    for (const fn of this.cleanup.splice(0)) fn();
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    this.resizeObserver?.disconnect();
    this.listeners.clear();
    this.element.remove();
  }

  // -------------------------------------------------------------------------------------------------------------------

  private emit(event: CadViewerEvent): void {
    for (const l of [...this.listeners]) l(event);
  }

  private mountSvg(markup: string): SVGSVGElement | null {
    const node = this.parseSvg(markup);
    if (node) {
      this.stage.replaceChildren(node);
      return node;
    }
    this.stage.innerHTML = markup;
    return this.stage.querySelector('svg');
  }

  /** Разбор как XML (`image/svg+xml`) — надёжнее `innerHTML` для `<style>` и `<symbol>` внутри SVG. */
  private parseSvg(markup: string): SVGSVGElement | null {
    const d = this.container.ownerDocument;
    const Parser = (d.defaultView as unknown as { DOMParser?: new () => { parseFromString(s: string, t: string): Document } } | null)?.DOMParser;
    if (Parser) {
      const parsed = new Parser().parseFromString(markup, 'image/svg+xml');
      const root = parsed.documentElement;
      if (root && root.nodeName.toLowerCase() === 'svg' && !parsed.getElementsByTagName('parsererror').length) {
        return d.importNode(root, true) as unknown as SVGSVGElement;
      }
    }
    return null;
  }

  private measure(): void {
    const r = this.stage.getBoundingClientRect();
    this.size = { width: r.width || this.container.clientWidth || 800, height: r.height || this.container.clientHeight || 600 };
  }

  private clampZoom(z: number): number {
    return Math.min(this.options.maxZoom ?? 200, Math.max(this.options.minZoom ?? 0.05, z));
  }

  private applyView(redraw = false): void {
    if (!this.svg) return;
    const v = this.view;
    const from = this.drawnView;
    const scale = from ? from.width / v.width : 1;
    // Далеко от нарисованного готовая картинка слишком мутная, а браузеру пришлось бы держать её огромной
    if (!this.heavy || redraw || !from || scale > 4 || scale < 0.25) {
      this.drawView();
    } else {
      const k = unitsPerPixel(v, this.size);
      this.svg.style.transform = `translate(${(from.x - v.x) / k}px,${(from.y - v.y) / k}px) scale(${scale})`;
      if (this.settleTimer !== null) clearTimeout(this.settleTimer);
      this.settleTimer = setTimeout(() => this.drawView(), SETTLE_MS);
    }
    this.highlightLayer.firstElementChild?.setAttribute('viewBox', `${v.x} ${v.y} ${v.width} ${v.height}`);
    this.drawMeasure();
    this.emit({ type: 'view', viewBox: v, zoom: this.zoom });
  }

  private fit(content: ViewBox): ViewBox {
    const margin = this.options.fitMargin ?? 16;
    if (this.toolbarInset === 0 || this.size.height < 4 * this.toolbarInset) return fitViewBox(content, this.size, margin);
    const v = fitViewBox(content, { width: this.size.width, height: this.size.height - this.toolbarInset }, margin);
    const top = this.toolbarInset * unitsPerPixel(v, this.size);
    return { x: v.x, y: v.y - top, width: v.width, height: v.height + top };
  }

  private drawView(): void {
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    const v = this.view;
    this.svg?.setAttribute('viewBox', `${v.x} ${v.y} ${v.width} ${v.height}`);
    if (this.heavy && this.svg) this.svg.style.transform = '';
    this.drawnView = v;
  }

  private darkQuery(): MediaQueryList | null {
    return this.container.ownerDocument.defaultView?.matchMedia?.('(prefers-color-scheme: dark)') ?? null;
  }

  private applyTheme(): void {
    const theme = this.theme;
    this.element.dataset['theme'] = theme;
    for (const rule of UI_COLORS[theme].split(';')) {
      const [name, value] = rule.split(':') as [string, string];
      this.element.style.setProperty(name, value);
    }
    this.element.style.background = theme === 'dark' ? (this.options.darkBackground ?? DARK_BACKGROUND) : (this.options.background ?? '#ffffff');
    this.element.style.colorScheme = theme;
  }

  private themeChanged(): void {
    this.applyTheme();
    this.render({ keepView: true });
    this.emit({ type: 'theme', theme: this.theme });
  }

  private layersChanged(): void {
    this.applyLayerStyle();
    this.snapIndex = null;
    this.renderHighlight();
    this.emit({ type: 'layers', layers: this.layers() });
  }

  private pick(id: string | readonly string[]): Entity[] {
    return pickEntities(this.doc.requireSheet(this.sheetId).entities, new Set(typeof id === 'string' ? [id] : id));
  }

  private get accent(): string {
    return this.options.highlightColor ?? '#f97316';
  }

  /** Копия выбранных объектов поверх чертежа: так подсвечиваются и вставки блоков, внутрь которых CSS не достаёт. */
  private renderHighlight(): boolean {
    this.highlightLayer.replaceChildren();
    if (this.highlighted.length === 0) return false;
    const entities = this.pick(this.highlighted);
    if (entities.length === 0) return false;
    const color = this.accent;
    const { svg } = renderEntitiesToSvg(entities, { ...this.doc.context(), layers: this.exportLayers() }, {
      size: 'none',
      padding: false,
      embedFonts: false,
      dataAttributes: false,
      idPrefix: `${this.prefix}h`,
      ink: () => ({ color, lineWeight: 0.6 }),
    });
    const node = this.parseSvg(svg);
    if (!node) return false;
    const v = this.view;
    node.setAttribute('viewBox', `${v.x} ${v.y} ${v.width} ${v.height}`);
    node.setAttribute('aria-hidden', 'true');
    node.style.cssText = 'display:block;width:100%;height:100%';
    // Заливка полупрозрачная, чтобы под ней читался чертёж
    for (const el of node.querySelectorAll('path[fill-rule][stroke="none"]')) el.setAttribute('fill-opacity', '0.25');
    this.highlightLayer.append(node);
    return true;
  }

  // Линейка ------------------------------------------------------------------------------------------------------------

  private resetMeasure(): void {
    this.measureFrom = null;
    this.measureTo = null;
    this.measureDone = false;
    this.overlay.replaceChildren();
  }

  /** Точка под указателем: ближайшая привязка или просто место на листе. */
  private snapAt(x: number, y: number, radius: number): SnapPoint {
    this.snapIndex ??= collectSnapPoints(this.doc.requireSheet(this.sheetId).entities, { ...this.doc.context(), layers: this.exportLayers() });
    const point = svgToModel(...screenToSvg(this.view, this.size, x, y), this.doc.settings.coordinateSystem === 'cartesian');
    return findSnap(this.snapIndex, point, radius * unitsPerPixel(this.view, this.size)) ?? { point, kind: 'endpoint', region: null };
  }

  private measureHover(e: PointerEvent): void {
    const p = this.local(e);
    const snap = this.snapAt(p.x, p.y, SNAP_RADIUS);
    if (!this.measureDone) this.measureTo = snap;
    this.drawMeasure(snap);
  }

  private measureClick(e: PointerEvent): void {
    const p = this.local(e);
    const snap = this.snapAt(p.x, p.y, e.pointerType === 'touch' ? TOUCH_SNAP_RADIUS : SNAP_RADIUS);
    if (!this.measureFrom || this.measureDone) {
      this.measureFrom = snap;
      this.measureTo = null;
      this.measureDone = false;
      this.drawMeasure();
      return;
    }
    this.measureTo = snap;
    this.measureDone = true;
    this.drawMeasure();
    const size = measureDistance(this.snapIndex as SnapIndex, this.measureFrom, snap);
    this.emit({ type: 'measure', from: this.measureFrom.point, to: snap.point, ...size, units: this.doc.settings.units });
  }

  private drawMeasure(cursor?: SnapPoint): void {
    if (!this.measureActive) return;
    const d = this.container.ownerDocument;
    const k = unitsPerPixel(this.view, this.size);
    const flip = this.doc.settings.coordinateSystem === 'cartesian' ? -1 : 1;
    const px = (s: SnapPoint): [number, number] => [(s.point[0] - this.view.x) / k, (s.point[1] * flip - this.view.y) / k];
    const nodes: Element[] = [];
    const add = (tag: string, a: Record<string, string | number>): Element => {
      const el = d.createElementNS(SVG_NS, tag);
      for (const [name, value] of Object.entries(a)) el.setAttribute(name, String(value));
      nodes.push(el);
      return el;
    };
    const mark = (s: SnapPoint): void => {
      const [x, y] = px(s);
      add('rect', { x: x - 5, y: y - 5, width: 10, height: 10, fill: 'none', stroke: this.accent, 'stroke-width': 2 });
    };
    const { measureFrom: from, measureTo: to } = this;
    if (from && to) {
      const [x1, y1] = px(from);
      const [x2, y2] = px(to);
      add('line', { x1, y1, x2, y2, stroke: this.accent, 'stroke-width': 2, 'stroke-dasharray': this.measureDone ? 'none' : '6 4' });
      const label = add('text', {
        x: (x1 + x2) / 2,
        y: (y1 + y2) / 2 - 10,
        fill: 'var(--cad-ui-text)',
        stroke: 'var(--cad-ui-bg)',
        'stroke-width': 4,
        'paint-order': 'stroke',
        'text-anchor': 'middle',
        style: 'font:600 14px system-ui,sans-serif',
      });
      label.textContent = this.formatDistance(measureDistance(this.snapIndex as SnapIndex, from, to).distance);
    }
    for (const s of new Set([from, to, cursor])) if (s) mark(s);
    this.overlay.replaceChildren(...nodes);
  }

  private formatDistance(value: number): string {
    const { precision, units } = this.doc.settings;
    const text = String(Number(value.toFixed(Math.min(precision, 2))));
    return `${this.locale === 'ru' ? text.replace('.', ',') : text} ${this.messages.units[units]}`;
  }

  private applyLayerStyle(): void {
    if (!this.result) return;
    const rules: string[] = [];
    for (const [name, cls] of this.result.layerClasses) {
      const layer = this.doc.layers.get(name);
      const visible = this.visibility.get(name.toLowerCase()) ?? layer?.visible ?? true;
      rules.push(`.${this.prefix} .${cls}{display:${visible ? 'inline' : 'none'} !important}`);
    }
    this.layerStyle.textContent = rules.join('\n');
  }

  private download(name: string, content: string | Uint8Array, type: string): void {
    const d = this.container.ownerDocument;
    const view = d.defaultView as (Window & typeof globalThis) | null;
    if (!view) return;
    const url = view.URL.createObjectURL(new view.Blob([content as BlobPart], { type }));
    const a = d.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    d.body.append(a);
    a.click();
    a.remove();
    view.setTimeout(() => view.URL.revokeObjectURL(url), 1000);
  }

  private local(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private listen<K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions): void {
    target.addEventListener(type, fn as EventListener, opts);
    this.cleanup.push(() => target.removeEventListener(type, fn as EventListener, opts));
  }

  private bindEvents(): void {
    const stage = this.stage;
    this.listen(
      stage,
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoomBy((this.options.wheelFactor ?? 1.2) ** wheelSteps(e), this.local(e));
      },
      { passive: false },
    );
    this.listen(stage, 'pointerdown', (e) => {
      if (e.button !== 0 && e.button !== 1) return;
      stage.setPointerCapture?.(e.pointerId);
      this.pointers.set(e.pointerId, this.local(e));
      this.dragMoved = false;
      if (this.pointers.size === 2) this.pinchDistance = this.currentPinch();
      stage.style.cursor = 'grabbing';
    });
    this.listen(stage, 'pointermove', (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev) {
        if (this.measureActive) this.measureHover(e);
        return;
      }
      const next = this.local(e);
      if (this.pointers.size === 1) {
        const tolerance = e.pointerType === 'touch' ? TOUCH_TOLERANCE : CLICK_TOLERANCE;
        if (!this.dragMoved && Math.hypot(next.x - prev.x, next.y - prev.y) <= tolerance) return;
        this.dragMoved = true;
        this.view = panBy(this.view, this.size, next.x - prev.x, next.y - prev.y);
        this.pointers.set(e.pointerId, next);
        this.applyView();
      } else if (this.pointers.size === 2) {
        this.pointers.set(e.pointerId, next);
        const dist = this.currentPinch();
        const pts = [...this.pointers.values()];
        const center = { x: ((pts[0]?.x ?? 0) + (pts[1]?.x ?? 0)) / 2, y: ((pts[0]?.y ?? 0) + (pts[1]?.y ?? 0)) / 2 };
        if (this.pinchDistance > 0 && dist > 0) this.zoomBy(dist / this.pinchDistance, center);
        this.pinchDistance = dist;
        this.dragMoved = true;
      }
    });
    const end = (e: PointerEvent): void => {
      const wasDrag = this.dragMoved;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinchDistance = 0;
      stage.style.cursor = this.measureActive ? 'crosshair' : 'grab';
      if (e.type === 'pointerup' && !wasDrag && this.pointers.size === 0) {
        if (this.measureActive) this.measureClick(e);
        else this.select(e);
      }
    };
    this.listen(stage, 'pointerup', end);
    this.listen(stage, 'pointercancel', end);
    this.listen(stage, 'dblclick', () => {
      if (!this.measureActive) this.fitToView();
    });
    this.listen(this.element, 'keydown', (e) => {
      if (e.key !== 'Escape' || !this.measureActive) return;
      e.stopPropagation(); // иначе вместе с линейкой закроется модальное окно вокруг чертежа
      if (this.measureFrom && !this.measureDone) this.resetMeasure();
      else this.stopMeasure();
    });
    const query = this.darkQuery();
    const onScheme = (): void => {
      if (this.themeOption === 'auto') this.themeChanged();
    };
    query?.addEventListener?.('change', onScheme);
    this.cleanup.push(() => query?.removeEventListener?.('change', onScheme));
    const RO = (this.container.ownerDocument.defaultView as unknown as { ResizeObserver?: new (cb: () => void) => { observe(el: Element): void; disconnect(): void } } | null)?.ResizeObserver;
    if (RO) {
      const ro = new RO(() => {
        const before = this.size;
        this.measure();
        if (before.width !== this.size.width || before.height !== this.size.height) {
          this.view = resizeViewBox(this.view, before, this.size);
          if (this.result) this.fitView = this.fit(this.result.viewBox);
          this.applyView(true);
        }
      });
      ro.observe(this.stage);
      this.resizeObserver = ro;
    }
  }

  private currentPinch(): number {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  private select(e: PointerEvent): void {
    // после setPointerCapture e.target всегда сцена, поэтому объект ищем под указателем
    const root = this.container.getRootNode() as Partial<DocumentOrShadowRoot>;
    const target = (root.elementFromPoint?.(e.clientX, e.clientY) ?? e.target) as Element | null;
    const hit = target?.closest?.('[data-id]') ?? null;
    const layerEl = target?.closest?.('[data-layer]') ?? null;
    const p = this.local(e);
    const [sx, sy] = screenToSvg(this.view, this.size, p.x, p.y);
    const flip = this.doc.settings.coordinateSystem === 'cartesian';
    const id = hit?.getAttribute('data-id') ?? null;
    if (this.options.highlightOnSelect) this.highlight(id);
    this.emit({
      type: 'select',
      id,
      layer: layerEl?.getAttribute('data-layer') ?? null,
      point: svgToModel(sx, sy, flip),
    });
  }
}

/**
 * Быстрое подключение без сборщика (Filament / Blade + Alpine.js): `CadBlueprint.mountCadViewer(el, json, { toolbar: true })`.
 * `source` — компактный JSON из БД (строка или объект), документ или байты `.vcad`.
 */
export function mountCadViewer(element: HTMLElement, source: CadViewerSource, options: CadViewerOptions = {}): CadViewer {
  return new CadViewer(element, source, options);
}

import { unzlibSync } from 'fflate';
import { normalizeHexColor } from '../layers/color';
import { CadPlotError } from './errors';
import { luminance, mixHex } from './ink';
import type { InkMapper } from './ink';

/** Что сделать с цветом при печати. Незаданные поля берутся у объекта. */
export interface PlotRule {
  color?: string;
  /** Толщина линии, мм. */
  lineWeight?: number;
  /** Насыщенность краски, 0…100 %. */
  screen?: number;
  grayscale?: boolean;
}

/**
 * Правила печати: номер цвета AutoCAD (1…255) → новый цвет или `PlotRule`. Ключ `'*'` — все остальные цвета,
 * в том числе не из палитры. Обычный JSON, его можно хранить в базе.
 */
export type PlotRules = Readonly<Record<string, string | PlotRule>>;

export interface PlotStyle {
  readonly rules: Readonly<Record<string, Readonly<PlotRule>>>;
  /** Для `renderSvg(doc, { ink })`. */
  readonly ink: InkMapper;
}

export const PLOT_STYLE_PRESETS = Object.freeze({
  /** Светлые экранные цвета заменяются тёмными, читаемыми на белой бумаге. */
  'dark-colors': Object.freeze({
    2: '#7d6900',
    3: '#007850',
    4: '#006e8c',
    7: '#000000',
    32: '#964600',
    52: '#7d6900',
    120: '#007850',
    140: '#005aa0',
  }),
  /** Всё чёрным, как `monochrome.ctb`. */
  monochrome: Object.freeze({ '*': '#000000' }),
}) satisfies Readonly<Record<string, PlotRules>>;

export type PlotStylePresetName = keyof typeof PLOT_STYLE_PRESETS;

/** Имя пресета, правила, готовый стиль или байты файла `.ctb`. */
export type PlotStyleInput = PlotStylePresetName | PlotRules | PlotStyle | Uint8Array | ArrayBuffer;

const RULE_KEYS = new Set(['color', 'lineWeight', 'screen', 'grayscale']);

function parseRule(key: string, raw: unknown): Readonly<PlotRule> {
  const field = `plotStyle[${key}]`;
  const index = Number(key);
  if (key !== '*' && !(Number.isInteger(index) && index >= 1 && index <= 255)) {
    throw new CadPlotError(field, 'key must be a color index 1…255 or "*"');
  }
  if (typeof raw === 'string') return Object.freeze({ color: normalizeHexColor(raw, field) });
  if (raw === null || typeof raw !== 'object') throw new CadPlotError(field, 'must be a color or a rule object');
  const r = raw as PlotRule;
  for (const k of Object.keys(r)) if (!RULE_KEYS.has(k)) throw new CadPlotError(`${field}.${k}`, 'unknown property');
  const rule: PlotRule = {};
  if (r.color !== undefined) rule.color = normalizeHexColor(r.color, `${field}.color`);
  if (r.lineWeight !== undefined) {
    if (!Number.isFinite(r.lineWeight) || r.lineWeight <= 0) throw new CadPlotError(`${field}.lineWeight`, 'must be a positive number');
    rule.lineWeight = r.lineWeight;
  }
  if (r.screen !== undefined) {
    if (!Number.isFinite(r.screen) || r.screen < 0 || r.screen > 100) throw new CadPlotError(`${field}.screen`, 'must be in range 0…100');
    rule.screen = r.screen;
  }
  if (r.grayscale !== undefined) rule.grayscale = r.grayscale === true;
  return Object.freeze(rule);
}

/** Серый той же яркости. */
function toGray(color: string): string {
  const y = luminance(color);
  const v = Math.round((y <= 0.0031308 ? y * 12.92 : 1.055 * y ** (1 / 2.4) - 0.055) * 255);
  return `#${v.toString(16).padStart(2, '0').repeat(3)}`;
}

export function createPlotStyle(rules: PlotRules): PlotStyle {
  const parsed: Record<string, Readonly<PlotRule>> = {};
  for (const [key, raw] of Object.entries(rules)) parsed[key] = parseRule(key, raw);
  const ink: InkMapper = (color, { role, aci }) => {
    // Заливку своим цветом AutoCAD хранит как true color, таблица печати её не трогает
    const rule = role === 'fill' ? undefined : ((aci !== null ? parsed[aci] : undefined) ?? parsed['*']);
    if (!rule) return color;
    let out = rule.color ?? color;
    if (rule.grayscale) out = toGray(out);
    if (rule.screen !== undefined && rule.screen < 100) out = mixHex('#ffffff', out, rule.screen / 100);
    return rule.lineWeight === undefined ? out : { color: out, lineWeight: rule.lineWeight };
  };
  return Object.freeze({ rules: Object.freeze(parsed), ink });
}

const CTB_HEADER = 'PIAFILEVERSION_2.0,CTBVER1';
const CTB_DATA_OFFSET = 60;
const CTB_MAX_BYTES = 1024 * 1024;
const CTB_MAX_UNPACKED_BYTES = 4 * 1024 * 1024;
/** Значения `color`, означающие «цвет объекта»: -1 и 0xC3FFFFFF. */
const OBJECT_COLORS = new Set([0xffffffff, 0xc3ffffff]);

/**
 * Читает таблицу стилей печати AutoCAD `.ctb`: цвет, толщину, оттенки серого и насыщенность.
 * Типы линий, концы линий и узоры заливки пропускаются. Файлы `.stb` не поддерживаются.
 */
export function parseCtb(data: Uint8Array | ArrayBuffer): PlotStyle {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length > CTB_MAX_BYTES) throw new CadPlotError('ctb', 'file is too large');
  const header = String.fromCharCode(...bytes.subarray(0, CTB_DATA_OFFSET));
  if (!header.startsWith(CTB_HEADER)) throw new CadPlotError('ctb', 'not an AutoCAD color-dependent plot style table (.ctb)');
  let text: string;
  try {
    const raw = unzlibSync(bytes.subarray(CTB_DATA_OFFSET), { out: new Uint8Array(CTB_MAX_UNPACKED_BYTES) });
    text = '';
    for (let i = 0; i < raw.length; i += 8192) text += String.fromCharCode(...raw.subarray(i, i + 8192));
  } catch {
    throw new CadPlotError('ctb', 'the file is damaged');
  }

  const weights = new Map<number, number>();
  const styles = new Map<number, Map<string, string>>();
  let path: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (s.endsWith('{') && !s.includes('=')) path.push(s.slice(0, -1));
    else if (s === '}') path = path.slice(0, -1);
    else {
      const eq = s.indexOf('=');
      if (eq < 0) continue;
      const [key, value] = [s.slice(0, eq), s.slice(eq + 1)];
      if (path[0] === 'custom_lineweight_table') weights.set(Number(key), Number(value));
      else if (path[0] === 'plot_style' && path.length === 2) {
        const aci = Number(path[1]) + 1;
        let style = styles.get(aci);
        if (!style) styles.set(aci, (style = new Map()));
        style.set(key, value);
      }
    }
  }
  if (styles.size === 0) throw new CadPlotError('ctb', 'the file has no plot styles');

  const rules: Record<string, PlotRule> = {};
  for (const [aci, style] of styles) {
    if (aci < 1 || aci > 255) continue;
    const int = (key: string, fallback: number): number => {
      const v = Number.parseInt(style.get(key) ?? '', 10);
      return Number.isFinite(v) ? v : fallback;
    };
    const rule: PlotRule = {};
    const color = int('color', -1) >>> 0;
    if (!OBJECT_COLORS.has(color)) rule.color = `#${(color & 0xffffff).toString(16).padStart(6, '0')}`;
    const weight = weights.get(int('lineweight', 0)) ?? 0;
    if (weight > 0) rule.lineWeight = weight;
    const screen = int('screen', 100);
    if (screen >= 0 && screen < 100) rule.screen = screen;
    if ((int('color_policy', 1) & 2) !== 0) rule.grayscale = true;
    if (Object.keys(rule).length > 0) rules[aci] = rule;
  }
  return createPlotStyle(rules);
}

export function resolvePlotStyle(input: PlotStyleInput): PlotStyle {
  if (typeof input === 'string') {
    const preset = Object.prototype.hasOwnProperty.call(PLOT_STYLE_PRESETS, input) ? PLOT_STYLE_PRESETS[input] : undefined;
    if (!preset) throw new CadPlotError('plotStyle', `unknown preset "${input}"`);
    return createPlotStyle(preset);
  }
  if (input instanceof Uint8Array || input instanceof ArrayBuffer) return parseCtb(input);
  if ('ink' in input && typeof input.ink === 'function') return input as PlotStyle;
  return createPlotStyle(input as PlotRules);
}

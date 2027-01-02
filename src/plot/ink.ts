import { aciToHex } from '../dxf/aci';
import { hexToRgb, normalizeHexColor } from '../layers/color';

/** `stroke` — линии, текст и сплошная заливка цветом объекта; `fill` — фон штриховки и заливка своим цветом. */
export type InkRole = 'stroke' | 'fill';

export interface InkInfo {
  readonly role: InkRole;
  /** Индекс AutoCAD, если цвет точно совпадает с палитрой ACI; для произвольного цвета `null`. */
  readonly aci: number | null;
}

export interface InkResult {
  readonly color: string;
  /** Толщина линии, мм на бумаге; не задана — как у объекта. */
  readonly lineWeight?: number;
}

/** Замена цвета при выводе. Документ не меняется. */
export type InkMapper = (color: string, info: InkInfo) => string | InkResult;

let reverse: Map<string, number> | null = null;

/** Индекс ACI для цвета из палитры или `null`. Чёрный и белый — это 7. */
export function exactAci(color: string): number | null {
  if (!reverse) {
    reverse = new Map([['#ffffff', 7]]);
    for (let i = 1; i <= 255; i++) {
      const hex = aciToHex(i) as string;
      if (!reverse.has(hex)) reverse.set(hex, i);
    }
  }
  return reverse.get(color.toLowerCase()) ?? null;
}

const toHex = (rgb: readonly number[]): string =>
  `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

export function mixHex(a: string, b: string, t: number): string {
  const y = hexToRgb(b);
  return toHex(hexToRgb(a).map((v, i) => v + ((y[i] as number) - v) * t));
}

/** Относительная яркость по WCAG, 0…1. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Фон тёмной темы: как пространство модели в AutoCAD. */
export const DARK_BACKGROUND = '#212830';
/** Ниже этого контраста тонкая линия на экране теряется. */
const MIN_CONTRAST = 3;
/** До этого контраста высветляются цвета, не прошедшие порог. */
const TARGET_CONTRAST = 4.5;
/** Яркость фона под линиями: выше неё теряются высветленные цвета. */
const MAX_FILL_LUMINANCE = 0.04;

/**
 * Цвета для чертежа на тёмном экране, как в AutoCAD: чёрный становится белым, яркие цвета остаются.
 * Слишком тёмные цвета высветляются, светлые заливки темнеют, чтобы на них читался белый текст.
 */
export function createDarkInk(background: string = DARK_BACKGROUND): InkMapper {
  const bg = normalizeHexColor(background, 'background');
  const cache = new Map<string, string>();

  const stroke = (color: string): string => {
    if (contrastRatio(color, bg) >= MIN_CONTRAST) return color;
    const rgb = hexToRgb(color);
    if (Math.max(...rgb) - Math.min(...rgb) <= 16) return toHex(rgb.map((v) => 255 - v)); // серые зеркально
    for (let t = 0.1; t < 1; t += 0.1) {
      const lighter = mixHex(color, '#ffffff', t);
      if (contrastRatio(lighter, bg) >= TARGET_CONTRAST) return lighter;
    }
    return '#ffffff';
  };
  const fill = (color: string): string => {
    const y = luminance(color);
    if (y < 0.03) return stroke(color);
    for (let t = 0; t < 1; t += 0.05) {
      const darker = mixHex(color, bg, t);
      if (luminance(darker) <= MAX_FILL_LUMINANCE) return darker;
    }
    return bg;
  };

  return (color, { role }) => {
    const key = `${role}${color}`;
    let out = cache.get(key);
    if (out === undefined) {
      out = role === 'fill' ? fill(color) : stroke(color);
      cache.set(key, out);
    }
    return out;
  };
}

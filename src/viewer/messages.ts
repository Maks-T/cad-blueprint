export type CadViewerLocale = 'en' | 'ru';

export interface CadViewerMessages {
  fit: string;
  zoomIn: string;
  zoomOut: string;
  measure: string;
  layers: string;
  showAllLayers: string;
  sheet: string;
  theme: string;
  downloadSvg: string;
  downloadDxf: string;
  empty: string;
  error: string;
  units: Record<'mm' | 'cm' | 'm' | 'inch', string>;
}

export const VIEWER_MESSAGES: Readonly<Record<CadViewerLocale, CadViewerMessages>> = {
  en: {
    fit: 'Fit to view',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    measure: 'Measure distance',
    layers: 'Layers',
    showAllLayers: 'Show all',
    sheet: 'Sheet',
    theme: 'Dark screen',
    downloadSvg: 'Download SVG',
    downloadDxf: 'Download DXF',
    empty: 'No drawing yet',
    error: 'The drawing cannot be displayed',
    units: { mm: 'mm', cm: 'cm', m: 'm', inch: 'in' },
  },
  ru: {
    fit: 'Вписать в окно',
    zoomIn: 'Приблизить',
    zoomOut: 'Отдалить',
    measure: 'Измерить расстояние',
    layers: 'Слои',
    showAllLayers: 'Показать все',
    sheet: 'Лист',
    theme: 'Тёмный экран',
    downloadSvg: 'Скачать SVG',
    downloadDxf: 'Скачать DXF',
    empty: 'Чертежа пока нет',
    error: 'Не удалось показать чертёж',
    units: { mm: 'мм', cm: 'см', m: 'м', inch: 'дюйм' },
  },
};

/** Язык: явно заданный, иначе ближайший атрибут `lang` страницы; всё, кроме русского, — английский. */
export function detectLocale(element: Element, explicit?: string | null): CadViewerLocale {
  const root = element.getRootNode?.();
  const host = root && 'host' in root ? (root as ShadowRoot).host : null;
  const lang = explicit ?? (element.closest('[lang]') ?? host?.closest('[lang]'))?.getAttribute('lang') ?? 'en';
  return /^ru\b/i.test(lang) ? 'ru' : 'en';
}

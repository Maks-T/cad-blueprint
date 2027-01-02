import { zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  CadDocument,
  CadPlotError,
  aciToHex,
  contrastRatio,
  createDarkInk,
  createPlotStyle,
  dimLinear,
  exactAci,
  line,
  parseCtb,
  rect,
  renderSvg,
  resolvePlotStyle,
  text,
} from '../src';

/** Минимальный `.ctb` в том виде, в каком его пишет AutoCAD. */
function makeCtb(styles: Record<number, Record<string, string | number>>): Uint8Array {
  const body =
    'description="Test\naci_table_available=TRUE\nscale_factor=1.0\naci_table{\n 0="Color_1\n}\nplot_style{\n' +
    Object.entries(styles)
      .map(([aci, s]) => {
        const all = { name: `"Color_${aci}`, color: -1, color_policy: 1, screen: 100, lineweight: 0, ...s };
        return ` ${Number(aci) - 1}{\n${Object.entries(all).map(([k, v]) => `  ${k}=${v}\n`).join('')} }\n`;
      })
      .join('') +
    '}\ncustom_lineweight_table{\n 0=0.000000\n 1=0.050000\n 6=0.180000\n}\n\0';
  const packed = zlibSync(new TextEncoder().encode(body));
  const header = new TextEncoder().encode('PIAFILEVERSION_2.0,CTBVER1,compress\r\npmzlibcodec');
  const out = new Uint8Array(60 + packed.length);
  out.set(header);
  out.set(packed, 60);
  return out;
}

const signed = (argb: number): number => argb | 0;

describe('plot styles', () => {
  it('reads colors, lineweights, screening and grayscale from a .ctb file', () => {
    const style = parseCtb(
      makeCtb({
        1: { color: signed(0xc3ffffff) },
        2: { color: signed(0xc37d6900) },
        52: { color: signed(0xc37d6900), lineweight: 6 },
        8: { screen: 50 },
        5: { color_policy: 3 },
      }),
    );
    expect(style.rules).toEqual({
      2: { color: '#7d6900' },
      52: { color: '#7d6900', lineWeight: 0.18 },
      8: { screen: 50 },
      5: { grayscale: true },
    });
    const info = (aci: number) => ({ role: 'stroke' as const, aci });
    expect(style.ink('#ff0000', info(1))).toBe('#ff0000');
    expect(style.ink('#ffff00', info(2))).toBe('#7d6900');
    expect(style.ink('#808080', info(8))).toBe('#c0c0c0');
    expect(style.ink('#0000ff', info(5))).toMatch(/^#(..)\1\1$/);
  });

  it('rejects foreign, damaged and invalid input', () => {
    expect(() => parseCtb(new Uint8Array(100))).toThrow(CadPlotError);
    const broken = makeCtb({ 1: {} });
    broken.fill(0xff, 62);
    expect(() => parseCtb(broken)).toThrow(CadPlotError);
    expect(() => createPlotStyle({ 300: '#000000' })).toThrow(CadPlotError);
    expect(() => createPlotStyle({ 1: { lineWeight: -1 } })).toThrow(CadPlotError);
    expect(() => resolvePlotStyle('toString' as never)).toThrow(CadPlotError);
  });

  it('does not unpack a small file into unlimited memory', () => {
    const bomb = zlibSync(new Uint8Array(40 * 1024 * 1024));
    const file = new Uint8Array(60 + bomb.length);
    file.set(new TextEncoder().encode('PIAFILEVERSION_2.0,CTBVER1,compress\r\npmzlibcodec'));
    file.set(bomb, 60);
    expect(() => parseCtb(file)).toThrow(CadPlotError);
  });

  it('recolors layers, entities, text, hatches and dimensions; true color stays', () => {
    const doc = new CadDocument();
    doc.layers.create('Y', { color: '#ffff00', dxfColorIndex: 2, hatch: { spacing: 3, angle: 45 } });
    doc.addSheet('A', [
      rect(0, 0, 100, 50, { layer: 'Y', fill: 'hatch' }),
      line([0, 0], [100, 50], { color: '#123456' }),
      text([0, 0], 'note', { layer: 'Y' }),
      dimLinear([0, 0], [100, 0], { layer: 'Y', offset: 10 }),
    ]);
    const before = renderSvg(doc);
    expect(before).toContain('#ffff00');
    const svg = renderSvg(doc, { ink: resolvePlotStyle('dark-colors').ink });
    expect(svg).not.toContain('#ffff00');
    expect(svg).toContain('#7d6900');
    expect(svg).toContain('#123456');
    expect(renderSvg(doc)).toBe(before); // документ не изменился
    const mono = renderSvg(doc, { ink: resolvePlotStyle('monochrome').ink });
    expect(mono.match(/#[0-9a-f]{6}/g)?.every((c) => c === '#000000')).toBe(true);
  });

  it('uses the explicit layer index when several indexes share one color', () => {
    const doc = new CadDocument();
    doc.layers.create('L', { color: aciToHex(50) as string, dxfColorIndex: 50 });
    doc.addSheet('A', [line([0, 0], [10, 0], { layer: 'L' })]);
    expect(renderSvg(doc, { ink: createPlotStyle({ 2: '#111111', 50: '#222222' }).ink })).toContain('#222222');
  });

  it('applies the plot lineweight over the entity lineweight', () => {
    const doc = new CadDocument();
    doc.layers.create('L', { color: '#ff0000' });
    doc.addSheet('A', [line([0, 0], [10, 0], { layer: 'L', lineWeight: 1 })]);
    const widths = (svg: string) => svg.match(/style="stroke-width:([\d.]+)"/)?.[1];
    expect(Number(widths(renderSvg(doc, { ink: createPlotStyle({ 1: { lineWeight: 0.5 } }).ink })))).toBeCloseTo(Number(widths(renderSvg(doc))) / 2);
  });
});

describe('dark ink', () => {
  const ink = createDarkInk();
  const on = (c: string, role: 'stroke' | 'fill' = 'stroke') => ink(c, { role, aci: exactAci(c) }) as string;

  it('turns black into white, keeps bright colors, lifts dark ones', () => {
    expect(on('#000000')).toBe('#ffffff');
    for (const c of ['#ffff00', '#00ffff', '#00ff00', '#ffffff']) expect(on(c)).toBe(c);
    for (let i = 1; i <= 255; i++) expect(contrastRatio(on(aciToHex(i) as string), '#212830')).toBeGreaterThanOrEqual(3);
  });

  it('darkens light fills so that white text stays readable', () => {
    for (const c of ['#ffffff', '#f1f5f9', '#ffff00', '#808080']) expect(contrastRatio(on(c, 'fill'), '#ffffff')).toBeGreaterThan(4.5);
  });
});

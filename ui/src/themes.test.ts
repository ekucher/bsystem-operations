import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PALETTES } from './palettes';

type Tokens = Record<string, string>;
const read = (name: string) => readFileSync(`src/${name}`, 'utf8');
const tokens = (css: string, selector: string): Tokens => {
  const from = css.indexOf(selector);
  expect(from, selector).toBeGreaterThanOrEqual(0);
  return Object.fromEntries([...css.slice(css.indexOf('{', from), css.indexOf('}', from)).matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map(([, k, v]) => [k, v]));
};
const app = read('app.css');
const themes = read('themes.css');

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const SURFACES = ['bg', 'surface', 'surface-2'];
const on = (names: string[], surfaces: string[]) => names.flatMap((name) => surfaces.map((surface) => [name, surface]));
// WCAG AA: текст 4,5; рамки, кружечки й фокус 3.
const TEXT = [
  ...on(['text', 'text-muted', 'accent', 'accent-hover', 'critical-text', 'warning-text', 'success-text'], SURFACES),
  ...on(['tag-0', 'tag-1', 'tag-2', 'tag-3', 'tag-4', 'tag-5'], ['surface']),
  ['accent-contrast', 'accent'], ['accent-contrast', 'accent-hover'], ['header-text', 'header-bg'], ['header-muted', 'header-bg'],
  ['critical-text', 'critical-bg'], ['warning-text', 'warning-bg'], ['success-text', 'success-bg'],
];
const SHAPES = [...on(['border-strong', 'focus', 'dot-ok', 'dot-warn', 'dot-bad'], ['bg', 'surface']), ['focus-header', 'header-bg']];
const STATE = /^(critical|warning|success|dot|tag)-/;

describe.each(PALETTES.flatMap(([id]) => (['light', 'dark'] as const).map((mode) => [id, mode] as const)))('тема %s, %s', (id, mode) => {
  const own = tokens(themes, `[data-palette='${id}'][data-theme='${mode}']`);
  const all: Tokens = { ...tokens(app, ":root, :root[data-theme='light']"), ...(mode === 'dark' && tokens(app, ":root[data-theme='dark']")), ...own };

  it('текст і позначки читаються', () => {
    const weak = [[TEXT, 4.5], [SHAPES, 3]].flatMap(([pairs, min]) => (pairs as string[][])
      .filter(([a, b]) => !(contrast(all[a], all[b]) >= (min as number)))
      .map(([a, b]) => `${a} на ${b}: ${contrast(all[a], all[b]).toFixed(2)}`));
    expect(weak).toEqual([]);
  });

  it('набір змінних повний, кольорів стану не змінює', () => {
    expect(Object.keys(own)).toEqual(Object.keys(tokens(themes, "[data-palette='emerald'][data-theme='light']")));
    expect(Object.keys(own).filter((name) => STATE.test(name))).toEqual([]);
  });
});

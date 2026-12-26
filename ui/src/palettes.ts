// Кольорові теми; самі кольори — у themes.css.
export const PALETTES = [
  ['emerald', 'Смарагд'], ['ocean', 'Океан'], ['graphite', 'Графіт'], ['plum', 'Слива'], ['sand', 'Пісок'], ['contrast', 'Контрастна'],
] as const;
export type Palette = (typeof PALETTES)[number][0];
export const DEFAULT_PALETTE: Palette = 'emerald';
export const toPalette = (value: unknown): Palette => PALETTES.find(([id]) => id === value)?.[0] ?? DEFAULT_PALETTE;

// Розмір шрифту; множники — в app.css.
export const FONT_SIZES = [['small', 'Дрібний'], ['normal', 'Звичайний'], ['large', 'Більший'], ['huge', 'Найбільший']] as const;
export type FontSize = (typeof FONT_SIZES)[number][0];
export const DEFAULT_FONT_SIZE: FontSize = 'normal';
export const toFontSize = (value: unknown): FontSize => FONT_SIZES.find(([id]) => id === value)?.[0] ?? DEFAULT_FONT_SIZE;

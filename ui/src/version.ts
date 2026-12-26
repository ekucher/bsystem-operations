export const newestVersion = (versions: { version: string | null }[]): string | null =>
  versions.reduce<string | null>((best, { version }) => (version && (!best || compareVersions(version, best) > 0) ? version : best), null);

// Порівняння версій Toolkit: кандидат (5.3.0-rc.4) нижчий за випуск 5.3.0.
export function compareVersions(a: string, b: string): number {
  const [coreA, ...preA] = a.split('-');
  const [coreB, ...preB] = b.split('-');
  const numeric = (x: string, y: string) => x.localeCompare(y, 'en', { numeric: true });
  return numeric(coreA, coreB) || (preA.length && preB.length ? numeric(preA.join('-'), preB.join('-')) : preB.length - preA.length);
}

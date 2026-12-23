export function formatTimestamp(value: string | null): string {
  return value ? new Date(value).toLocaleString('uk-UA') : '—';
}

export function formatShortTime(value: string): string {
  return new Date(value).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

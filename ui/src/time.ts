export function formatTimestamp(value: string | null): string {
  return value ? new Date(value).toLocaleString('uk-UA') : '—';
}

export function formatShortTime(value: string): string {
  const date = new Date(value);
  return date.toLocaleString('uk-UA', {
    day: '2-digit',
    month: '2-digit',
    // Дата з іншого року без року виглядала б недавньою.
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

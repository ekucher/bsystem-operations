// Контейнер працює в UTC, а читачі — в Україні, тож пояс задано явно.
// Частини збираються вручну: роздільник дати й часу залежить від версії ICU.
const KYIV_TIME = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// null — часу немає або його не розібрати (format() на такому кидає виняток,
// і черга каналу застрягла б).
export function kyivTime(iso: string | null): string | null {
  const ms = Date.parse(iso ?? '');
  if (Number.isNaN(ms)) {
    return null;
  }
  const parts = Object.fromEntries(KYIV_TIME.formatToParts(ms).map(({ type, value }) => [type, value]));
  return `${parts.day}.${parts.month}.${parts.year} ${parts.hour}:${parts.minute}`;
}

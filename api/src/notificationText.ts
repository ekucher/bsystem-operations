// Текст від закладу — чужий: перед записом у базу з нього прибираються
// керівні, bidi- й невидимі символи (ZWJ лишається для емодзі), а перед
// відправкою рядки знешкоджує plainLine().
export function cleanText(value: string): string {
  return value
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/(?![\n\u200D])[\p{Cc}\p{Cf}\p{Cs}]/gu, '')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\s+$/g, '');
}

export function cleanLine(value: string): string {
  return cleanText(value).replace(/\s+/g, ' ').trim();
}

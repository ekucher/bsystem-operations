import { describe, expect, it } from 'vitest';
import { DESTINATIONS, MAX_LENGTH, messengerOf } from './alertChannels.js';
import { formatDigest, formatNotification, type Message } from './notificationMessage.js';
import { cleanLine, cleanText } from './notificationText.js';

const AT = '2026-12-25T10:00:00.000Z';
const NOW = new Date(AT);
const message = (overrides: Partial<Message> = {}): Message => ({
  institution_name: 'Заклад',
  institution_code: '00000000',
  hostname: 'SRV-01',
  severity: 'CRITICAL',
  title: 'збій копії',
  text: 'Потрібна дія: перевірити диск\nЖурнал: C:\\BRAVO\\LOGS\\a_b.log',
  test: 0,
  occurred_at: AT,
  ...overrides,
});

describe('formatNotification', () => {
  it('заголовок — із реєстру: значок, заклад, сервер, операція', () => {
    expect(formatNotification(message(), 'slack-general', NOW)).toBe(
      '🚨 Заклад · SRV-01: збій копії\nПотрібна дія: перевірити диск\nЖурнал: C:\\BRAVO\\LOGS\\a_b.log',
    );
    expect(formatNotification(message(), 'discord', NOW)).toBe(
      '**🚨 Заклад · SRV-01\\: збій копії**\nПотрібна дія\\: перевірити диск\nЖурнал\\: C\\:\\\\BRAVO\\\\LOGS\\\\a\\_b.log',
    );
  });

  it('без назви закладу — його код; перевірне повідомлення має свій значок', () => {
    const text = formatNotification(message({ institution_name: null, test: 1 }), 'telegram', NOW);
    expect(text.split('\n')[0]).toBe('🔔 00000000 · SRV-01: збій копії');
  });

  it('запізнення понад 15 хв позначено київським часом', () => {
    const at = (minutes: number) => formatNotification(message(), 'slack', new Date(NOW.getTime() + minutes * 60_000));
    expect(at(15)).not.toContain('затримкою');
    expect(at(16).split('\n').at(-1)).toBe('Сталося 25.12.2026 12:00; надіслано із затримкою.');
  });

  const HOSTILE = '@everyone <@1> [x](https://evil.test) **b** ||s|| `c` www.evil.test\n# h\n> q\n- l';
  it('Discord і Teams: чужий текст не стає розміткою чи згадкою', () => {
    for (const channel of ['discord', 'discord-general', 'teams'] as const) {
      const body = formatNotification(message({ title: cleanLine(HOSTILE), text: HOSTILE }), channel, NOW).split('\n').slice(1).join('\n');
      expect(body).toBe(
        '@\u200Beveryone \\<@\u200B1\\> \\[x\\]\\(https\\://evil.test\\) \\*\\*b\\*\\* \\|\\|s\\|\\| \\`c\\` www.evil.test\n\\# h\n\\> q\n\\- l',
      );
    }
  });

  it('решта месенджерів: посилання й голий домен розірвано, шлях до файлу — ні', () => {
    const text = 'https://evil.test www.evil.test evil.test/x a@b.example 5.4.0 C:\\BRAVO LOGS\\my.log';
    for (const channel of ['slack', 'slack-general', 'telegram', 'viber'] as const) {
      const body = formatNotification(message({ text }), channel, NOW).split('\n')[1];
      expect(body).not.toMatch(/:\/\/|evil\.test|@b/);
      expect(body).toContain('5.4.0 C:\\BRAVO LOGS\\my.log');
    }
  });

  const LONG = ['Потрібна дія: ' + '_'.repeat(400), ...Array.from({ length: 40 }, (_, i) => `рядок ${i} ${'*'.repeat(20)}`)];
  it.each([
    ['середину вкорочено', message({ title: '_'.repeat(200), text: [...LONG, 'Журнал: C:\\LOGS\\a.log'].join('\n').slice(-1800) })],
    ['усе — один рядок', message({ text: '_'.repeat(1800) })],
    ['лише журнал задовгий', message({ text: `дія\nЖурнал: ${'\\'.repeat(1700)}` })],
    ['дія й журнал задовгі', message({ text: `${'😀'.repeat(400)}\nсередина\nЖурнал: ${'_'.repeat(900)}` })],
    ['без журналу', message({ text: LONG.join('\n').slice(0, 1800) })],
    ['довгі назви', message({ institution_name: '_'.repeat(255), hostname: '_'.repeat(255), title: '_'.repeat(200), text: '_'.repeat(1800) })],
  ])('після екранування вміщується в межу: %s', (_name, long) => {
    const late = new Date(NOW.getTime() + 3_600_000);
    for (const channel of DESTINATIONS) {
      const max = MAX_LENGTH[messengerOf(channel)];
      const text = formatNotification(long, channel, late);
      expect(text.length).toBeLessThanOrEqual(max);
      expect(text).toMatch(/надіслано із затримкою\.$/);
      expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      if (long.text.includes('Журнал:')) {
        expect(text).toContain('\nЖурнал');
      }
    }
  });

  it('вкорочене зберігає дію, журнал і показує, що щось пропущено', () => {
    const text = formatNotification(message({ text: [...LONG, 'Журнал: C:\\a.log'].join('\n') }), 'discord', NOW);
    const lines = text.split('\n');
    expect(lines[1]).toMatch(/^Потрібна дія\\: (\\_){400}$/);
    expect(lines.at(-2)).toMatch(/…$/);
    expect(lines.at(-1)).toBe('Журнал\\: C\\:\\\\a.log');
    expect(text.length).toBeGreaterThan(1900);
  });
});

it('зведення називає сервер, кількість і найгірше', () => {
  expect(formatDigest(message(), ['SUCCESS', 'ERROR', 'SUCCESS'], 'slack').split('\n')).toEqual([
    '❌ Заклад · SRV-01: ще 3 повідомлення у дашборді',
    'Сервер надсилає забагато повідомлень, тож решту зібрано тут.',
    'Серед них — помилок: 1 · успішних: 2',
  ]);
  expect(formatDigest(message(), Array(5).fill('WARNING'), 'slack')).toContain('ще 5 повідомлень');
  expect(formatDigest(message(), Array(21).fill('WARNING'), 'slack')).toContain('ще 21 повідомлення');
});

describe('очищення тексту', () => {
  it('прибирає керівні, bidi-, невидимі символи й зайві переноси', () => {
    expect(cleanText('\n a\u0000\u202eb\u200b\u2066\ufeff\tc  \r\n\r\n\r\n\r\nd\u2028e\ud800 \n')).toBe(' ab c\n\nd\ne');
    expect(cleanText('👨‍👩‍👧 ⚠️ її')).toBe('👨‍👩‍👧 ⚠️ її');
    expect(cleanLine(' a\n\n b ')).toBe('a b');
  });
});

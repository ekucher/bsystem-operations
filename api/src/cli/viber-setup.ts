#!/usr/bin/env node
// Одноразова реєстрація вебхука: без неї Viber не приймає повідомлень у
// канал. Адреса потрібна публічна, тож її дає оператор.
//
// Usage: node dist/cli/viber-setup.js https://<публічна адреса, що відповідає 200> [назва каналу з ALERT_GROUP_WEBHOOKS]
import { AlertDeliveryError, callViber } from '../alertChannels.js';
import { ConfigError, loadConfig, type AppConfig } from '../config.js';

const HINTS: Record<number, string> = {
  1: 'Viber не прийняв адресу: потрібні публічний HTTPS з офіційним сертифікатом і відповідь 200 на POST.',
  2: 'Viber не прийняв токен каналу: перевірте його в .env.',
};

// Без назви — спільний канал, з назвою — канал групи колег.
export function viberToken(config: Pick<AppConfig, 'alertTargets' | 'alertGroupWebhooks'>, name?: string): string | undefined {
  if (name === undefined) {
    return config.alertTargets.viber?.authToken;
  }
  const channel = config.alertGroupWebhooks.find((hook) => hook.messenger === 'viber' && hook.name === name.normalize('NFC'));
  return channel && 'authToken' in channel ? channel.authToken : undefined;
}

export async function setupViber(webhookUrl: string | undefined, authToken: string | undefined): Promise<string | null> {
  if (!authToken) {
    return 'Токен цього каналу Viber не задано в .env: VIBER_AUTH_TOKEN для спільного, viber:Назва=токен у ALERT_GROUP_WEBHOOKS для групи.';
  }
  if (!webhookUrl || !URL.canParse(webhookUrl) || new URL(webhookUrl).protocol !== 'https:') {
    return 'Вкажіть публічну адресу https://...';
  }
  try {
    await callViber('set_webhook', authToken, { url: webhookUrl });
    return null;
  } catch (err) {
    if (err instanceof AlertDeliveryError) {
      return HINTS[err.status ?? -1] ?? err.message;
    }
    throw err;
  }
}

async function main(): Promise<void> {
  const problem = await setupViber(process.argv[2], viberToken(loadConfig(), process.argv[3]));
  if (problem) {
    // eslint-disable-next-line no-console
    console.error(problem);
    process.exitCode = 1;
    return;
  }
  // eslint-disable-next-line no-console
  console.log('Viber зареєстровано. Надішліть перевірне повідомлення зі сторінки «Налаштування → Сповіщення».');
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('/cli/viber-setup.js')) {
  main().catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.error(err instanceof ConfigError ? err.message : err);
    process.exitCode = 1;
  });
}

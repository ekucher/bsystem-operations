#!/usr/bin/env node
// Одноразова реєстрація вебхука: без неї Viber не приймає повідомлень у
// канал. Адреса потрібна публічна, тож її дає оператор.
//
// Usage: node dist/cli/viber-setup.js https://<публічна адреса, що відповідає 200>
import { AlertDeliveryError, callViber } from '../alertChannels.js';
import { ConfigError, loadConfig } from '../config.js';

const HINTS: Record<number, string> = {
  1: 'Viber не прийняв адресу: потрібні публічний HTTPS з офіційним сертифікатом і відповідь 200 на POST.',
  2: 'Хибний VIBER_AUTH_TOKEN.',
};

export async function setupViber(webhookUrl: string | undefined, authToken: string | undefined): Promise<string | null> {
  if (!authToken) {
    return 'VIBER_AUTH_TOKEN не задано в .env.';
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
  const problem = await setupViber(process.argv[2], loadConfig().alertTargets.viber?.authToken);
  if (problem) {
    // eslint-disable-next-line no-console
    console.error(problem);
    process.exitCode = 1;
    return;
  }
  // eslint-disable-next-line no-console
  console.log('Viber зареєстровано. Надішліть перевірне повідомлення зі сторінки «Сповіщення».');
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('/cli/viber-setup.js')) {
  main().catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.error(err instanceof ConfigError ? err.message : err);
    process.exitCode = 1;
  });
}

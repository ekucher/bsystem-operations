#!/usr/bin/env node
// Обслуговування локальних облікових записів: зміна пароля, вимкнення,
// перелік. Запуск: `node dist/cli/manage-user.js <команда>` або
// `npm run manage-user --workspace=api -- <команда>`. Пароль аргументом не
// приймається: лише запит із вимкненим відлунням або stdin.
import { loadConfig } from '../config.js';
import { openDb } from '../db.js';
import { OperationsRepository } from '../repository.js';
import { promptNewPassword, readPipedPassword } from './password.js';
import { runUserCommand } from './userCommands.js';

async function main(): Promise<void> {
  const repository = new OperationsRepository(openDb(loadConfig().dbPath));
  process.exitCode = await runUserCommand(process.argv.slice(2), repository, {
    readPassword: () => (process.stdin.isTTY ? promptNewPassword() : readPipedPassword(process.stdin)),
    // eslint-disable-next-line no-console
    out: (line) => console.log(line),
    // eslint-disable-next-line no-console
    err: (line) => console.error(line),
  });
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error((err as Error).message);
  process.exitCode = 1;
});

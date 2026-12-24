// Команди manage-user без прив'язки до process — щоб їх можна було тестувати.
import { hashPassword } from '../crypto.js';
import type { OperationsRepository } from '../repository.js';
import { NewPassword } from '../schemas.js';

export interface UserCommandIo {
  readPassword: () => Promise<string>;
  out: (line: string) => void;
  err: (line: string) => void;
}

export const USAGE =
  'Usage: manage-user set-password <username> | disable <username> | list\n' +
  '(set-password asks for the password, or reads it from stdin when piped)';

// Повертає код виходу: 0 успіх, 1 помилка.
export async function runUserCommand(
  argv: string[],
  repository: OperationsRepository,
  io: UserCommandIo,
): Promise<number> {
  const [command, username, ...rest] = argv;
  if (command === 'list' && username === undefined) {
    for (const user of repository.listUsers()) {
      io.out(`${user.username}\t${user.role}\t${user.disabled_at === null ? 'active' : 'disabled'}`);
    }
    return 0;
  }
  if ((command !== 'set-password' && command !== 'disable') || !username || rest.length > 0) {
    io.err(USAGE);
    return 1;
  }
  const user = repository.getUserByUsername(username);
  if (!user) {
    io.err(`User '${username}' not found.`);
    return 1;
  }
  if (command === 'disable') {
    if (repository.disableUser(user.id, new Date().toISOString()) === 'last_admin') {
      io.err(`User '${username}' is the last active administrator and cannot be disabled.`);
      return 1;
    }
    io.out(`Disabled user '${username}'.`);
    return 0;
  }
  const policyCheck = NewPassword.safeParse(await io.readPassword());
  if (!policyCheck.success) {
    io.err(policyCheck.error.issues.map((issue) => issue.message).join(' '));
    return 1;
  }
  repository.setUserPassword(user.id, await hashPassword(policyCheck.data));
  io.out(`Password updated for user '${username}'.`);
  return 0;
}

// Зчитування пароля для CLI облікових записів (create-admin, manage-user).
const CTRL_C = '\x03';
const CTRL_D = '\x04';
const BACKSPACE = '\x7f';

// Reads a password from stdin with echo disabled, so it never appears on
// the terminal, in shell history, or in scrollback. Requires an
// interactive TTY (raw mode) — a piped/non-interactive stdin has no
// terminal to mute, so callers without a TTY pass the password another way.
function promptHiddenPassword(promptText: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      reject(new Error('stdin is not a TTY — pass --password explicitly for non-interactive use.'));
      return;
    }
    process.stdout.write(promptText);
    stdin.resume();
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    let input = '';
    const cleanup = (): void => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
    };
    // A terminal delivers a PASTED password as a single `data` event
    // containing every character of the paste at once, not one event per
    // keystroke — a handler that treats `chunk` as exactly one character
    // (the original bug here: a `switch (chunk)` that only matched
    // whole-string special values) silently mishandles a pasted password:
    // an embedded Enter/backspace/Ctrl-C/Ctrl-D anywhere but the very last
    // position was missed entirely, and the paste got appended to `input`
    // verbatim, newline and all. Iterate character by character so every
    // control character is recognized wherever it falls within the chunk.
    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        switch (ch) {
          case '\n':
          case '\r':
          case CTRL_D:
            cleanup();
            process.stdout.write('\n');
            resolve(input);
            return;
          case CTRL_C:
            cleanup();
            process.stdout.write('\n');
            reject(new Error('aborted'));
            return;
          case BACKSPACE:
          case '\b':
            input = input.slice(0, -1);
            break;
          default:
            input += ch;
        }
      }
    };
    stdin.on('data', onData);
  });
}

// Інтерактивний запит нового пароля з підтвердженням.
export async function promptNewPassword(): Promise<string> {
  const first = await promptHiddenPassword('Password: ');
  const second = await promptHiddenPassword('Confirm password: ');
  if (first !== second) {
    throw new Error('Passwords do not match.');
  }
  return first;
}

// Пароль, переданий каналом (`... | manage-user set-password X`): перший
// рядок без BOM і символу кінця рядка.
export async function readPipedPassword(input: AsyncIterable<Buffer | string>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of input) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)[0];
}

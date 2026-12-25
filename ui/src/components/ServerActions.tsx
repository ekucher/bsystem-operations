import { useState } from 'react';
import { ApiError, reissueServerKey, revokeServer } from '../api';
import type { ServerSummary } from '../types';

type Action = 'reissue' | 'revoke';

const TITLES: Record<Action, string> = { reissue: 'Перевидати ключ', revoke: 'Відкликати' };

function consequence(action: Action, server: ServerSummary): string {
  if (action === 'revoke') {
    return server.status === 'pending'
      ? 'Заявку буде відхилено: сервер не зможе надсилати події. Повернути його можна кнопкою «Перевидати ключ».'
      : 'Ключ сервера перестане діяти одразу: події, стан служб і сигнали зв’язку з нього більше не прийматимуться, а сповіщень про нього не буде. Резервні копії на сервері створюватимуться й надалі. Історія подій збережеться. Повернути сервер можна кнопкою «Перевидати ключ».';
  }
  return server.status === 'revoked'
    ? 'Сервер знову стане підтвердженим, і агент сам забере новий ключ. Не робіть цього, якщо сервер відкликали через злам.'
    : 'Поточний ключ перестане діяти одразу. Агент сам забере новий із найближчими сигналами, зазвичай протягом години; на сервері нічого робити не треба. Події за цей час накопичаться на сервері й надійдуть пізніше.';
}

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.message === 'enrollment_claim_missing') {
      return 'Цей сервер відкликано до оновлення dashboard, тому новий ключ він забрати не зможе. Підключіть його заново: див. «Підключення сервера BRAVO» в docs/deployment.md.';
    }
    if (err.message === 'use_enrollment_code') {
      return 'Цей сервер підключено за одноразовим кодом. Щоб замінити ключ, видайте для нього новий код підключення.';
    }
    if (err.status === 409) {
      return 'Стан сервера вже змінився. Дані на сторінці оновлено — перевірте й повторіть за потреби.';
    }
    if (err.status === 403) {
      return 'Недостатньо прав: дія доступна лише адміністратору.';
    }
  }
  return 'Не вдалося виконати дію. Спробуйте ще раз.';
}

export default function ServerActions({ server, onChanged }: { server: ServerSummary; onChanged: () => void }) {
  const [confirming, setConfirming] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const actions: Action[] =
    server.status === 'pending' ? ['revoke'] : server.status === 'revoked' ? ['reissue'] : ['reissue', 'revoke'];

  const run = (action: Action): void => {
    setBusy(true);
    setError(null);
    (action === 'reissue' ? reissueServerKey(server.id) : revokeServer(server.id))
      .catch((err: unknown) => setError(errorText(err)))
      .finally(() => {
        setBusy(false);
        setConfirming(null);
        onChanged();
      });
  };

  return (
    <div className="server-actions">
      {confirming ? (
        <div className="card confirm-card" role="group" aria-label={`${TITLES[confirming]}: підтвердження`}>
          <strong>
            {TITLES[confirming]} — {server.hostname}?
          </strong>
          <p>{consequence(confirming, server)}</p>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => run(confirming)}>
            {confirming === 'reissue' ? 'Так, перевидати' : 'Так, відкликати'}
          </button>{' '}
          <button type="button" className="btn" disabled={busy} autoFocus onClick={() => setConfirming(null)}>
            Скасувати
          </button>
        </div>
      ) : (
        actions.map((action) => (
          <button
            key={action}
            type="button"
            className="btn"
            onClick={() => {
              setError(null);
              setConfirming(action);
            }}
          >
            {TITLES[action]}
          </button>
        ))
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </div>
  );
}

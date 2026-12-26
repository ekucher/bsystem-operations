import { useRef, useState } from 'react';
import { ApiError, reissueServerKey, revokeServer } from '../api';
import { IconMore } from '../icons';
import { useStore } from '../store';
import type { MonitorServer } from '../types';
import Modal from './Modal';

type Action = 'reissue' | 'revoke';

function consequence(action: Action, server: MonitorServer): string {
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
      return 'Цей сервер відкликано до оновлення монітора, тому новий ключ він забрати не зможе. Підключіть його заново: див. «Підключення сервера BRAVO» в docs/deployment.md.';
    }
    if (err.message === 'use_enrollment_code') {
      return 'Цей сервер підключено за одноразовим кодом. Щоб замінити ключ, видайте для нього новий код підключення.';
    }
    if (err.status === 409) return 'Стан сервера вже змінився. Дані на сторінці оновлено — перевірте й повторіть за потреби.';
    if (err.status === 403) return 'Недостатньо прав: дія доступна лише адміністратору.';
  }
  return 'Не вдалося виконати дію. Спробуйте ще раз.';
}

export default function ServerManage({ server, onChanged }: { server: MonitorServer; onChanged: () => void }) {
  const { offline, refresh, notify } = useStore();
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const menu = useRef<HTMLDetailsElement>(null);
  const closeMenu = () => {
    menu.current!.open = false;
    menu.current!.querySelector('summary')!.focus();
  };
  const ask = (what: Action) => {
    closeMenu();
    setError(null);
    setConfirm(what);
  };
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await (confirm === 'revoke' ? revokeServer(server.id) : reissueServerKey(server.id));
      notify(confirm === 'revoke' ? 'Ключ відкликано' : 'Видано дозвіл на новий ключ');
      setConfirm(null);
    } catch (failure) {
      setError(failure);
    }
    await refresh();
    onChanged();
    setBusy(false);
  };
  const byCode = error instanceof ApiError && error.message === 'use_enrollment_code';
  return (
    <>
      <details className="menu" ref={menu} onKeyDown={(e) => { if (e.key === 'Escape') closeMenu(); }}>
        <summary className="btn" aria-label="Керування сервером"><IconMore /></summary>
        <div className="menu-list">
          <span className="muted">Керування сервером</span>
          {server.status !== 'pending' && <button type="button" disabled={offline} onClick={() => ask('reissue')}>Перевидати ключ…</button>}
          {server.status !== 'revoked' && <button type="button" className="danger" disabled={offline} onClick={() => ask('revoke')}>Відкликати…</button>}
          <a href={`#/add/${server.id}`}>Новий код підключення</a>
        </div>
      </details>
      {confirm && (
        <Modal title={confirm === 'revoke' ? 'Відкликати ключ сервера?' : 'Перевидати ключ?'} onClose={() => setConfirm(null)}>
          <p><strong>{server.hostname}</strong></p>
          <p>{consequence(confirm, server)}</p>
          {error !== null && <p role="alert" className="error">{errorText(error)}{byCode && <> <a href={`#/add/${server.id}`}>Видати код</a></>}</p>}
          <div className="buttons">
            <button type="button" className={confirm === 'revoke' ? 'btn btn-danger' : 'btn btn-primary'} disabled={busy || offline} onClick={() => void run()}>
              {confirm === 'revoke' ? 'Так, відкликати' : 'Так, перевидати'}
            </button>
            <button type="button" className="btn" data-autofocus onClick={() => setConfirm(null)}>Скасувати</button>
          </div>
        </Modal>
      )}
    </>
  );
}

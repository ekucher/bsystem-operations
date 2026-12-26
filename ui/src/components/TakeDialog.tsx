import { useState, type FormEvent } from 'react';
import { ApiError, releaseServer, takeServer } from '../api';
import { activeAck, allReasons, criticalKeys, nameOf } from '../fleet';
import { kyivAt, stamp } from '../fmt';
import { useStore } from '../store';
import type { MonitorServer } from '../types';
import Modal from './Modal';

function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return 'Недостатньо прав: дія доступна лише адміністратору.';
    if (error.message === 'problem_keys_required') return 'Критичних проблем уже немає: брати в роботу нічого.';
    if (error.message === 'not_approved') return 'Сервер не підтверджено.';
    if (error.message === 'invalid_until') return 'Строк уже минув або задовгий.';
  }
  return 'Не вдалося зберегти: монітор не відповідає.';
}

function terms(planned: boolean) {
  const days = (n: number) => new Date(Date.now() + n * 86_400_000);
  const list = planned
    ? [{ label: 'До завтра 08:00', until: kyivAt(1, 8) }, { label: '3 дні', until: days(3) }, { label: '7 днів (найбільше)', until: days(7) }]
    : [{ label: 'До 12:00', until: kyivAt(0, 12) }, { label: 'До завтра 08:00', until: kyivAt(1, 8) }, { label: '3 дні', until: days(3) }, { label: '14 днів (найбільше)', until: days(14) }];
  return list.filter((t) => t.until.getTime() > Date.now());
}

export default function TakeDialog({ servers, onClose }: { servers: MonitorServer[]; onClose: () => void }) {
  const server = servers[0];
  const many = servers.length > 1;
  const { refresh, notify, offline } = useStore();
  const ack = activeAck(server);
  const [planned, setPlanned] = useState(() => activeAck(server)?.kind === 'planned');
  const options = terms(planned);
  // Пам'ятаємо підпис, а не номер: у планових робіт список інший.
  const [chosen, setTerm] = useState('До завтра 08:00');
  const term = options.find((o) => o.label === chosen) ?? options.find((o) => o.label === 'До завтра 08:00')!;
  const [note, setNote] = useState(ack?.note ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (method: 'PUT' | 'DELETE') => {
    setSaving(true);
    setError(null);
    try {
      // Ключі — ті, що людина бачить у діалозі, а не з пізнішого опитування.
      for (const s of servers) {
        if (method === 'DELETE') await releaseServer(s.id);
        else await takeServer(s.id, { kind: planned ? 'planned' : 'work', until: term.until.toISOString(), note: note.trim() || undefined, problemKeys: criticalKeys(s) });
      }
      await refresh();
      notify(`${method === 'DELETE' ? 'Позначку знято' : planned ? 'Планові роботи записано' : 'Взято в роботу'}: ${many ? `серверів ${servers.length}` : nameOf(server)}`);
      onClose();
    } catch (failure) {
      setError(errorText(failure));
      void refresh();
      setSaving(false);
    }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); void send('PUT'); };

  return (
    <Modal title={ack ? 'В роботі' : 'Взяти в роботу'} onClose={onClose}>
      <p><strong>{many ? `Серверів: ${servers.length}` : nameOf(server)}</strong></p>
      <ul className="dialog-reasons">
        {many ? servers.map((s) => <li key={s.id}><strong>{nameOf(s)}</strong></li>) : allReasons(server).map((a) => <li key={a.key}>{a.text}</li>)}
      </ul>
      {ack && <p className="muted">Позначив(ла) {ack.by} {stamp(ack.at)}, діє до {stamp(ack.until)}.</p>}
      <form onSubmit={submit}>
        {!many && (
          <fieldset>
            <legend>Вид</legend>
            <label className="choice"><input type="radio" name="kind" checked={!planned} onChange={() => setPlanned(false)} />Взяти в роботу</label>
            <label className="choice"><input type="radio" name="kind" checked={planned} onChange={() => setPlanned(true)} />Планові роботи</label>
          </fieldset>
        )}
        <fieldset>
          <legend>Строк</legend>
          {options.map((o) => (
            <label key={o.label} className="choice">
              <input type="radio" name="term" data-autofocus={term === o || undefined} checked={term === o} onChange={() => setTerm(o.label)} />
              {o.label}
            </label>
          ))}
        </fieldset>
        <label className="field">
          Нотатка (необов’язково)
          <textarea rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p className="muted">{planned ? 'Сервер лишиться в списку й у лічильнику копій. Відсутність зв’язку до кінця строку позначку не зніме, інша нова проблема зніме.' : 'Сервер лишиться в списку, лічильник копій не зміниться. Нова критична проблема зніме позначку.'}</p>
        {error && <p role="alert" className="error">{error}</p>}
        {offline && <p className="error">Дії вимкнено: монітор не відповідає.</p>}
        <div className="buttons">
          <button type="submit" className="btn btn-primary btn-wide" disabled={saving || offline}>
            {saving ? 'Зберігаємо…' : ack ? 'Оновити позначку' : planned ? 'Записати роботи' : 'Взяти в роботу'}
          </button>
          {ack && <button type="button" className="btn" disabled={saving || offline} onClick={() => void send('DELETE')}>Зняти позначку</button>}
        </div>
      </form>
    </Modal>
  );
}

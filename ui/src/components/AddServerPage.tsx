import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, createCode, listCodes, revokeCode } from '../api';
import { nameOf } from '../fleet';
import { dayMonth, year } from '../fmt';
import { IconSuccess } from '../icons';
import { go } from '../router';
import { useStore } from '../store';
import type { EnrollmentCode } from '../types';
import { useLoad } from '../useLoad';
import LoadState from './Load';
import Modal from './Modal';

interface Issued { link: string | null; code: string; view: EnrollmentCode }

const WAIT_MS = 5_000;
const expires = (iso: string): string => `${dayMonth(iso)}.${year(iso)}`;

function createError(error: unknown): string {
  const status = error instanceof ApiError ? error.status : 0;
  const reason = status === 400 ? 'монітор не прийняв дані, перевірте назву й код закладу'
    : status === 403 ? 'дія доступна лише адміністратору'
    : status === 404 ? 'сервер не знайдено, можливо, його вилучено'
    : status ? `монітор повернув помилку ${status}`
    : 'монітор не відповідає';
  return `Не вдалося створити код: ${reason}.`;
}

// Коди, якими ще не скористалися.
function Codes({ version }: { version: string }) {
  const { offline, notify } = useStore();
  const load = useLoad(async () => (await listCodes()).codes, `codes:${version}`);
  const [ask, setAsk] = useState<EnrollmentCode | null>(null);
  const active = load.data?.filter((c) => c.status === 'active') ?? [];
  const revoke = async (code: EnrollmentCode) => {
    setAsk(null);
    try {
      await revokeCode(code.id);
      notify('Код скасовано');
    } catch {
      notify('Не вдалося скасувати код.');
    }
    load.reload();
  };
  return (
    <>
      <LoadState load={load} />
      {active.length > 0 && (
        <section className="panel">
          <h2>Невикористані коди</h2>
          <ul className="actions-log">
            {active.map((c) => (
              <li key={c.id}>
                <span>{c.institutionName} · {c.institutionCode} · діє до {expires(c.expiresAt)}{c.serverId && ' · заміна ключа'}</span>
                <button type="button" className="link" disabled={offline} onClick={() => setAsk(c)}>Скасувати код</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {ask && (
        <Modal title="Скасувати код?" onClose={() => setAsk(null)}>
          <p>Підключитися кодом для «{ask.institutionName}» уже не вийде.</p>
          <div className="buttons">
            <button type="button" className="btn btn-danger" disabled={offline} onClick={() => void revoke(ask)}>Скасувати код</button>
            <button type="button" className="btn" data-autofocus onClick={() => setAsk(null)}>Лишити</button>
          </div>
        </Modal>
      )}
    </>
  );
}

export default function AddServerPage({ serverId }: { serverId: string | null }) {
  const { overview, refresh, offline, admin } = useStore();
  const target = serverId ? overview?.servers.find((s) => s.id === serverId) : undefined;
  const [form, setForm] = useState({ name: '', code: '', product: 'LIMS' as 'LIMS' | 'VETOFFICE' });
  const [errors, setErrors] = useState<{ name?: string; code?: string; form?: string }>({});
  const [issued, setIssued] = useState<Issued | null>(null);
  const [state, setState] = useState<EnrollmentCode | null>(null);
  const [copied, setCopied] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const done = state?.status === 'used' ? state : null;
  const step = done ? 3 : issued ? 2 : 1;
  useEffect(() => { if (step > 1) heading.current?.focus(); }, [step]);

  // Чекаємо, доки кодом скористаються.
  useEffect(() => {
    if (!issued || done) return;
    let stopped = false;
    const timer = window.setInterval(() => {
      listCodes().then(({ codes }) => {
        const found = codes.find((c) => c.id === issued.view.id);
        if (stopped || !found) return;
        setState(found);
        if (found.status === 'used') void refresh();
      }, () => undefined);
    }, WAIT_MS);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [issued, done, refresh]);

  const issue = async () => {
    setBusy(true);
    setErrors({});
    setState(null);
    try {
      const result = await createCode(serverId ? { serverId } : { institutionName: form.name.trim(), institutionCode: form.code.trim(), productType: form.product });
      setIssued({ link: result.connectionString, code: result.code, view: result.enrollmentCode });
      setCopied('');
    } catch (failure) {
      setErrors({ form: createError(failure) });
    }
    setBusy(false);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const next: typeof errors = {};
    if (!form.name.trim()) next.name = 'Введіть назву закладу';
    if (!/^\d{8}$/.test(form.code.trim())) next.code = 'Код закладу — 8 цифр';
    setErrors(next);
    if (!next.name && !next.code) void issue();
  };
  const field = (key: 'name' | 'code', label: string, error?: string) => (
    <div className="field">
      <label htmlFor={`add-${key}`}>{label}</label>
      <input id={`add-${key}`} maxLength={100} value={form[key]} inputMode={key === 'code' ? 'numeric' : undefined} aria-invalid={!!error} aria-describedby={error ? `err-${key}` : undefined} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
      {error && <p id={`err-${key}`} className="error" role="alert">{error}</p>}
    </div>
  );
  const title = serverId ? 'Новий код для сервера' : 'Додати сервер';
  if (!admin) return <div className="empty"><h1>{title}</h1><p>Сервер додає адміністратор.</p></div>;

  const line = issued && (issued.link ?? issued.code);
  const copy = () => {
    const result = navigator.clipboard?.writeText(line!) ?? Promise.reject(new Error('clipboard'));
    result.then(() => setCopied('Скопійовано'), () => setCopied('Виділіть і скопіюйте вручну'));
  };
  const connected = done && overview?.servers.find((s) => s.id === done.usedServerId);

  return (
    <section className="add">
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      <ol className="steps">
        {['Заклад', 'Код', 'Підключення'].map((t, i) => <li key={t} aria-current={step === i + 1 ? 'step' : undefined}>{i + 1}. {t}</li>)}
      </ol>
      {step === 1 && serverId && (
        <div className="panel">
          <p><strong>{target ? `${nameOf(target)} · ${target.hostname}` : 'Наявний сервер'}</strong></p>
          <p>Новий код замінить ключ сервера. Старий ключ діє, доки сервер не зареєструється з новим кодом; попередні коди цього сервера буде скасовано.</p>
          {errors.form && <p className="error" role="alert">{errors.form}</p>}
          <div className="buttons">
            <button type="button" className="btn btn-primary btn-wide" disabled={busy || offline} onClick={() => void issue()}>{busy ? 'Зберігаємо…' : 'Створити код'}</button>
            <button type="button" className="btn" onClick={() => go(`#/server/${serverId}`)}>Скасувати</button>
          </div>
        </div>
      )}
      {step === 1 && !serverId && (
        <form className="panel" onSubmit={submit} noValidate>
          {field('name', 'Назва закладу', errors.name)}
          {field('code', 'Код закладу', errors.code)}
          <label className="field">
            Продукт
            <select value={form.product} onChange={(e) => setForm({ ...form, product: e.target.value as 'LIMS' | 'VETOFFICE' })}>
              <option value="LIMS">LIMS</option>
              <option value="VETOFFICE">VetOffice</option>
            </select>
          </label>
          <p className="muted">Контакт і теги закладу задають на сторінці сервера після підключення.</p>
          {errors.form && <p className="error" role="alert">{errors.form}</p>}
          {offline && <p className="error">Дії вимкнено: монітор не відповідає.</p>}
          <div className="buttons">
            <button type="submit" className="btn btn-primary btn-wide" disabled={busy || offline}>{busy ? 'Зберігаємо…' : 'Створити код'}</button>
            <button type="button" className="btn" onClick={() => go('#/')}>Скасувати</button>
          </div>
        </form>
      )}
      {issued && !done && (
        <div className="panel">
          <h2>Код для «{issued.view.institutionName}»</h2>
          <p className="code">{line}</p>
          <div className="buttons">
            <button type="button" className="btn btn-primary" onClick={copy}>Скопіювати</button>
            <button type="button" className="btn" onClick={() => (copied === 'Скопійовано' ? go('#/') : setLeaving(true))}>Закрити</button>
            <span role="status" className="muted">{copied}</span>
          </div>
          <p><strong>Код показуємо один раз.</strong> Діє до {expires(issued.view.expiresAt)}, для одного сервера.</p>
          {!issued.link && <p>Адресу монітора не задано (OPERATIONS_PUBLIC_URL): передайте її разом із кодом.</p>}
          <p>В інсталяторі BRAVO відкрийте «Зв’язок із підтримкою BRAVO» і вставте цей рядок.</p>
          {state && state.status !== 'active'
            ? <p className="error" role="alert">Код уже не діє: {state.status === 'expired' ? 'строк минув' : 'скасовано'}.</p>
            : <p className="waiting" role="status"><span className="pulse" aria-hidden="true" /> Очікуємо зв’язку…</p>}
          <button type="button" className="btn" disabled={busy || offline} onClick={() => void issue()}>Створити новий код</button>
        </div>
      )}
      {done && (
        <div className="panel">
          <p className="connected" role="status"><IconSuccess /> <strong>{connected?.hostname ?? 'Сервер'}</strong> підключено.</p>
          <div className="buttons">
            <a className="btn btn-primary" href={`#/server/${done.usedServerId}`}>Відкрити сервер</a>
            <a className="btn" href="#/">До огляду</a>
          </div>
        </div>
      )}
      {!serverId && <Codes version={issued?.view.id ?? ''} />}
      {leaving && (
        <Modal title="Закрити без копіювання?" onClose={() => setLeaving(false)}>
          <p>Код більше не буде показано. Закрити?</p>
          <div className="buttons">
            <button type="button" className="btn btn-primary" data-autofocus onClick={() => setLeaving(false)}>Лишитися</button>
            <button type="button" className="btn" onClick={() => go('#/')}>Закрити</button>
          </div>
        </Modal>
      )}
    </section>
  );
}

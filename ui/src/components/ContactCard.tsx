import { useState, type FormEvent } from 'react';
import { ApiError, saveContact } from '../api';
import { allReasons, lastRunFailed, nameOf } from '../fleet';
import { lowerFirst, stamp } from '../fmt';
import { IconCopy, IconEdit, IconPlus, IconUser } from '../icons';
import { useStore } from '../store';
import type { Contact, ContactInput, MonitorServer } from '../types';
import Modal from './Modal';

function problemText(s: MonitorServer): string {
  const reasons = allReasons(s);
  const tech = reasons.flatMap((a) => (a.tech ? [a.tech] : []));
  return [
    `${nameOf(s)} (код ${s.institution_code}), сервер ${s.hostname}`,
    `Остання повна копія: ${s.copies.localOkAt ? stamp(s.copies.localOkAt) : 'ще не було'}${lastRunFailed(s) ? ', але останній запуск не вдався' : ''}`,
    `Toolkit: ${s.bravo_version ?? 'версія невідома'}`,
    'Що не так:',
    ...(reasons.length ? reasons.flatMap((a) => [`- ${a.text}`, ...(a.meaning ? [`  ${a.meaning}`] : []), ...(a.action ? [`  Що робити: ${lowerFirst(a.action)}`] : [])]) : ['- зауважень немає']),
    ...(tech.length ? ['Подробиці для техпідтримки:', ...tech.map((line) => `- ${line}`)] : []),
  ].join('\n');
}

function ContactDialog({ code, name, contact, onClose, onSaved }: { code: string; name: string; contact: Contact | null; onClose: () => void; onSaved: () => void }) {
  const { offline, refresh, notify } = useStore();
  const [draft, setDraft] = useState({
    name: contact?.name ?? '', role: contact?.role ?? '', phone: contact?.phone ?? '', hours: contact?.hours ?? '', note: contact?.note ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim() || !draft.phone.trim()) return setError('Вкажіть ім’я й телефон.');
    setBusy(true);
    try {
      const body: ContactInput = { name: draft.name, phone: draft.phone, role: draft.role || null, hours: draft.hours || null, note: draft.note || null };
      await saveContact(code, body);
      await refresh();
      onSaved();
      notify('Контакт збережено');
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError && failure.status === 400 ? 'Перевірте телефон: потрібен номер, не коротший за три цифри.' : 'Не вдалося зберегти: монітор не відповідає.');
      setBusy(false);
    }
  };
  const input = (key: keyof typeof draft, label: string, max: number) => (
    <label className="field">
      {label}
      <input data-autofocus={key === 'name' || undefined} maxLength={max} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
    </label>
  );
  return (
    <Modal title="Контакт закладу" onClose={onClose}>
      <p><strong>{name}</strong></p>
      <form onSubmit={(e) => void save(e)}>
        {input('name', 'Ім’я', 100)}
        {input('role', 'Посада', 100)}
        {input('phone', 'Робочий телефон', 50)}
        {input('hours', 'Коли дзвонити', 100)}
        {input('note', 'Нотатка', 500)}
        {error && <p role="alert" className="error">{error}</p>}
        <div className="buttons">
          <button type="submit" className="btn btn-primary" disabled={offline || busy}>Зберегти</button>
          <button type="button" className="btn" onClick={onClose}>Скасувати</button>
        </div>
      </form>
    </Modal>
  );
}

export default function ContactCard({ server, onSaved }: { server: MonitorServer; onSaved: () => void }) {
  const { admin, offline } = useStore();
  const [copied, setCopied] = useState('');
  const [editing, setEditing] = useState(false);
  const { contact } = server;
  const copy = () => {
    const done = navigator.clipboard?.writeText(problemText(server)) ?? Promise.reject(new Error('clipboard'));
    done.then(() => setCopied('Скопійовано.'), () => setCopied('Браузер не дав скопіювати.'));
  };
  return (
    <section className="panel contact">
      <h2><IconUser /> Контакт закладу</h2>
      {contact ? (
        <>
          <p><strong>{contact.name}</strong>{contact.role && `, ${contact.role}`}</p>
          <p><a href={`tel:${contact.phone.replace(/[^\d+]/g, '')}`} className="num">{contact.phone}</a></p>
          {contact.hours && <p className="muted">Коли дзвонити: {contact.hours}</p>}
          {contact.note && <p className="muted">{contact.note}</p>}
        </>
      ) : <p className="muted">Контакт не вказано</p>}
      <div className="buttons">
        <button type="button" className="btn" onClick={copy}><IconCopy />Скопіювати опис проблеми</button>
        {admin && <button type="button" className="btn" disabled={offline} onClick={() => setEditing(true)}>{contact ? <IconEdit /> : <IconPlus />}{contact ? 'Змінити' : 'Додати'}</button>}
      </div>
      <p role="status" className="muted">{copied}</p>
      {editing && <ContactDialog code={server.institution_code} name={nameOf(server)} contact={contact} onClose={() => setEditing(false)} onSaved={onSaved} />}
    </section>
  );
}

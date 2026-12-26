// Відомості про машину, на якій встановлено BRAVO (лише в картці сервера).
import { useState, type ReactNode } from 'react';
import { age, date, plural, size, stamp } from '../fmt';
import { IconChip, IconCopy, IconCritical, IconDisk, IconNetwork, IconSuccess, IconWarning, IconWindow } from '../icons';
import type { Passport } from '../types';

type Row = [name: string, value: ReactNode, tone?: 'warn' | 'bad'];
type MaybeRow = Row | false | undefined;

function Rows({ rows }: { rows: MaybeRow[] }) {
  return (
    <dl className="facts">
      {rows.filter((row): row is Row => !!row).map(([name, value, tone]) => (
        <div key={name}><dt>{name}</dt><dd className={tone}>{tone === 'bad' ? <IconCritical /> : tone === 'warn' && <IconWarning />}{value}</dd></div>
      ))}
    </dl>
  );
}

const DAY = 86_400_000;
const SOON_DAYS = 180;
function support(end: string | null): MaybeRow {
  if (!end) return undefined;
  const until = Date.parse(end);
  // Останній день підтримки ще діє.
  if (until + DAY < Date.now()) return ['Підтримка Microsoft', `закінчилася ${date(until)}: оновлень безпеки немає`, 'bad'];
  return ['Підтримка Microsoft', `до ${date(until)}`, until - Date.now() < SOON_DAYS * DAY ? 'warn' : undefined];
}

const ROLE = { system: 'Windows', data: 'дані BRAVO', copies: 'резервні копії' };
const HEALTH = { healthy: 'справний', warning: 'є попередження', unhealthy: 'несправний' };
const LOW_PERCENT = 10;

// Мало вільної пам'яті — звичайна річ для сервера бази, тож попереджає лише диск.
function Meter({ label, total, free, note, warn = false }: { label: ReactNode; total: number; free: number; note?: string; warn?: boolean }) {
  const left = (free / total) * 100;
  const low = warn && left < LOW_PERCENT;
  return (
    <div className={low ? 'meter meter-warning' : 'meter'}>
      <strong>{label}</strong>
      <span className="meter-bar"><i style={{ width: `${100 - left}%` }} /></span>
      <span className="meter-text">{low && <IconWarning />}<span>вільно {size(free)} з {size(total)} ({Math.floor(left)} %){note && ` · ${note}`}</span></span>
    </div>
  );
}

function Addresses({ list }: { list: string[] }) {
  const [copied, setCopied] = useState('');
  const copy = (address: string) => {
    const done = navigator.clipboard?.writeText(address) ?? Promise.reject(new Error('clipboard'));
    done.then(() => setCopied(`${address}: скопійовано.`), () => setCopied('Браузер не дав скопіювати.'));
  };
  return (
    <>
      <ul className="addresses">
        {list.map((address) => (
          <li key={address}><span className="num">{address}</span><button type="button" className="btn" aria-label={`Копіювати ${address}`} onClick={() => copy(address)}><IconCopy />Копіювати</button></li>
        ))}
      </ul>
      <p role="status" className="muted">{copied}</p>
    </>
  );
}

export default function PassportPanels({ passport }: { passport: Passport | null | undefined }) {
  if (!passport) {
    return (
      <section className="panel">
        <h2><IconWindow /> Windows, пам’ять, диски, мережа</h2>
        <p className="muted">Сервер ще не надсилав цих відомостей. Вони з’являться самі після оновлення BRAVO-Toolkit на ньому до версії, новішої за 5.3.0.</p>
      </section>
    );
  }
  const { os = {}, hardware = {}, updates = {}, events30d: events } = passport;
  const { cpu = {} } = hardware;
  const event = (name: string, count: number | undefined): MaybeRow => count !== undefined && [name, count === 0 ? 'не було' : count, count > 0 ? 'warn' : undefined];
  const { memoryTotalBytes: memory, memoryFreeBytes: memoryFree } = hardware;
  const offset = passport.utcOffsetMinutes;
  const stale = Date.now() - Date.parse(passport.receivedAt) > DAY;
  const failures = [event('Раптові вимкнення', events?.unexpectedShutdowns), event('Сині екрани', events?.blueScreens), event('Помилки дисків', events?.diskErrors)].filter(Boolean);
  return (
    <>
      {stale && <p className="panel stale" role="note"><IconWarning /> Відомості нижче застарілі: вони на {date(passport.receivedAt)}. Відтоді сервер нових не надсилав.</p>}
      <section className="panel">
        <h2><IconWindow /> Windows</h2>
        <Rows rows={[
          !!os.name && ['Система', [os.name.replace(/^(Microsoft|Майкрософт)®? /, ''), os.architecture?.replace('-bit', '-розрядна')].filter(Boolean).join(', ')],
          !!(os.build ?? os.version) && ['Версія', [os.displayVersion, `збірка ${os.build ?? os.version}`].filter(Boolean).join(', ')],
          support(passport.windowsSupportEnd),
          !!os.installedAt && ['Встановлено', date(os.installedAt)],
          !!passport.lastBootAt && ['Останній запуск', `${stamp(passport.lastBootAt)} · працює ${age(passport.lastBootAt, Date.parse(passport.receivedAt))}`],
          !!updates.lastInstalledAt && ['Останнє оновлення', date(updates.lastInstalledAt)],
          updates.pendingReboot !== undefined && ['Перезавантаження', updates.pendingReboot ? 'потрібне, щоб завершити оновлення' : 'не потрібне', updates.pendingReboot ? 'warn' : undefined],
          !!passport.powershell && ['PowerShell', passport.powershell],
          offset !== undefined && ['Часовий пояс', `UTC${offset < 0 ? '−' : '+'}${Math.floor(Math.abs(offset) / 60)}${offset % 60 ? `:${String(Math.abs(offset) % 60).padStart(2, '0')}` : ''}`],
          passport.domainJoined !== undefined && ['Домен', passport.domainJoined ? 'у домені' : 'не в домені'],
        ]} />
        {!stale && <p className="muted">Відомості на {stamp(passport.receivedAt)}, оновлюються кілька разів на добу.</p>}
      </section>
      {passport.hardware && Object.keys(passport.hardware).length > 0 && <section className="panel">
        <h2><IconChip /> Обладнання</h2>
        <Rows rows={[
          hardware.virtual !== undefined && ['Машина', hardware.virtual ? 'віртуальна' : 'фізична'],
          !!(hardware.manufacturer ?? hardware.model) && ['Модель', [hardware.manufacturer, hardware.model].filter(Boolean).join(' ')],
          !!cpu.name && ['Процесор', cpu.name],
          cpu.cores !== undefined && ['Ядра', [cpu.sockets !== undefined && cpu.sockets > 1 && plural(cpu.sockets, 'процесор', 'процесори', 'процесорів'), plural(cpu.cores, 'ядро', 'ядра', 'ядер'), cpu.threads !== undefined && plural(cpu.threads, 'потік', 'потоки', 'потоків')].filter(Boolean).join(', ')],
          memory !== undefined && memoryFree === undefined && ['Пам’ять', size(memory)],
        ]} />
        {!!memory && memoryFree !== undefined && memoryFree <= memory && <Meter label="Пам’ять" total={memory} free={memoryFree} />}
      </section>}
      {!!passport.volumes?.length && (
        <section className="panel volumes">
          <h2><IconDisk /> Місце на дисках</h2>
          {passport.volumes.map((v) => <Meter key={v.name} warn label={v.name} total={v.totalBytes} free={v.freeBytes} note={v.roles?.map((role) => ROLE[role]).join(', ')} />)}
        </section>
      )}
      {(!!passport.disks?.length || passport.smartPredictFailure || failures.length > 0) && (
        <section className="panel">
          <h2><IconDisk /> Стан дисків і збої Windows</h2>
          {passport.smartPredictFailure && <p className="error"><IconCritical /> Один із дисків попереджає про близький вихід із ладу. Перевірте диски й підготуйте заміну.</p>}
          {!!passport.disks?.length && (
            <ul className="disks">
              {passport.disks.map((d, i) => {
                const bad = d.predictFailure || d.health === 'unhealthy';
                const text = d.predictFailure ? 'попереджає про близький вихід із ладу, підготуйте заміну' : d.health ? HEALTH[d.health] : 'стан невідомий';
                return (
                  <li key={i}>
                    <span>{[d.model ?? 'Диск', d.mediaType, d.sizeBytes !== undefined && size(d.sizeBytes)].filter(Boolean).join(' · ')}</span>
                    <span className={bad ? 'bad' : d.health === 'warning' ? 'warn' : undefined}>{bad ? <IconCritical /> : d.health === 'warning' ? <IconWarning /> : d.health === 'healthy' && <IconSuccess />}{text}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {failures.length > 0 && (
            <>
              <h3>За 30 діб</h3>
              <Rows rows={failures} />
            </>
          )}
        </section>
      )}
      {!!passport.ipv4?.length && (
        <section className="panel">
          <h2><IconNetwork /> Адреса в мережі закладу</h2>
          <Addresses list={passport.ipv4} />
        </section>
      )}
    </>
  );
}

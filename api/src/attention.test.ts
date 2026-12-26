import { describe, expect, it } from 'vitest';
import { acknowledgementState, attentionReasons, compareByAttention, criticalKeys, groupOf, type AttentionInput } from './attention.js';
import { describeProblems } from './eventText.js';
import type { LatestCategoryStatus } from './serverStatus.js';

type ServerSummary = AttentionInput & { hostname: string };
type ServiceStatusEntry = { name: string; status: string; startMode?: string };
const reasonsOf = (s: AttentionInput) => attentionReasons(s).map(({ level, text }) => ({ level, text }));
const needsAttention = (s: AttentionInput) => criticalKeys(attentionReasons(s)).length > 0;

const AT = '2026-01-02T03:04:00.000Z';

function server(overrides: Partial<ServerSummary> = {}): ServerSummary {
  return {
    hostname: 'SRV-01', status: 'approved', approved_at: new Date().toISOString(), last_seen_at: AT,
    last_backup_ok_at: AT, key_issue_until: null, isOnline: true, backupOverdue: false, services: null, latestByCategory: {}, ...overrides,
  };
}

function entry(severity: LatestCategoryStatus['severity'], payload: unknown): LatestCategoryStatus {
  return { severity, occurredAt: AT, createdAt: AT, payload };
}

describe('describeProblems: форми details, які надсилає BRAVO-Toolkit', () => {
  it('Archive: причина компонента замість однойменного етапу', () => {
    expect(describeProblems({
      message: 'Generation X: INCOMPLETE',
      details: {
        exitCode: 40,
        componentReasons: [{ component: 'DATA', reasonCode: 'DiskFull', reason: 'на диску немає місця' }],
        stages: [
          { name: 'Архівація DATA', status: 'ERROR', details: 'код 7-Zip 8' },
          { name: 'SFTP', status: 'ERROR', details: 'немає з’єднання' },
          { name: 'Очищення', status: 'WARNING', details: 'дрібниця' },
        ],
      },
    })).toEqual(['Резервну копію DATA не створено', 'Крок „SFTP“: збій']);
  });

  it('Maintenance: власний словник статусів FAIL/WARN', () => {
    expect(describeProblems({
      message: 'Обслуговування завершено: ERROR',
      details: { stages: [{ name: 'Реставрація моделі', status: 'FAIL', details: null }, { name: 'Trace', status: 'OK' }] },
    })).toEqual(['Ремонт бази не завершено']);
  });

  it('рання зупинка: зрозуміла назва коду завершення', () => {
    expect(describeProblems({ message: 'x', details: { earlyTermination: true, exitCode: 31 } }))
      .toEqual(['Немає збереженого пароля']);
  });

  it('вільне місце, синхронізація BAZA, недоступний шлях', () => {
    expect(describeProblems({ message: 'x', details: { problems: ['диск D: 3 ГБ'] } })).toEqual(['Замало місця на диску']);
    expect(describeProblems({
      message: 'x',
      details: { components: { BAZA_APP: { success: false, status: 'MUTATION_VIOLATION', error: '' }, BAZA_WWW: { success: true } } },
    })).toEqual(['Передачу резервної копії BAZA зупинено: файли відрізняються від уже переданих']);
    expect(describeProblems({ message: 'x', details: { failedPath: 'D:\\LOGS', isPrivilegeFailure: true } }))
      .toEqual(['Немає прав на каталог']);
  });

  it('без деталей — текст події без англійських слів', () => {
    expect(describeProblems({ message: 'Обслуговування завершено: CRITICAL' })).toEqual(['Обслуговування завершено: критично']);
  });

  it('не падає на несподіваних формах', () => {
    expect(describeProblems({
      message: 'm', details: { componentReasons: 'x', problems: [1, null], components: { A: null }, stages: [null], failedPath: 5 },
    })).toEqual(['m']);
  });
});

describe('словник на екрані', () => {
  it('причини називають копію, а не бекап', () => {
    const texts = (overrides: Partial<ServerSummary>) => reasonsOf(server(overrides)).map((reason) => reason.text);
    expect(texts({ backupOverdue: true })[0]).toMatch(/^Копію прострочено: остання успішна \d/);
    expect(texts({ backupOverdue: true, last_backup_ok_at: null }))
      .toEqual(['Копію прострочено: жодної успішної ще не було']);
    expect(texts({ latestByCategory: { backup: entry('ERROR', { message: 'm' }) } })).toEqual(['Резервна копія: m']);
  });

  it('тексти деталей події показуються без службових слів, сирі дані не змінюються', () => {
    const payload = { message: 'x', details: { stages: [{ name: 'Post-backup Health', status: 'ERROR', details: null }] } };
    expect(describeProblems(payload)).toEqual(['Готову копію не підтверджено']);
    expect(payload.details.stages[0].name).toBe('Post-backup Health');
  });
});

describe('порядок серверів', () => {
  it('помилка, немає зв’язку і прострочена копія потребують уваги, попередження — ні', () => {
    expect(needsAttention(server({ latestByCategory: { maintenance: entry('ERROR', { message: 'm' }) } }))).toBe(true);
    expect(needsAttention(server({ isOnline: false }))).toBe(true);
    expect(needsAttention(server({ backupOverdue: true }))).toBe(true);
    expect(needsAttention(server({ latestByCategory: { backup: entry('WARNING', { message: 'm' }) } }))).toBe(false);
    // Невдала копія критична за будь-якого рівня події.
    for (const [status, severity] of [['INCOMPLETE', 'WARNING'], ['FAILED', 'WARNING'], ['INCOMPLETE', 'SUCCESS'], ['FAILED', 'SUCCESS']] as const) {
      const backup = entry(severity, { message: 'm', details: { status, exitCode: 40, generationId: '20260101_230000' } });
      expect(criticalKeys(attentionReasons(server({ latestByCategory: { backup } })))[0]).toMatch(/^backup:failed:/);
    }
    expect(needsAttention(server())).toBe(false);
  });

  it('критичні — попередження й нові — справні — відкликані', () => {
    const list = [
      server({ hostname: 'revoked', status: 'revoked', isOnline: false }),
      server({ hostname: 'ok' }),
      server({ hostname: 'pending', status: 'pending', isOnline: false }),
      server({ hostname: 'offline', isOnline: false }),
      server({ hostname: 'worst', isOnline: false, backupOverdue: true }),
    ];
    expect(list
      .map((s) => ({ ...s, attention: attentionReasons(s) })).sort(compareByAttention).map((s) => s.hostname)).toEqual(['worst', 'offline', 'pending', 'ok', 'revoked']);
  });

  it('щойно підтверджений сервер без жодного сигналу не виглядає справним', () => {
    const reasons = reasonsOf(server({ last_seen_at: null, last_backup_ok_at: null }));
    expect(reasons).toEqual([{ level: 'warning', text: 'Сервер підтверджено, чекаємо від нього першого сигналу' }]);
  });

  it('зупинена служба — тривога, навмисно вимкнена — ні, без типу запуску — попередження', () => {
    const withService = (item: ServiceStatusEntry) => server({ services: { items: [item], reportedAt: AT } });
    for (const startMode of ['Automatic', 'Manual'] as const) {
      expect(needsAttention(withService({ name: 'BRAVO', status: 'stopped', startMode }))).toBe(true);
    }
    expect(reasonsOf(withService({ name: 'BRAVO', status: 'stopped', startMode: 'Disabled' }))).toEqual([]);
    expect(reasonsOf(withService({ name: 'BRAVO', status: 'running', startMode: 'Automatic' }))).toEqual([]);
    expect(reasonsOf(withService({ name: 'BRAVO', status: 'stopped' }))).toEqual([
      { level: 'warning', text: 'Служба BRAVO: зупинена, тип запуску невідомий' },
    ]);
  });

  it('ключ, який агент не забрав: у межах вікна чекаємо, далі потрібна перевидача', () => {
    const waiting = reasonsOf(server({ last_seen_at: null, key_issue_until: '2999-01-01T00:00:00.000Z' }));
    expect(waiting).toHaveLength(1);
    expect(waiting[0].text).toContain('Сервер ще не отримав новий ключ');
    expect(reasonsOf(server({ key_issue_until: AT }))).toEqual([
      { level: 'critical', text: 'Сервер вчасно не забрав новий ключ: перевидайте ключ' },
    ]);
  });

  it('вимкнений сервер робочого часу уваги не потребує', () => {
    const off = server({ server_profile: 'working-hours', connection: 'off-hours', isOnline: false });
    expect(reasonsOf(off)).toEqual([]);
    expect(needsAttention({ ...off, connection: 'offline' })).toBe(true);
  });

  it('критичні причини стоять перед попередженнями', () => {
    const reasons = reasonsOf(server({
      backupOverdue: true,
      last_backup_ok_at: null,
      latestByCategory: { backup: entry('WARNING', { message: 'w' }) },
    }));
    expect(reasons.map((r) => r.level)).toEqual(['critical', 'warning']);
    expect(reasons[0].text).toContain('жодної успішної');
  });
});

describe('вік даних', () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const at = (hours: number): LatestCategoryStatus => ({ ...entry('SUCCESS', { message: 'm' }), occurredAt: ago(hours) });
  const connected = (overrides: Partial<ServerSummary>) => server({ approved_at: ago(1000), ...overrides });
  const texts = (s: ServerSummary) => reasonsOf(s).map((r) => `${r.level} ${r.text}`);

  it('перевірка стану старша за 26 год, обслуговування — за 50 год', () => {
    expect(texts(connected({ latestByCategory: { health: at(25), maintenance: at(49) } }))).toEqual([]);
    const reasons = texts(connected({ latestByCategory: { health: at(27), maintenance: at(51) } }));
    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toMatch(/^warning Перевірка стану: немає свіжих даних з \d/);
    expect(reasons[1]).toMatch(/^warning Обслуговування: немає свіжих даних з \d/);
  });

  it('подій не було — «ще не надходило», але лише після порога від підключення', () => {
    expect(texts(connected({}))).toEqual([
      'warning Перевірка стану: ще не надходило',
      'warning Обслуговування: ще не надходило',
    ]);
    expect(texts(server({ approved_at: ago(25) }))).toEqual([]);
    expect(texts(server({ approved_at: ago(27) }))).toEqual(['warning Перевірка стану: ще не надходило']);
  });

  it('сервер робочого часу: 80 год', () => {
    const profile = { server_profile: 'working-hours' };
    expect(texts(connected({ ...profile, latestByCategory: { health: at(79), maintenance: at(79) } }))).toEqual([]);
    expect(texts(connected({ ...profile, latestByCategory: { health: at(81), maintenance: at(81) } }))).toHaveLength(2);
  });

  it('без зв’язку вік не перевіряється, BAZA — ніколи', () => {
    expect(texts(connected({ isOnline: false, connection: 'off-hours' }))).toEqual([]);
    expect(texts(connected({ latestByCategory: { health: at(1), maintenance: at(1), bazaSync: at(500) } }))).toEqual([]);
  });

  it('дата з іншого року показується з роком', () => {
    const [reason] = texts(connected({ latestByCategory: { health: { ...at(1), occurredAt: '2020-03-05T10:00:00.000Z' }, maintenance: at(1) } }));
    expect(reason).toContain('05.03.2020');
  });

  it('невідомий стан служби — попередження', () => {
    for (const status of ['unknown', 'paused'] as const) {
      const item = { name: 'BRAVO', status, startMode: 'Automatic' } as unknown as ServiceStatusEntry;
      expect(reasonsOf(server({ services: { items: [item], reportedAt: AT } })))
        .toEqual([{ level: 'warning', text: 'Служба BRAVO: невідомо' }]);
    }
  });
});

describe('монітор 1.1', () => {
  const NOW = new Date('2026-01-14T08:00:00.000Z');
  const stage = (name: string, status: string) => ({ name, status, details: null });
  const backup = (details: object, severity = 'ERROR') => ({ backup: entry(severity, { message: 'm', details }) });
  const keys = (overrides: Partial<ServerSummary>) => attentionReasons(server({ approved_at: NOW.toISOString(), ...overrides }), NOW).map((r) => `${r.key} ${r.level}`);
  const text = (overrides: Partial<ServerSummary>) => attentionReasons(server({ approved_at: NOW.toISOString(), ...overrides }), NOW).map((r) => r.text);

  it('копія лише на сервері; якщо друге місце її прийняло, текст це каже', () => {
    const sftp = stage('SFTP: резервні копії', 'ERROR');
    const alone = { latestByCategory: backup({ status: 'COMPLETE', exitCode: 50, stages: [stage('Архівація MODEL', 'OK'), sftp] }) };
    expect(keys(alone)).toEqual(['offsite:sftp critical']);
    expect(text(alone)).toEqual(['Копія лише на сервері: хмара її не прийняла']);
    expect(text({ latestByCategory: backup({ status: 'COMPLETE', exitCode: 50, stages: [sftp, stage('Копіювання архівів на NAS/SMB', 'OK')] }) }))
      .toEqual(['Хмара не прийняла копію, у мережевій папці вона є']);
    expect(text({ latestByCategory: backup({ status: 'COMPLETE', exitCode: 51, stages: [stage('SFTP: резервні копії', 'OK'), stage('Копіювання архівів на NAS/SMB', 'ERROR')] }) }))
      .toEqual(['Мережева папка не прийняла копію, у хмарі вона є']);
    expect(keys({ latestByCategory: backup({ status: 'COMPLETE', exitCode: 50, stages: [sftp, stage('Копіювання архівів на NAS/SMB', 'ERROR')] }) }))
      .toEqual(['offsite:sftp critical', 'offsite:smb critical']);
  });

  it('кілька ночей поспіль без копії', () => {
    const failed = { latestByCategory: backup({ status: 'FAILED', exitCode: 41 }) };
    expect(text({ ...failed, failedNightsInRow: 1 })).toEqual(['Резервна копія: копія не пройшла перевірку']);
    expect(text({ ...failed, failedNightsInRow: 3 })).toEqual(['3 ночі поспіль без копії: копія не пройшла перевірку']);
    expect(keys({ ...failed, failedNightsInRow: 3 })).toEqual(['backup:failed:код 41 critical']);
  });

  it('кожен етап перевірки стану — окремий ключ; названа служба не повторюється', () => {
    const health = { health: entry('CRITICAL', { message: 'm', details: { stages: [stage('Керовані служби', 'ERROR'), stage('NAS/SMB', 'ERROR')] } }) };
    expect(keys({ latestByCategory: health })).toEqual(['health:Керовані служби critical', 'health:NAS/SMB critical']);
    const services = { items: [{ name: 'BRAVO', status: 'stopped', startMode: 'Automatic' }], reportedAt: AT };
    expect(keys({ latestByCategory: health, services })).toEqual(['service:BRAVO critical', 'health:NAS/SMB critical']);
  });

  it('решта помилок прогону не ховається за збоєм передачі', () => {
    const stages = [stage('SFTP: резервні копії', 'OK'), stage('SFTP: BAZA_APP', 'ERROR'), stage('Копіювання архівів на NAS/SMB', 'ERROR')];
    const both = { latestByCategory: backup({ status: 'COMPLETE', exitCode: 50, stages }) };
    expect(keys(both)).toEqual(['offsite:smb critical', 'backup:SFTP: BAZA_APP critical']);
    expect(text(both)[1]).toBe('Проблема з резервною копією BAZA в хмарі');
  });

  it('ключ називає етап, компонент або код і не залежить від чисел у тексті', () => {
    const maintenance = (name: string, details: string) => ({ latestByCategory: { maintenance: entry('ERROR', { message: 'm', details: { exitCode: 60, stages: [{ name, status: 'FAIL', details }] } }) } });
    expect(keys(maintenance('Реставрація моделі', 'код 2'))).toEqual(['maintenance:Реставрація моделі critical']);
    expect(keys(maintenance('Крок 12 з 15: 3,5 ГБ', 'x'))).toEqual(keys(maintenance('Крок 9 з 15: 2,1 ГБ', 'y')));
    const baza = (error: string) => ({ latestByCategory: { bazaSync: entry('ERROR', { message: 'm', details: { components: { BAZA_APP: { success: false, status: 'MUTATION_VIOLATION', error } } } }) } });
    expect(keys(baza('файлів: 3'))).toEqual(['baza:BAZA_APP:MUTATION_VIOLATION critical']);
    const failed = (reasonCode: string) => ({ latestByCategory: backup({ status: 'FAILED', exitCode: 40, componentReasons: [{ component: 'DATA', reasonCode, reason: 'на диску 3 ГБ' }] }) });
    expect(keys(failed('DiskFull'))).toEqual(['backup:failed:DATA:DiskFull critical']);
    expect(keys(failed('Locked'))).not.toEqual(keys(failed('DiskFull')));
  });

  it('без жодної копії сервер не «Гаразд»', () => {
    expect(keys({ last_backup_ok_at: null })).toEqual(['backup:first warning']);
    expect(keys({ last_backup_ok_at: null, backupOverdue: true })).toEqual(['backup:first critical']);
  });

  it('успіх із помилковим етапом — попередження', () => {
    const payload = { message: 'm', details: { stages: [stage('Реставрація моделі', 'FAIL')] } };
    expect(keys({ latestByCategory: { maintenance: entry('SUCCESS', payload) } })).toEqual(['maintenance:last warning']);
    const broken = { message: 'm', details: { exitCode: 10, stages: [{ name: 'Реставрація моделі', status: 'SKIPPED', details: 'не розпочато: попередню реставрацію обірвано, MODEL не підтверджено (OPERATIONS.md, код 43)' }] } };
    expect(keys({ latestByCategory: { maintenance: entry('WARNING', broken) } })).toEqual(['maintenance:last critical']);
  });

  it('етап відновлюваності OK ніде не стає «перевірено»', () => {
    const payload = { message: 'm', details: { stages: [stage('Відновлюваність (restore drill)', 'OK')] } };
    expect(text({ latestByCategory: { health: entry('SUCCESS', payload) } })).toEqual([]);
  });

  it('менше частин копії — лише попередження', () => {
    const fewer = { fewerParts: { since: '2026-01-12', now: 2, was: 3 } };
    expect(text(fewer)).toEqual(['З 12.01 копіюється 2 частини, було 3']);
    expect(groupOf('approved', attentionReasons(server({ approved_at: NOW.toISOString(), ...fewer }), NOW))).toBe('review');
  });

  it('«Взяти в роботу»: строк, нова проблема, проблем уже немає', () => {
    const reasons = attentionReasons(server({ isOnline: false, backupOverdue: true }), NOW);
    const ack = { kind: 'work' as const, until: '2026-01-15T08:00:00.000Z', openKeys: ['offline', 'backup:overdue'], closedAt: null };
    expect(acknowledgementState(ack, reasons, NOW)).toEqual({ active: true, inactiveReason: null, newProblemKeys: [] });
    expect(acknowledgementState(ack, reasons, new Date(ack.until)).inactiveReason).toBe('expired');
    expect(acknowledgementState({ ...ack, openKeys: ['offline'] }, reasons, NOW)).toMatchObject({ inactiveReason: 'new_problem', newProblemKeys: ['backup:overdue'] });
    expect(acknowledgementState(ack, [], NOW).inactiveReason).toBe('resolved');
    expect(acknowledgementState({ ...ack, closedAt: AT }, reasons, NOW).inactiveReason).toBe('resolved');
    expect(acknowledgementState({ ...ack, kind: 'planned', openKeys: [] }, reasons, NOW).active).toBe(true);
    const stopped = attentionReasons(server({ isOnline: false, services: { items: [{ name: 'BRAVO', status: 'stopped', startMode: 'Manual' }], reportedAt: AT } }), NOW);
    expect(acknowledgementState({ ...ack, kind: 'planned', openKeys: [] }, stopped, NOW)).toMatchObject({ active: false, newProblemKeys: ['service:BRAVO'] });
  });
});

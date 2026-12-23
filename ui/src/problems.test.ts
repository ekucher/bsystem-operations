import { describe, expect, it } from 'vitest';
import { attentionReasons, compareByAttention, describeProblems, needsAttention } from './problems';
import type { LatestCategoryStatus, ServerSummary } from './types';

const AT = '2026-01-02T03:04:00.000Z';

function server(overrides: Partial<ServerSummary> = {}): ServerSummary {
  return {
    id: 'id', institution_code: '00000000', product_type: 'LIMS', hostname: 'SRV-01', status: 'approved',
    bravo_version: null, created_at: AT, approved_at: AT, last_seen_at: AT, last_heartbeat_at: null,
    last_backup_ok_at: AT, isOnline: true, backupOverdue: false, services: null, latestByCategory: {}, ...overrides,
  };
}

function entry(severity: LatestCategoryStatus['severity'], payload: LatestCategoryStatus['payload']): LatestCategoryStatus {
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
    })).toEqual(['DATA: на диску немає місця', 'SFTP: немає з’єднання']);
  });

  it('Maintenance: власний словник статусів FAIL/WARN', () => {
    expect(describeProblems({
      message: 'Обслуговування завершено: ERROR',
      details: { stages: [{ name: 'Реставрація моделі', status: 'FAIL', details: null }, { name: 'Trace', status: 'OK' }] },
    })).toEqual(['Реставрація моделі: помилка']);
  });

  it('рання зупинка: зрозуміла назва коду завершення', () => {
    expect(describeProblems({ message: 'x', details: { earlyTermination: true, exitCode: 31 } }))
      .toEqual(['недоступні облікові дані (код 31)']);
  });

  it('вільне місце, синхронізація BAZA, недоступний шлях', () => {
    expect(describeProblems({ message: 'x', details: { problems: ['диск D: 3 ГБ'] } })).toEqual(['диск D: 3 ГБ']);
    expect(describeProblems({
      message: 'x',
      details: { components: { BAZA_APP: { success: false, status: 'MUTATION_VIOLATION', error: '' }, BAZA_WWW: { success: true } } },
    })).toEqual(['BAZA_APP: MUTATION_VIOLATION']);
    expect(describeProblems({ message: 'x', details: { failedPath: 'D:\\LOGS', isPrivilegeFailure: true } }))
      .toEqual(['Немає прав на D:\\LOGS']);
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

describe('порядок серверів', () => {
  it('помилка, немає зв’язку і прострочений бекап потребують уваги, попередження — ні', () => {
    expect(needsAttention(server({ latestByCategory: { maintenance: entry('ERROR', { message: 'm' }) } }))).toBe(true);
    expect(needsAttention(server({ isOnline: false }))).toBe(true);
    expect(needsAttention(server({ backupOverdue: true }))).toBe(true);
    expect(needsAttention(server({ latestByCategory: { backup: entry('WARNING', { message: 'm' }) } }))).toBe(false);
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
    expect(list.sort(compareByAttention).map((s) => s.hostname)).toEqual(['worst', 'offline', 'pending', 'ok', 'revoked']);
  });

  it('щойно підтверджений сервер без жодного сигналу не виглядає справним', () => {
    const reasons = attentionReasons(server({ last_seen_at: null, last_backup_ok_at: null }));
    expect(reasons).toEqual([{ level: 'warning', text: 'Підтверджено, чекаємо на перший сигнал агента' }]);
  });

  it('критичні причини стоять перед попередженнями', () => {
    const reasons = attentionReasons(server({
      backupOverdue: true,
      last_backup_ok_at: null,
      latestByCategory: { backup: entry('WARNING', { message: 'w' }) },
    }));
    expect(reasons.map((r) => r.level)).toEqual(['critical', 'warning']);
    expect(reasons[0].text).toContain('жодного успішного');
  });
});

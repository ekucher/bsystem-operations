import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Passport } from '../types';
import PassportPanels from './PassportPanels';

const GB = 1024 ** 3;
const row = (name: string) => screen.getByText(name, { selector: 'dt' }).nextElementSibling as HTMLElement;
const passport = (patch: Partial<Passport> = {}): Passport => ({ receivedAt: '2026-12-26T21:00:00.000Z', windowsSupportEnd: null, ...patch });

afterEach(() => vi.useRealTimers());

describe('відомості про сервер', () => {
  it('ще не надходили — сказано чому; порожній паспорт не ламає екран', () => {
    const { rerender } = render(<PassportPanels passport={null} />);
    expect(screen.getByText(/після оновлення BRAVO-Toolkit/)).toBeInTheDocument();
    rerender(<PassportPanels passport={passport()} />);
    expect(screen.getByRole('heading', { name: 'Windows' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Місце на дисках' })).not.toBeInTheDocument();
  });

  it('Windows, обладнання й місце — простими словами', () => {
    render(<PassportPanels passport={passport({
      os: { name: 'Microsoft Windows Server 2022 Standard', build: '20348.2849', displayVersion: '21H2', architecture: '64-bit' },
      lastBootAt: '2026-12-25T21:00:00.000Z', utcOffsetMinutes: 120, updates: { pendingReboot: true },
      hardware: { virtual: true, cpu: { name: 'Test CPU', sockets: 1, cores: 4, threads: 8 }, memoryTotalBytes: 16 * GB, memoryFreeBytes: 8 * GB },
      volumes: [{ name: 'C:', totalBytes: 100 * GB, freeBytes: 5 * GB, roles: ['system', 'copies'] }, { name: 'D:', totalBytes: 2048 * GB, freeBytes: 1024 * GB }],
    })} />);
    expect(row('Система')).toHaveTextContent('Windows Server 2022 Standard, 64-розрядна');
    expect(row('Версія')).toHaveTextContent('21H2, збірка 20348.2849');
    expect(row('Останній запуск')).toHaveTextContent('25.12, 23:00 · працює 1 день');
    expect(row('Перезавантаження')).toHaveClass('warn');
    expect(row('Часовий пояс')).toHaveTextContent('UTC+2');
    expect(row('Ядра')).toHaveTextContent('4 ядра, 8 потоків');
    expect(screen.getByText('вільно 8 ГБ з 16 ГБ (50 %)')).toBeInTheDocument();
    const low = screen.getByText('вільно 5 ГБ з 100 ГБ (5 %) · Windows, резервні копії');
    expect(low.closest('.meter')).toHaveClass('meter-warning');
    expect(screen.getByText('вільно 1 ТБ з 2 ТБ (50 %)').closest('.meter')).not.toHaveClass('meter-warning');
  });

  it('строк підтримки: минув, скоро, далеко, невідомий', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-26T12:00:00Z') });
    const { rerender } = render(<PassportPanels passport={passport({ windowsSupportEnd: '2023-10-10' })} />);
    expect(row('Підтримка Microsoft')).toHaveTextContent('закінчилася 10.10.2023');
    expect(row('Підтримка Microsoft')).toHaveClass('bad');
    rerender(<PassportPanels passport={passport({ windowsSupportEnd: '2027-01-12' })} />);
    expect(row('Підтримка Microsoft')).toHaveClass('warn');
    rerender(<PassportPanels passport={passport({ windowsSupportEnd: '2031-10-14' })} />);
    expect(row('Підтримка Microsoft').className).toBe('');
    rerender(<PassportPanels passport={passport()} />);
    expect(screen.queryByText('Підтримка Microsoft')).not.toBeInTheDocument();
  });

  it('диск, що виходить із ладу, і збої помітно; нуль — «не було», а чого не знаємо, того не показано', () => {
    render(<PassportPanels passport={passport({
      disks: [{ model: 'A', mediaType: 'SSD', health: 'healthy' }, { model: 'B', health: 'healthy', predictFailure: true }, {}],
      events30d: { unexpectedShutdowns: 2, diskErrors: 0 },
    })} />);
    const items = within(screen.getByRole('list')).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual(['A · SSDсправний', 'Bпопереджає про близький вихід із ладу, підготуйте заміну', 'Дискстан невідомий']);
    expect(row('Раптові вимкнення')).toHaveClass('warn');
    expect(row('Помилки дисків')).toHaveTextContent('не було');
    expect(screen.queryByText('Сині екрани')).not.toBeInTheDocument();
  });

  it('адресу можна скопіювати', async () => {
    const user = userEvent.setup();
    render(<PassportPanels passport={passport({ ipv4: ['192.168.1.10'] })} />);
    await user.click(screen.getByRole('button', { name: 'Копіювати 192.168.1.10' }));
    expect(await screen.findByText('192.168.1.10: скопійовано.')).toBeInTheDocument();
  });
});

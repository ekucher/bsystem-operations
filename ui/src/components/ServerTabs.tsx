import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { IconWarning } from '../icons';
import type { TabId } from '../router';

export interface TabDef { id: TabId; label: string; problem: 'critical' | 'warning' | null }

export default function ServerTabs({ tabs, active, base, children }: { tabs: TabDef[]; active: TabId; base: string; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [active]);
  // replace: перехід між вкладками не засмічує «Назад».
  const open = (id: TabId) => window.location.replace(id === 'state' ? base : `${base}/${id}`);
  const onKey = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === active);
    const next = e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowRight' ? i + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const t = tabs[(next + tabs.length) % tabs.length];
    open(t.id);
    list.current?.querySelector<HTMLElement>(`#tab-${t.id}`)?.focus();
  };
  return (
    <div className="server-main">
      <div ref={list} className="server-tabs" role="tablist" aria-label="Розділи картки сервера" onKeyDown={onKey}>
        {tabs.map((t) => (
          <button key={t.id} id={`tab-${t.id}`} type="button" role="tab" aria-selected={t.id === active} aria-controls="tabpanel" tabIndex={t.id === active ? 0 : -1} onClick={() => open(t.id)}>
            {t.label}
            {t.problem && <span className={`tab-mark ${t.problem}`}><IconWarning /><span className="visually-hidden">, {t.problem === 'critical' ? 'є проблема' : 'є зауваження'}</span></span>}
          </button>
        ))}
      </div>
      <div id="tabpanel" role="tabpanel" aria-labelledby={`tab-${active}`} className="tabpanel">{children}</div>
    </div>
  );
}

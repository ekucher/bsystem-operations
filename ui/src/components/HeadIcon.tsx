import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType, type PointerEvent, type SVGProps } from 'react';

const GAP = 8;

// Іконка замість тексту. Підказка з'являється від наведення, фокуса й дотику,
// стоїть поверх сторінки (таблиця її не обрізає), Esc її ховає.
export default function HeadIcon({ Icon, title, hint, tabIndex }: { Icon: ComponentType<SVGProps<SVGSVGElement>>; title: string; hint: string; tabIndex: number }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const id = useId();
  const show = () => { window.clearTimeout(timer.current); setOpen(true); };
  // Запас часу, щоб миша встигла перейти на саму підказку.
  const leave = (e: PointerEvent) => { if (e.pointerType !== 'touch') timer.current = window.setTimeout(() => setOpen(false), 120); };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const at = button.current!.getBoundingClientRect();
      const box = tip.current!;
      const middle = at.left + at.width / 2;
      const left = Math.max(GAP, Math.min(middle - box.offsetWidth / 2, document.documentElement.clientWidth - box.offsetWidth - GAP));
      box.style.left = `${left}px`;
      box.style.top = `${at.bottom + GAP}px`;
      box.style.setProperty('--arrow', `${middle - left}px`);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    const onDown = (e: Event) => { if (!button.current!.contains(e.target as Node) && !tip.current!.contains(e.target as Node)) setOpen(false); };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  return (
    <>
      <button ref={button} type="button" className="head-icon" data-dot tabIndex={tabIndex} aria-describedby={open ? id : undefined}
        onPointerEnter={(e) => { if (e.pointerType !== 'touch') show(); }} onPointerLeave={leave} onFocus={show} onBlur={() => setOpen(false)} onClick={show}>
        <Icon /><span className="visually-hidden">{title}</span>
      </button>
      {open && (
        <span ref={tip} className="head-tip" role="tooltip" onPointerEnter={show} onPointerLeave={leave}>
          <strong>{title}</strong><span id={id}>{hint}</span>
        </span>
      )}
    </>
  );
}

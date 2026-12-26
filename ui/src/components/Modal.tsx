import { useEffect, useId, useRef, type ReactNode } from 'react';

// Нативний <dialog>: Esc, пастка фокуса й повернення фокуса — від браузера.
// keepOnBackdrop — у вікні є незбережене: натискання поза ним не закриває.
export default function Modal({ title, onClose, keepOnBackdrop, children }: { title: string; onClose: () => void; keepOnBackdrop?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      dialog.close();
      // Кнопка, що відкрила вікно, могла зникнути разом зі своїм рядком.
      if (opener?.isConnected) opener.focus();
      else document.getElementById('content')?.focus();
    };
  }, []);
  return (
    <dialog ref={ref} className="modal" aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current && !keepOnBackdrop) onClose(); }}>
      <div className="modal-body">
        <div className="modal-head">
          <h2 id={id}>{title}</h2>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Закрити</button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

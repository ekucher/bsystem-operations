import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from './store';

// Власні дані сторінки. Оновлюються разом з опитуванням огляду; невдале
// оновлення лишає попередні дані й каже, наскільки вони старі.
export function useLoad<T>(load: () => Promise<T>, key: string) {
  const { updatedAt } = useStore();
  const [state, setState] = useState<{ key: string; data: T | null; error: unknown; at: number | null }>({ key, data: null, error: null, at: null });
  const [again, setAgain] = useState(0);
  const sequence = useRef({ sent: 0, applied: 0, key });
  const loader = useRef(load);
  loader.current = load;

  useEffect(() => {
    if (sequence.current.key !== key) sequence.current = { sent: sequence.current.sent, applied: sequence.current.sent, key };
    const mine = ++sequence.current.sent;
    // Відповідь на старіший запит або на інший ключ не застосовується.
    const fresh = () => mine > sequence.current.applied && sequence.current.key === key;
    loader.current().then(
      (data) => {
        if (!fresh()) return;
        sequence.current.applied = mine;
        setState({ key, data, error: null, at: Date.now() });
      },
      (error: unknown) => {
        if (!fresh()) return;
        setState((old) => (old.key === key ? { ...old, error } : { key, data: null, error, at: null }));
      },
    );
  }, [key, updatedAt, again]);

  const reload = useCallback(() => setAgain((n) => n + 1), []);
  const current = state.key === key;
  return { data: current ? state.data : null, error: current ? state.error : null, at: current ? state.at : null, reload };
}

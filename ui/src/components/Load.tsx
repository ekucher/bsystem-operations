import { time } from '../fmt';

// Стан власних даних сторінки: завантаження, помилка або «дані застаріли».
export default function LoadState({ load }: { load: { data: unknown; error: unknown; at: number | null; reload: () => void } }) {
  if (load.data !== null && !load.error) return null;
  if (load.data === null && !load.error) return <div className="skeleton" role="status" aria-label="Завантаження"><i /><i /><i /></div>;
  return (
    <p className="picked" role="alert">
      <span>{load.at ? `Дані на ${time(load.at)}: оновити не вдалося.` : 'Не вдалося отримати дані.'}</span>
      <button type="button" className="btn" onClick={load.reload}>Спробувати ще раз</button>
    </p>
  );
}

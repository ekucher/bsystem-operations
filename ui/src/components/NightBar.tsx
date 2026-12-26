import type { NightState } from '../types';

export const NIGHT_TEXT: Record<NightState, string> = {
  ok: 'повна копія',
  warning: 'повна, є попередження',
  local_only: 'лише на сервері',
  partial: 'неповна копія',
  failed: 'копії немає: помилка',
  nodata: 'немає даних',
  pending: 'немає результату',
};

interface Props { state: NightState; x: number; width: number; height: number; alert?: boolean }

// Один знак: стовпчик = одна ніч (або один сервер). Стан читається з форми, а не лише з кольору.
export default function NightBar({ state, x, width: w, height: h, alert }: Props) {
  const box = (cls: string, y: number, height: number) => <rect className={cls} x={x} y={y} width={w} height={height} rx={1} />;
  const outline = (cls: string) => {
    const inset = Math.min(1, w / 4);
    return <rect className={cls} x={x + inset / 2} y={inset / 2} width={Math.max(0.5, w - inset)} height={h - inset} rx={1} />;
  };
  switch (state) {
    case 'ok':
      return box('n-ok', 0, h);
    case 'warning':
      return (
        <>
          {box('n-warn', 0, h * 0.25)}
          {box('n-ok', h * 0.25 + 2, h * 0.75 - 2)}
        </>
      );
    case 'local_only':
      return (
        <>
          {outline('n-offsite')}
          {box('n-ok', h * 0.45, h * 0.55)}
        </>
      );
    case 'partial':
      return box('n-warn', h * 0.5, h * 0.5);
    case 'failed': {
      const c = Math.min(w, h * 0.32);
      const left = x + (w - c) / 2;
      const top = h * 0.3;
      return (
        <>
          <path className="n-cross" d={`M${left} ${top}l${c} ${c}M${left + c} ${top}l${-c} ${c}`} />
          {box('n-fail', h * 0.75, h * 0.25)}
        </>
      );
    }
    case 'nodata':
      return outline(alert ? 'n-nodata n-alert' : 'n-nodata');
    default:
      return outline('n-pending');
  }
}

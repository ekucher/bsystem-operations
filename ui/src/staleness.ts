export interface HeartbeatConfig {
  expectedMinutes: number;
  missedThreshold: number;
}

export type StaleLevel = 'ok' | 'warn' | 'critical' | 'never';

// "Офлайн" (isOnline=false) вже означає, що минуло понад
// expectedMinutes*missedThreshold відколи сервер востаннє відповів — та
// сама умова, що бекенд використовує для isOnline. WARN тут завжди про
// вже прострочені сервери; CRITICAL підвищує це до помітно довшого
// мовчання (4x того ж вікна), щоб відрізнити щойно пропущений цикл від
// справжнього тривалого збою. NEVER — окремий стан для підтвердженого
// сервера, від якого ще не було жодного запиту (навіть якщо пільговий
// час після підтвердження ще не минув і isOnline=true): він не є "ok"
// (оператору варто це помітити), але це й не те саме прострочення, що
// вимірюється відносно last_seen_at, якого просто немає.
export function computeStaleLevel(
  lastSeenAt: string | null,
  isOnline: boolean,
  config: HeartbeatConfig | null,
): StaleLevel {
  if (!lastSeenAt) {
    return 'never';
  }
  if (isOnline) {
    return 'ok';
  }
  if (!config) {
    return 'ok';
  }
  const missedWindowMinutes = config.expectedMinutes * config.missedThreshold;
  if (missedWindowMinutes <= 0) {
    return 'ok';
  }
  const minutesSince = (Date.now() - new Date(lastSeenAt).getTime()) / 60_000;
  return minutesSince > missedWindowMinutes * 4 ? 'critical' : 'warn';
}

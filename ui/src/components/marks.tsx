import { IconArchive, IconClock, IconCloudUp, IconDisk, IconService, IconNoNetwork, IconPulse, IconServer, IconWarning, IconWrench, TierIcon, type IconTier } from '../icons';
import type { AttentionReason, MonitorServer } from '../types';

// Ключів не розбираємо: значок вибирає лише частина до двокрапки, невідома — загальний.
const REASON_ICON: Record<string, typeof IconWarning> = {
  pending: IconClock, offline: IconNoNetwork, 'first-signal': IconNoNetwork, key: IconClock,
  backup: IconArchive, parts: IconArchive, offsite: IconCloudUp, service: IconService,
  maintenance: IconWrench, health: IconPulse, baza: IconDisk, stale: IconClock,
};

export function ReasonIcon({ reason }: { reason: AttentionReason }) {
  const Icon = REASON_ICON[reason.key.split(':')[0]] ?? IconWarning;
  return <Icon />;
}

const STATE: Record<string, [IconTier, string]> = {
  action: ['critical', 'потрібна дія'],
  review: ['warning', 'переглянути'],
  pending: ['pending', 'очікує підтвердження'],
  ok: ['success', 'гаразд'],
  revoked: ['skipped', 'відкликано'],
};

// Головний акцент рядка: сервер у круглій плашці, стан — мала позначка на куті.
export function ProductMark({ server }: { server: MonitorServer }) {
  const { group } = server;
  const state = server.status === 'pending' ? 'pending' : group;
  const [tier, text] = STATE[state];
  const product = server.product_type === 'LIMS' ? 'LIMS' : 'VetOffice';
  return (
    <span className={`mark mark-${state}`} title={`Сервер ${product}: ${text}`}>
      <IconServer />
      <span className="mark-badge"><TierIcon tier={tier} /></span>
      <span className="visually-hidden">Сервер {product}, {text}</span>
    </span>
  );
}

// Одна проста ілюстрація тими самими лініями: сервери з повними ночами.
export function Illustration({ calm, size = 120 }: { calm?: boolean; size?: number }) {
  return (
    <svg className="illustration" width={size} height={size * 0.75} viewBox="0 0 160 120" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="18" y="20" width="92" height="30" rx="5" />
      <rect x="18" y="58" width="92" height="30" rx="5" />
      <path d="M32 35h.01M46 35h.01M32 73h.01M46 73h.01M68 30v10M80 30v10M92 30v10M68 68v10M80 68v10M92 68v10M10 104h140" />
      {calm ? (
        <>
          <circle cx="122" cy="80" r="21" className="illustration-badge" />
          <path d="M112 80l7 7 13-14" />
        </>
      ) : (
        <>
          <circle cx="122" cy="80" r="21" className="illustration-badge" strokeDasharray="6 6" />
          <path d="M122 70v20M112 80h20" />
        </>
      )}
    </svg>
  );
}

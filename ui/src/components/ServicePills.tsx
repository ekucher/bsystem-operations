import { IconWarning, TierIcon } from '../icons';
import { pillClassForTier, serviceStateLabel, serviceStateTier } from '../labels';
import { isOlderThan } from '../problems';
import { formatShortTime } from '../time';
import type { ServicesSnapshot } from '../types';

interface ServicePillsProps {
  services: ServicesSnapshot | null;
  // Знімок, старший за стільки годин, позначається як застарілий.
  staleAfterHours: number;
}

export default function ServicePills({ services, staleAfterHours }: ServicePillsProps) {
  if (!services || services.items.length === 0) {
    return <span className="muted">немає даних</span>;
  }
  return (
    <div className="pill-stack">
      {services.items.map((service) => {
        const tier = serviceStateTier(service);
        return (
          <span key={service.name} className={`pill pill-${pillClassForTier(tier)}`} title={serviceStateLabel(service)}>
            <TierIcon tier={tier} />
            {service.name}
            <span className="visually-hidden">: {serviceStateLabel(service)}</span>
          </span>
        );
      })}
      {isOlderThan(services.reportedAt, staleAfterHours) && (
        <span className="stale-warn">
          <IconWarning />
          дані від {formatShortTime(services.reportedAt)}
        </span>
      )}
    </div>
  );
}

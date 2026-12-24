import { TierIcon } from '../icons';
import { pillClassForTier, serviceStateLabel, serviceStateTier } from '../labels';
import type { ServicesSnapshot } from '../types';

export default function ServicePills({ services }: { services: ServicesSnapshot | null }) {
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
    </div>
  );
}

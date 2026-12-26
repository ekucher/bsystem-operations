import { age, stamp } from '../fmt';
import { IconDisk, IconServer } from '../icons';
import type { MonitorServer, ServerCard } from '../types';
import PassportPanels from './PassportPanels';
import { Places } from './RunCards';

export function Facts({ server }: { server: MonitorServer }) {
  const rows: [string, string][] = [
    ['Ім’я', server.hostname],
    ['Продукт', server.product_type === 'LIMS' ? 'LIMS' : 'VetOffice'],
    ['Режим', server.server_profile === 'working-hours' ? 'робочого часу' : 'цілодобовий'],
    ['BRAVO-Toolkit', server.bravo_version ?? 'невідома'],
    ['Підтверджено', server.approved_at ? stamp(server.approved_at) : 'ще ні'],
    ['Останній зв’язок', server.last_seen_at ? `${stamp(server.last_seen_at)} · ${age(server.last_seen_at)} тому` : 'ще не було'],
  ];
  return (
    <dl className="facts">
      {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
    </dl>
  );
}

export default function About({ card }: { card: ServerCard }) {
  return (
    <div className="about">
      <section className="panel">
        <h2><IconServer /> Сервер</h2>
        <Facts server={card.server} />
      </section>
      <section className="panel">
        <h2><IconDisk /> Куди копіюється</h2>
        <Places card={card} />
      </section>
      <PassportPanels passport={card.passport} />
    </div>
  );
}

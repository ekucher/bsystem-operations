import { ApiError, getInstitution } from '../api';
import { nameOf, shownReasons } from '../fleet';
import { IconChevronLeft, IconCritical, IconEye, IconSuccess } from '../icons';
import { useLoad } from '../useLoad';
import { Facts } from './About';
import ContactCard from './ContactCard';
import LoadState from './Load';
import { ProductMark, ReasonIcon } from './marks';
import TagsCard from './TagsCard';

const GROUP = { action: [IconCritical, 'потрібна дія'], review: [IconEye, 'переглянути'], ok: [IconSuccess, 'гаразд'], revoked: [IconEye, 'відкликано'] } as const;

export default function OrgPage({ code }: { code: string }) {
  const load = useLoad(() => getInstitution(code), code);
  const data = load.data;
  const missing = load.error instanceof ApiError && load.error.status === 404;
  return (
    <section className="org">
      <a className="back" href="#/"><IconChevronLeft />Огляд</a>
      {missing ? <div className="empty"><h1>Заклад не знайдено</h1></div> : <LoadState load={load} />}
      {data && !missing && (
        <>
          <h1>{data.name ?? nameOf(data.servers[0])}</h1>
          <p className="muted">Код <strong className="num org-code">{code}</strong> · серверів: {data.servers.length}</p>
          <div className="server-layout">
            <div className="server-main">
              {data.servers.map((s) => {
                const [Icon, text] = GROUP[s.group];
                return (
                  <section key={s.id} className="panel org-server">
                    <div className="org-head">
                      <ProductMark server={s} />
                      <h2><a href={`#/server/${s.id}`}>{s.product_type === 'LIMS' ? 'LIMS' : 'VetOffice'} · {s.hostname}</a></h2>
                      <span className={`org-state state-${s.group}`}><Icon />{text}</span>
                    </div>
                    {s.attention.length > 0 && <ul className="row-reasons">{shownReasons(s).map((a) => <li key={a.key} className={a.level}><ReasonIcon reason={a} /><span>{a.text}</span></li>)}</ul>}
                    <h3>Про сервер</h3>
                    <Facts server={s} />
                  </section>
                );
              })}
            </div>
            <aside className="server-side">
              <ContactCard server={data.servers[0]} onSaved={load.reload} />
              <TagsCard server={data.servers[0]} onSaved={load.reload} />
            </aside>
          </div>
        </>
      )}
    </section>
  );
}

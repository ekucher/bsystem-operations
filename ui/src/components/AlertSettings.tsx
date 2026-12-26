import { SILENT_TEXT, useAlerting } from '../useAlerting';
import AlertGroups from './AlertGroups';
import Channels from './Channels';

export default function AlertSettings() {
  const { channels, groups, silent, sends } = useAlerting();
  const uncovered = groups.data?.uncoveredServerIds.length ?? 0;
  return (
    <>
      <p className="picked">Спільні налаштування: зміни побачать і отримають усі. Зберігаються на сервері монітора.</p>
      {silent && <p role="status" className="picked">{SILENT_TEXT}</p>}
      {sends && uncovered > 0 && <p role="status" className="picked warn">Про зникнення цих серверів не дізнається ніхто: {uncovered}</p>}
      <div className="settings-grid">
        <div><Channels state={channels} onChanged={groups.load.reload} /></div>
        <div><AlertGroups state={groups} /></div>
      </div>
      <p><a href="#/alerts">Переглянути журнал доставки</a></p>
    </>
  );
}

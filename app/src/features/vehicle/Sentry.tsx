import { Switch } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { sentryAccessIssue } from '../../data/cloud/sentryControl';
import { useModelContext } from '../context';
import { useVehicleControls } from './controls';

export function SentryIndicator() {
  return <span className="sentry-indicator">哨兵模式</span>;
}

export function SentryControl() {
  const m = useModelContext();
  const c = useVehicleControls();
  if (sentryAccessIssue(m.vehicle)) return null;
  const blocked = c.reason('sentry');
  return <div className={'sentry-row' + (blocked ? ' unavailable' : '')}>
    <span className="control-icon"><Icon name="shield" size={22} /></span>
    <div className="sentry-label"><strong>哨兵模式</strong>{blocked && <small>{blocked[0]}</small>}</div>
    <Switch checked={c.sentry === true} label="哨兵模式" disabled={!!blocked} action={() => c.toggleSentry(c.sentry === false)} />
  </div>;
}

import { Icon } from '../../ui/Icon';
import { ChildPageLink } from '../../ui/pageNavigation';

export function MileageNotice() {
  return <div className="card grant-card"><div className="confirm-ic"><Icon name="chart" /></div><b>里程能耗未授权</b><ChildPageLink className="link" to="/vehicle-access">查看车辆授权</ChildPageLink></div>;
}

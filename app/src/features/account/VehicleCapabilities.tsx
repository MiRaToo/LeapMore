import type { Capability } from '../../data/types';
import { Row, Section } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { useSavedPageView } from '../../ui/pageNavigation';
import { capabilityGroups } from './vehicleAccess';

const statuses = {
  available: '可用', unsupported: '不支持', signal_missing: '缺少车况',
  pending: '待确认', unavailable: '不可用',
} as const;

function CapabilityRow({ item }: { item: Capability }) {
  const bluetooth = item.key === 'bluetooth';
  return <Row list icon={bluetooth ? 'bluetooth' : 'signal'} title={item.label}
    right={bluetooth && item.status === 'pending' ? '查看本机' : statuses[item.status]} sub={item.reason} />;
}

export function VehicleCapabilities({ rows }: { rows: readonly Capability[] }) {
  const saved = useSavedPageView();
  const { available, limited, bluetooth } = capabilityGroups(rows);
  return <>
    {(limited.length > 0 || available.length > 0) && <Section title="车辆支持的功能">
      {limited.map(item => <CapabilityRow key={item.key} item={item} />)}
      {available.length > 0 && <details className="capability-fold" data-page-fold="available-features"
        open={saved?.folds['available-features']}>
        <summary className="list-row tap">
          <span className="ic"><Icon name="check" size={19} /></span>
          <span className="t">可用功能</span><span className="v">{available.length} 项<Icon name="chevrond" size={14} /></span>
        </summary>
        {available.map(item => <CapabilityRow key={item.key} item={item} />)}
      </details>}
    </Section>}
    {bluetooth.length > 0 && <Section title="蓝牙钥匙">
      {bluetooth.map(item => <CapabilityRow key={item.key} item={item} />)}
      <p>允许查询资格不会自动开通钥匙。请到「车辆控制」中的「蓝牙钥匙」查看本机状态。</p>
    </Section>}
  </>;
}

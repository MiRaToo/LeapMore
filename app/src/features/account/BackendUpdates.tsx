import { useQuery } from '@tanstack/react-query';
import { checkBackendUpdate, type BackendUpdate } from '../../data/backend/updates';
import { StudioUpdateGuide } from './StudioUpdateGuide';
import type { BackendConnection } from '../../data/ha/backend';
import { Row } from '../../ui/components';
import { useModelContext } from '../context';
import { useUpdateNotifications } from '../settings/AppUpdates';

const sixHours = 6 * 60 * 60_000;
function useBackendUpdate() {
  const { backendUpdateTarget: target, expired, usesHA, mode } = useModelContext();
  const notify = useUpdateNotifications();
  const automatic = notify && !!target && !expired && (mode === 'backend' || usesHA);
  const query = useQuery({
    queryKey: ['cloud', 'backend-release', target?.scope],
    queryFn: ({ signal }) => target ? checkBackendUpdate(target, signal) : null,
    enabled: automatic, retry: false, networkMode: 'always', refetchOnReconnect: true,
    staleTime: query => ['unavailable', 'unreachable'].includes(query.state.data?.status ?? '') ? 15 * 60_000 : sixHours,
    gcTime: sixHours,
  });
  const result = query.data;
  const studio = !!target?.studio || (!!result && 'deployment' in result && result.deployment === 'studio');
  return { automatic, query, target, studio };
}

export function BackendUpdateNotice() {
  const { automatic, studio, target, query: { data } } = useBackendUpdate();
  if (!automatic || data?.status !== 'new') return null;
  if (studio) return <StudioUpdateGuide key={target?.scope} notice={data} />;
  return <Row list icon="refresh" title="后端有新版本" right={'v' + data.latest} to="/backend" keepOrigin />;
}

function summary(data: BackendUpdate) {
  switch (data.status) {
    case 'unreachable': return '暂时无法读取后端版本，请检查连接';
    case 'unknown': return '后端未提供可识别的版本号';
    case 'unavailable': return '当前 v' + data.installed + ' · 暂时无法获取官网版本';
    case 'current': return '当前 v' + data.installed + ' · 暂无更新';
    case 'new': return '当前 v' + data.installed + ' · 可更新至 v' + data.latest;
  }
}

type Connection = Pick<BackendConnection, 'kind' | 'url'>;
function upgradeSteps(connection: Connection, studio: boolean, data: Extract<BackendUpdate, { status: 'unknown' | 'new' }>) {
  if (connection.kind === 'ha') return '在 Home Assistant 中备份完整配置，更新零跑集成后重启 Home Assistant。请保留原集成。';
  if (studio) {
    const prepare = data.status === 'new' && data.managed
      ? '在上方「打开后端管理台」中点击「准备更新」，按提示操作。'
      : '如果管理台没有「准备更新」，请先在原空间手动换用一次支持更新的部署包。';
    return '请先确认数据已持久化并做好备份。' + prepare + '在原魔搭空间重新部署，保留原存储和密钥。请勿重新复制空间。';
  }
  return '如使用 Docker，请先备份数据卷和配置。拉取新镜像后重建容器，挂载原数据卷并沿用原环境变量和密钥。';
}

export function BackendUpdateDetails({ connection }: { connection: Connection }) {
  const { query, target, studio } = useBackendUpdate();
  if (!target) return null;
  const { data, isFetching } = query;
  return <>
    <Row list icon="refresh" label="检查后端更新" title={isFetching ? '正在检查后端更新…' : '检查后端更新'}
      disabled={isFetching} onClick={() => void query.refetch({ cancelRefetch: false })}
      sub={data && <span role="status">{summary(data)}</span>} />
    {studio && connection.kind !== 'ha' && <StudioUpdateGuide key={target.scope} />}
    {data && (data.status === 'new' || data.status === 'unknown') &&
      <details className="backend-upgrade" key={target.scope + '-notes'} open={data.status === 'new'}>
        <summary>{data.status === 'new' ? '更新说明与操作步骤' : '如何手动更新'}</summary>
        {data.status === 'new' && data.notes.length > 0 && <ul>{data.notes.map((note, i) => <li key={i}>{note}</li>)}</ul>}
        <p>请等行程和充电结束后再操作。{upgradeSteps(connection, studio, data)}</p>
        <p>完成后再次检查版本和记录。无需断开配对。</p>
      </details>}
  </>;
}

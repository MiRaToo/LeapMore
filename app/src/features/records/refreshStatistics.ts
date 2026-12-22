import { isCancelledError, type QueryClient, type QueryKey } from '@tanstack/react-query';

export async function refreshStatistics(client: QueryClient, matches: (key: QueryKey) => boolean) {
  const active = client.getQueryCache().findAll({
    type: 'active', predicate: query => !query.isStatic() && matches(query.queryKey),
  });
  if (!active.length) return '当前仅显示本机记录';

  // refetchQueries deliberately swallows failures, and a cancelled query may revert
  // to its previous "success" state. Capture the actual in-flight requests before yielding.
  const refresh = client.refetchQueries({ type: 'active', predicate: query => active.includes(query) });
  const requests = active.map(query => query.state.fetchStatus === 'fetching' ? query.promise : undefined);
  const [results] = await Promise.all([Promise.allSettled(requests), refresh]);
  let complete = 0;
  for (const [index, result] of results.entries()) {
    const query = active[index];
    if (!query.isActive()) return;
    if (!requests[index]) continue;
    if (result.status === 'rejected') {
      if (isCancelledError(result.reason) || result.reason?.name === 'AbortError') return;
    } else if (query.state.status === 'success') complete++;
  }
  if (complete === active.length) return '已刷新统计';
  if (complete) return '部分统计暂时无法刷新';
  if (active.some(query => query.state.fetchStatus === 'paused')) return '网络不可用，暂时无法刷新统计';
  return '统计刷新失败，请稍后重试';
}

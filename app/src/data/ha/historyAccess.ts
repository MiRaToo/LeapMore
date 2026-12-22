// A missing network response still permits offline history. A positive rejection
// invalidates that history authorization, including cached rows and in-flight reads.
export type HistoryDenial = 'unauthorized' | 'forbidden' | 'vehicle_unavailable' | 'ha_auth' | 'studio_auth' | 'upstream_auth';

export const historyDenialMessages: Record<HistoryDenial, string> = {
  vehicle_unavailable: '暂时无法匹配当前车辆，已暂停显示后端行程和充电记录。',
  forbidden: '当前车辆的记录访问被拒绝，请检查后端的行程和充电记录权限。',
  unauthorized: '后端未通过本机的身份验证，请检查设备授权。',
  ha_auth: '无法验证 Home Assistant 授权，请检查 HA 连接。',
  studio_auth: '魔搭令牌验证失败，请到连接设置更新令牌，原配对已保留。',
  upstream_auth: '后端的零跑登录已失效，请在后端重新登录后再核验记录。',
};

export function historyDenial(error: unknown): HistoryDenial | undefined {
  if (!(error instanceof Error)) return;
  if ('code' in error) {
    const code = error.code;
    if (code === 'unauthorized' || code === 'forbidden' || code === 'vehicle_unavailable' ||
        code === 'ha_auth' || code === 'studio_auth' || code === 'upstream_auth') return code;
  }
  if ('status' in error) {
    if (error.status === 401) return 'unauthorized';
    if (error.status === 403) return 'forbidden';
  }
}

export const deviceDenial = (code: HistoryDenial) =>
  code === 'unauthorized' || code === 'ha_auth' || code === 'studio_auth' || code === 'upstream_auth';

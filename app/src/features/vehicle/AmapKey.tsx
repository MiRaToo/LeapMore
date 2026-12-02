import { useEffect, useState } from 'react';
import { readSetting, saveSetting } from '../../data/localDatabase';
import { secureGet, secureRemove, secureSet } from '../../platform/secure';
import { Row, Sheet, SheetButtons, Switch } from '../../ui/components';
import { useExternalLink } from '../settings/useExternalLink';

const storageKey = 'amap-key';
const mapSetting = 'amapUseKeyForMap';
const changed = 'leapmore-amap-key-changed';
let revision = 0;

export function useAmapKey() {
  const [config, setConfig] = useState<{ key?: string; revision: number; useKeyForMap: boolean }>({ revision, useKeyForMap: false });
  useEffect(() => {
    let active = true;
    const refresh = () => {
      const latest = revision;
      void secureGet<string>(storageKey).then(value => {
        if (active && latest === revision) setConfig({ key: value ?? undefined, revision: latest,
          useKeyForMap: !!value && readSetting<boolean>(mapSetting, false) === true });
      }).catch(() => {});
    };
    refresh();
    window.addEventListener(changed, refresh);
    return () => { active = false; window.removeEventListener(changed, refresh); };
  }, []);
  return config;
}

export function AmapKeySheet({ close }: { close: () => void }) {
  const { key, useKeyForMap } = useAmapKey();
  const external = useExternalLink();
  const [value, setValue] = useState('');
  const [mapChoice, setMapChoice] = useState<boolean | null>(null);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const mapEnabled = mapChoice ?? useKeyForMap;

  async function update(remove: boolean) {
    const next = value.trim();
    if (!remove && (next ? !/^[0-9a-fA-F]{32}$/.test(next) : !key)) { setNotice('请输入 32 位高德 Web 服务 Key。'); return; }
    setSaving(true);
    try {
      if (remove) await secureRemove(storageKey);
      else if (next) await secureSet(storageKey, next);
      saveSetting(mapSetting, !remove && mapEnabled);
      if (remove || next && next !== key) revision++;
      window.dispatchEvent(new Event(changed));
      close();
    } catch { setNotice(remove ? '清除失败。' : '无法安全保存 Key。'); }
    finally { setSaving(false); }
  }

  return <Sheet title="高德地图 Key" className="amap-key-sheet" sub="Web 服务 Key · 只存本机" close={close} showClose>
    <p className="amap-key-purpose">配置后可显示停车及行程起终点地址，并在空调页显示车辆所在地的实况天气。添加常用地址时可以搜索地点，也可以把手填地址转换为车机导航目的地。</p>
    <ol className="amap-key-steps">
      <li><strong>注册高德开发者</strong>
        <p>进入<a href="https://lbs.amap.com/" onClick={external.open} target="_blank" rel="noreferrer">高德开放平台官网</a>，用手机号注册或登录，完成实名认证。</p></li>
      <li><strong>创建密钥</strong>
        <p>进入<a href="https://console.amap.com/dev/key/app" onClick={external.open} target="_blank" rel="noreferrer">控制台 → 我的应用</a>，点击「创建新应用」。在应用中添加 Key，服务平台选择「Web 服务」，将生成的 Key 粘贴到下方并保存。</p></li>
    </ol>
    {external.error && <p className="tiny muted" role="status">{external.error}</p>}
    <div className="field"><input type="password" aria-label="高德地图 Key" autoComplete="off" value={value}
      onChange={e => setValue(e.target.value)} placeholder={key ? '已配置 · 可输入新 Key' : '粘贴高德 Web 服务 Key'} /></div>
    <Row icon="map" title="使用 Key 显示高清底图" sub="消耗高德静态地图额度。卫星模式仍使用普通底图。"
      right={<Switch label="使用 Key 显示高清底图" checked={mapEnabled} disabled={saving || !key && !value.trim()}
        action={() => setMapChoice(!mapEnabled)} />} />
    {notice && <p className="tiny muted" role="status">{notice}</p>}
    <SheetButtons cancel={close} label="保存" disabled={saving} action={() => void update(false)} />
    {key && <button className="btn ghost" disabled={saving} onClick={() => void update(true)}>清除自填 Key</button>}
  </Sheet>;
}

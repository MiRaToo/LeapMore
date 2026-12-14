import { Capacitor } from '@capacitor/core';
import { hasAppleMaps } from '../../platform/appleMap';
import { useEffect, useState } from 'react';
import { readSetting, saveSetting } from '../../data/localDatabase';
import { secureGet, secureRemove, secureSet } from '../../platform/secure';
import { Icon } from '../../ui/Icon';
import { Row, Seg, Sheet, SheetButtons, Switch } from '../../ui/components';
import { useExternalLink } from '../settings/useExternalLink';
import { DemoRoads } from './DemoRoads';

const storageKey = 'amap-key';
const mapSetting = 'amapUseKeyForMap';
const paletteSetting = 'amapPalette';
type Palette = 'soft' | 'original';
const savedPalette = (): Palette => readSetting<string>(paletteSetting, 'soft') === 'original' ? 'original' : 'soft';
const android = Capacitor.getPlatform() === 'android';
const changed = 'leapmore-amap-key-changed';
let revision = 0;

export function useAmapKey(enabled = true) {
  const [config, setConfig] = useState<{ key?: string; revision: number; useKeyForMap: boolean; ready: boolean; palette: Palette }>({
    revision, useKeyForMap: false, ready: false, palette: 'soft',
  });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const refresh = () => {
      const latest = revision;
      void secureGet<string>(storageKey).then(value => {
        if (active && latest === revision) setConfig({ key: value ?? undefined, revision: latest, palette: savedPalette(),
          useKeyForMap: !!value && (android || readSetting<boolean>(mapSetting, false) === true), ready: true });
      }).catch(() => {
        if (active && latest === revision) setConfig(current => current.ready ? current : { ...current, ready: true });
      });
    };
    refresh();
    window.addEventListener(changed, refresh);
    return () => { active = false; window.removeEventListener(changed, refresh); };
  }, [enabled]);
  const current = enabled && config.revision === revision ? config : { ...config, key: undefined, revision, useKeyForMap: false, ready: false };
  return { ...current, appleMaps: hasAppleMaps && current.ready && !current.useKeyForMap };
}

export function AmapKeySheet({ close }: { close: () => void }) {
  return <Sheet title="高德地图 Key" className="amap-key-sheet" sub="Web 服务 Key · 只存本机" close={close} showClose>
    <AmapKeyForm close={close} />
  </Sheet>;
}

export function AmapKeyForm({ close }: { close?: () => void }) {
  const { key, useKeyForMap, ready } = useAmapKey();
  const external = useExternalLink();
  const [value, setValue] = useState('');
  const [mapChoice, setMapChoice] = useState<boolean | null>(null);
  const [palette, setPalette] = useState<Palette>(savedPalette);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const mapEnabled = android || (mapChoice ?? useKeyForMap);

  async function update(remove: boolean) {
    if (saving || !ready) return;
    const next = value.trim();
    if (!remove && (next ? !/^[0-9a-fA-F]{32}$/.test(next) : !key)) { setNotice('请输入 32 位高德 Web 服务 Key。'); return; }
    setSaving(true);
    try {
      if (remove) await secureRemove(storageKey);
      else if (next) await secureSet(storageKey, next);
      saveSetting(mapSetting, !remove && mapEnabled);
      if (!remove && mapEnabled) saveSetting(paletteSetting, palette);
      if (remove || next && next !== key || mapEnabled !== useKeyForMap) revision++;
      window.dispatchEvent(new Event(changed));
      setValue('');
      setMapChoice(null);
      setNotice(remove ? '已清除本机 Key。' : '已保存到本机。');
      close?.();
    } catch { setNotice(remove ? '清除失败。' : '无法安全保存 Key。'); }
    finally { setSaving(false); }
  }

  return <div className="amap-key-form">
    <div className="key-status"><label htmlFor="amap-service-key">Web 服务 Key</label>
      <small>{ready ? key ? '已配置' : '未配置' : '读取中…'}</small></div>
    <div className="field"><input id="amap-service-key" type="password" aria-label="高德地图 Key" autoComplete="off" autoCapitalize="none"
      spellCheck={false} value={value} disabled={saving || !ready}
      onChange={e => { setValue(e.target.value); setNotice(''); }} placeholder={key ? '已配置 · 可输入新 Key' : '粘贴高德 Web 服务 Key'} /></div>
    <p>Key 仅保存在本机。{hasAppleMaps ? '默认由系统地图显示位置、查询地址和搜索地点。使用高德底图或获取车辆所在地天气时需要 Key。' :
      android ? '保存后自动使用高德高清底图、地址搜索与天气服务。静态地图会消耗 Key 额度。' : '用于查询地址、搜索地点和显示车辆所在地的天气。'}</p>
    {!android && <Row icon="map" title={hasAppleMaps ? '使用高德地图' : '使用 Key 显示高清底图'}
      sub={hasAppleMaps ? '关闭时使用 Apple 地图。开启后使用高德底图、搜索和导航。' : '消耗高德静态地图额度。卫星模式仍使用普通底图。'}
      right={<Switch label={hasAppleMaps ? '使用高德地图' : '使用 Key 显示高清底图'} checked={mapEnabled} disabled={!ready || saving || !key && !value.trim()}
        action={() => { setNotice(''); setMapChoice(!mapEnabled); }} />} />}
    {mapEnabled && <div className="amap-palette">
      <div className="key-status">底图配色<small>保存后生效 · 卫星图除外</small></div>
      <div className="amap-example" aria-hidden="true">
        <div className={'amap-tiles' + (palette === 'soft' ? ' amap-paper' : '')}><DemoRoads /></div>
        <Icon name="map" size={22} /><small>日间效果示意</small>
      </div>
      <Seg label="高德底图配色" current={palette} disabled={!ready || saving} choose={next => { setPalette(next); setNotice(''); }}
        options={[['soft', '清浅 · 近似 Apple'], ['original', '高德原色']]} />
    </div>}
    {notice && <p role="status">{notice}</p>}
    {close ? <SheetButtons cancel={close} label="保存" disabled={saving || !ready} action={() => void update(false)} />
      : <button className="btn ink-button" disabled={saving || !ready} onClick={() => void update(false)}>{saving ? '保存中…' : '保存'}</button>}
    {key && <button className="btn ghost" disabled={saving} onClick={() => void update(true)}>清除自填 Key</button>}
    <details className="settings-help"><summary>如何获取 Key<Icon name="chevrond" size={16} /></summary>
    <ol className="amap-key-steps">
      <li><strong>注册高德开发者</strong>
        <p>进入<a href="https://lbs.amap.com/" onClick={external.open} target="_blank" rel="noreferrer">高德开放平台官网</a>，用手机号注册或登录，完成实名认证。</p></li>
      <li><strong>创建密钥</strong>
        <p>进入<a href="https://console.amap.com/dev/key/app" onClick={external.open} target="_blank" rel="noreferrer">控制台 → 我的应用</a>，点击「创建新应用」。在应用中添加 Key，服务平台选择「Web 服务」，将生成的 Key 粘贴到输入框并保存。</p></li>
    </ol>
    {external.error && <p className="tiny muted" role="status">{external.error}</p>}
    </details>
  </div>;
}

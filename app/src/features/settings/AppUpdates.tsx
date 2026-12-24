import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { focusManager, useQueries, useQueryClient } from '@tanstack/react-query';
import { ChildPageLink, useReturnToParent } from '../../ui/pageNavigation';
import { SettingsPage } from './SettingsPage';
import { deferred } from '../../ui/deferred';
import { readSetting } from '../../data/localDatabase';
import { useSetting } from '../../data/preferences';
import { afterSkipped, backupDownloads, checkUpdates, compareBuild, displayRelease, skipKey, gitcodeRepository, githubRepository, installedPackageUrl, officialWebsite, packageFormats,
  releasePlatform, releaseRepositoryUrl, validReleaseRepository } from '../../data/releases';
import type { ReleaseUpdate } from '../../data/releases';
import { nativeSettings } from '../../platform/settings';
import { checkLinkAccess } from '../../platform/linkAccess';
import { useExternalLink } from './useExternalLink';
import { asset, Sheet, Switch } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { disclaimer } from '../account/pages';

const LicenseText = deferred(() => import('./LicenseText').then(m => m.LicenseText));

function repository(value: string | undefined, fallback: string) {
  const path = value?.trim() ?? '';
  return validReleaseRepository(path) ? path : fallback;
}
const repositories = {
  github: repository(import.meta.env.VITE_RELEASE_REPOSITORY, githubRepository),
  gitcode: repository(import.meta.env.VITE_GITCODE_RELEASE_REPOSITORY, gitcodeRepository),
};
const githubReleases = releaseRepositoryUrl('github', repositories.github) + '/releases';
const gitcodeMirror = releaseRepositoryUrl('gitcode', repositories.gitcode);
const platform = releasePlatform(Capacitor.getPlatform());
const compareInstalled = (release: ReleaseUpdate, build: number) => compareBuild(release, __LEAPMORE_VERSION__, build);
const [major, minor, patch] = __LEAPMORE_VERSION__.split('.');
const simulatedRelease: ReleaseUpdate = {
  tag: 'v' + major + '.' + minor + '.' + (Number.parseInt(patch, 10) + 1),
  url: githubReleases, source: 'github', prerelease: false,
  pages: { github: githubReleases, gitcode: gitcodeMirror },
  githubNotes: '### 行程记录\n- **新增手动结束**，保存当前行程并继续后台记录。\n- 优化驶入地库后失联时的行程结束判断。\n\n### 交互优化\n- 从记录设置返回时，恢复原来的标签页。',
};
export const aboutPath = '/mine/about';
const UpdateContext = createContext<{
  installedBuild: number;
  manualCheck: () => Promise<ReleaseUpdate | null>;
  notify: boolean; setNotify: (value: boolean) => void;
  availableRelease: ReleaseUpdate | null;
  notice: ReleaseUpdate | null;
  dismiss: () => void;
  skip: (tag: string) => void;
} | null>(null);

export function useUpdateNotifications() {
  return useContext(UpdateContext)!.notify;
}

export function AppUpdateProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [installedBuild, setInstalledBuild] = useState(Number(__LEAPMORE_BUILD__));
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || platform === 'openharmony') return;
    // HarmonyOS versionCode includes a platform-specific offset. Its bundled
    // build is already in the canonical units used by the update feed.
    void App.getInfo().then(info => {
      const build = Number(info.build);
      if (info.version === __LEAPMORE_VERSION__ && Number.isSafeInteger(build) && build > 0) setInstalledBuild(build);
    }).catch(() => { /* Keep the packaged value for hosts without native app info. */ });
  }, []);
  const [notify, setNotify] = useSetting('notifyUpdates', true);
  const [skipped, setSkipped] = useSetting('skippedUpdate', '');
  const [availableRelease, setAvailableRelease] = useState<ReleaseUpdate | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const generation = useRef(0);
  const check = useCallback(() => {
    const source = readSetting<string>('updateSource', 'github') === 'gitcode' ? 'gitcode' : 'github';
    return client.fetchQuery({
      queryKey: ['release-check', platform, source], queryFn: () => checkUpdates(source, repositories, platform),
      staleTime: 0, retry: false, networkMode: 'always',
    });
  }, [client]);

  useEffect(() => {
    let active: boolean | undefined;
    function onFocus(focused: boolean) {
      if (focused === active) return;
      active = focused;
      const attempt = ++generation.current;
      if (!focused) return;
      setDismissed(false);
      void check().then(result => {
        if (attempt === generation.current) setAvailableRelease(result);
      }).catch(() => { /* Only manual checks display network errors. */ });
    }
    const unsubscribe = focusManager.subscribe(onFocus);
    onFocus(focusManager.isFocused());
    return () => { generation.current++; unsubscribe(); };
  }, [check]);

  async function manualCheck() {
    const attempt = ++generation.current;
    setDismissed(true);
    const result = await check();
    if (attempt === generation.current) setAvailableRelease(result);
    return result;
  }
  const notice = notify && !dismissed && availableRelease && compareInstalled(availableRelease, installedBuild) > 0 &&
    afterSkipped(availableRelease, skipped) ? availableRelease : null;
  return <UpdateContext.Provider value={{ installedBuild, manualCheck, notify, setNotify, availableRelease, notice,
    dismiss: () => setDismissed(true),
    skip: tag => setSkipped(tag),
  }}>{children}</UpdateContext.Provider>;
}

function downloadLinks(release: ReleaseUpdate | null, installedBuild: number) {
  const compare = release ? compareInstalled(release, installedBuild) : 0;
  const url = (compare >= 0 ? release?.downloadUrl : undefined) ??
    (release && compare === 0 ? installedPackageUrl(__LEAPMORE_VERSION__, platform, repositories.github) : undefined);
  const tag = compare > 0 ? release!.tag : 'v' + __LEAPMORE_VERSION__;
  return [
    ...(url ? [{ label: '下载 ' + tag + ' · ' + packageFormats[platform], url, file: true }] : []),
    ...(url && release?.backupUrl && release.backupUrl !== url ? [{ label: 'GitHub 下载源', url: release.backupUrl, file: true }] : []),
    { label: 'GitHub 发布页', url: release?.pages.github ?? githubReleases, file: false },
    { label: 'GitCode 镜像仓库', url: gitcodeMirror, file: false },
    { label: '夸克网盘备用下载', url: backupDownloads, file: false },
  ];
}

type Destination = ReturnType<typeof downloadLinks>[number];

function sourceName(url: string) {
  switch (new URL(url).hostname) {
    case 'github.com': return 'GitHub';
    case 'gitcode.com': return 'GitCode';
    default: return '官网';
  }
}

function PackageDownload({ files, busy, onDownload, onChange }: {
  files: Destination[]; busy: boolean; onDownload: (url: string) => void; onChange: () => void;
}) {
  const [selected, setSelected] = useState('');
  const file = files.find(link => link.url === selected) ?? files[0];
  const multiple = files.length > 1;
  const label = busy ? '下载中…' : multiple ? <>下载 {packageFormats[platform]}<small>{sourceName(file.url)}</small></> : file.label;
  const style = 'btn secondary update-destination';
  return <div className="package-download">
    {Capacitor.isNativePlatform() || Capacitor.getPlatform() === 'openharmony'
      ? <button type="button" className={style} disabled={busy} aria-busy={busy}
          onClick={() => onDownload(file.url)}>{label}</button>
      : <a className={style} href={file.url} download rel="noreferrer">{label}</a>}
    {multiple && <label className="package-source">
      <Icon name="chevrond" size={16} />
      <select aria-label="选择下载源" value={file.url} disabled={busy}
        onChange={event => { setSelected(event.target.value); onChange(); }}>
        {files.map(link => <option key={link.url} value={link.url}>{sourceName(link.url)}</option>)}
      </select>
    </label>}
  </div>;
}

function UpdateLink({ link, open }: {
  link: Destination; open: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  return <a className="btn update-destination text-link" href={link.url}
    onClick={open} target="_blank" rel="noreferrer"><span>{link.label}</span><Icon name="external" size={15} /></a>;
}

function noteText(text: string) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g).map((part, index) => {
    if (index % 2 === 0) return part;
    if (part.startsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    return <em key={index}>{part.slice(1, -1)}</em>;
  });
}

function ReleaseNotes({ body }: { body: string }) {
  const id = useId();
  const preview = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const box = preview.current!;
    if (expanded) return;
    const measure = () => setOverflow(box.scrollHeight > box.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(box.firstElementChild!);
    return () => observer.disconnect();
  }, [expanded, body]);
  const content: ReactNode[] = [];
  const lines = body.split(/\r?\n/);
  const bullet = /^\s*[-+*]\s+/;
  const heading = /^(#{1,6})\s+/;
  let items: ReactNode[] = [];
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (bullet.test(line)) {
      items.push(<li key={index}>{noteText(line.replace(bullet, ''))}</li>);
      continue;
    }
    if (items.length) {
      content.push(<ul key={'list-' + index}>{items}</ul>);
      items = [];
    }
    if (!line) continue;
    content.push(heading.test(line) ? <h4 key={index}>{noteText(line.replace(heading, ''))}</h4> :
      <p key={index}>{noteText(line)}</p>);
  }
  if (items.length) content.push(<ul key="last-list">{items}</ul>);
  return <section className="about-release-notes" aria-label="更新说明">
    <div className="about-notes-header">
      <h3>更新说明</h3>
      {overflow && <button type="button" className="link" aria-expanded={expanded} aria-controls={id}
        onClick={() => setExpanded(value => !value)}>{expanded ? '收起' : '展开全部'}<Icon name="chevron" size={14} /></button>}
    </div>
    <div ref={preview} id={id} className={expanded ? '' : 'about-notes-preview'} data-overflow={overflow}>
      <div className="about-notes-body">{content}</div>
    </div>
  </section>;
}

export function AppUpdateNotice() {
  const { notice, dismiss } = useContext(UpdateContext)!;
  return notice ? <AvailableUpdate release={notice} dismiss={dismiss} /> : null;
}

function AvailableUpdate({ release, dismiss }: { release: ReleaseUpdate; dismiss: () => void }) {
  const [available, setAvailable] = useState(false);
  useLayoutEffect(() => {
    const update = () => setAvailable(!document.querySelector('dialog[open]') &&
      !document.activeElement?.matches('input, select, textarea, [contenteditable]'));
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', update);
    update();
    return () => {
      observer.disconnect();
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', update);
    };
  }, []);
  if (!available) return null;
  return <div className="app-update-notice">
    <span role="status">发现新版本 {displayRelease(release)}</span>
    <ChildPageLink className="link" to={aboutPath} onClick={dismiss}>查看更新</ChildPageLink>
    <button type="button" className="iconbtn" aria-label="稍后提醒" onClick={dismiss}><Icon name="x" size={16} /></button>
  </div>;
}

type ReleaseCheck = 'idle' | 'checking' | 'unavailable' | 'ready';

export function AboutPage({ simulateUpdate }: { simulateUpdate: boolean }) {
  const close = useReturnToParent('/mine');
  const { installedBuild, manualCheck, notify, setNotify, availableRelease, dismiss, skip } = useContext(UpdateContext)!;
  const onOpen = useRef(dismiss);
  useEffect(() => onOpen.current(), []);
  const [result, setResult] = useState<ReleaseCheck>('idle');
  const [details, setDetails] = useState(false);
  const { open, error } = useExternalLink();
  const [checkedAt, setCheckedAt] = useState(0);
  const latest = simulateUpdate ? simulatedRelease : availableRelease;
  const destinations = downloadLinks(latest, installedBuild);
  const files = destinations.filter(link => link.file);
  const [downloading, setDownloading] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState('');
  async function download(url: string) {
    if (downloading || simulateUpdate) return;
    setDownloading(true);
    setDownloadStatus('');
    try {
      const { saved } = await nativeSettings.downloadPackage({ url });
      setDownloadStatus(saved ? '安装包已保存' : '已取消保存');
    } catch {
      setDownloadStatus(files.length > 1 ? '下载或保存失败，请重试或点右侧箭头切换下载源。' : '下载或保存失败，请重试或使用其他下载渠道。');
    } finally { setDownloading(false); }
  }
  const website = { label: 'LeapMore 官网', url: officialWebsite, file: false };
  const targets = [website, ...destinations];
  const probes = useQueries({ queries: targets.map(({ url, file }) => ({
    queryKey: ['release-link', checkedAt, url], queryFn: () => checkLinkAccess(url, file), enabled: checkedAt > 0,
    staleTime: Infinity, gcTime: 60_000, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false, networkMode: 'always' as const,
  })) });
  const access = checkedAt ? Object.fromEntries(targets.map(({ url }, index) =>
    [url, probes[index].data ?? (probes[index].isError ? '无法连接' : '正在检测…')])) : {};
  const checking = result === 'checking' || probes.some(probe => probe.isFetching);
  async function check() {
    if (checking || downloading) return;
    setDownloadStatus('');
    setCheckedAt(0);
    setResult('checking');
    try { await manualCheck(); setResult('ready'); }
    catch { setResult('unavailable'); }
    // Probe only the final URLs, after refreshing the release information.
    setCheckedAt(Date.now());
  }
  const newer = latest && compareInstalled(latest, installedBuild) > 0 ? latest : null;
  const status = result === 'checking' ? '正在查询发布版本…' :
    result === 'unavailable' ? '暂时无法查询发布版本' :
    newer ? '发现新版本 ' + displayRelease(newer) + (simulateUpdate ? ' · 模拟' : newer.prerelease ? ' · 预发布' : '') :
    result === 'idle' ? '' : latest ? compareInstalled(latest, installedBuild) < 0
      ? '当前版本高于公开版本' : '当前已是最新版本' : '暂无 ' + packageFormats[platform] + ' 安装包';
  return <SettingsPage title="关于 LeapMore" className="about-sheet">
    <div className="about-brand">
      <img alt="" src={asset('leaplink-icon-simple.png')} width="66" height="66" />
      <div><strong>LeapMore</strong><div>当前版本 v{__LEAPMORE_VERSION__} · Build {installedBuild} · {{ android: 'Android', ios: 'iOS', openharmony: 'HarmonyOS' }[platform]}</div>
        {__LEAPMORE_COMMIT__ && <small>提交 {__LEAPMORE_COMMIT__}</small>}</div>
    </div>
    <div className="about-update-actions">
      <button className="btn ink-button" aria-busy={checking} onClick={() => void check()} disabled={checking || simulateUpdate || downloading}>
        {checking ? '正在检查…' : '检查更新'}
      </button>
      {files.length && !simulateUpdate ? <PackageDownload key={files[0].url} files={files} busy={downloading}
        onDownload={url => void download(url)} onChange={() => setDownloadStatus('')} /> :
        <button type="button" className="btn secondary update-destination" disabled>
          {simulateUpdate ? '下载 ' + simulatedRelease.tag : '下载安装包'}
        </button>}
    </div>
    <div className="about-check-result">
      <span role="status">{status}</span>
      {(newer || checkedAt > 0) && <button type="button" className="link" onClick={() => setDetails(true)}>查看详情</button>}
    </div>
    {downloadStatus && <p className="package-status" role="status">{downloadStatus}</p>}
    {details && <Sheet className="about-check-details" title="更新详情" showClose close={() => setDetails(false)}>
      <p className="sub">{status}</p>
      {newer?.githubNotes && <ReleaseNotes key={skipKey(newer)} body={newer.githubNotes} />}
      {checkedAt > 0 && <section aria-label="下载渠道检测">
        <h3>下载渠道检测</h3>
        {targets.map(({ url, label }) => <div className="about-probe" key={url}>
          <span>{label}</span><small role="status">{access[url]}</small>
        </div>)}
      </section>}
      {newer && notify && !simulateUpdate && <button type="button" className="link about-skip-update" onClick={() => {
        skip(skipKey(newer)); setDetails(false); close();
      }}>此版本不再提示</button>}
    </Sheet>}
    <section className="about-channels" aria-label="下载渠道"><h2>下载渠道</h2>
      <div className="update-links">{targets.filter(link => !link.file).map(link =>
        <UpdateLink key={link.url} link={link} open={open} />)}</div>
    </section>
    <div className="about-update-settings row"><span className="t">打开时提醒新版本<small>包括应用和已连接的个人后端</small></span><Switch label="打开时提醒新版本" checked={notify} action={() => setNotify(!notify)} /></div>
    {error && <p role="status">{error}</p>}
    <details className="about-license">
      <summary>应用说明与开源许可<Icon name="chevron" size={15} /></summary>
      <p className="tiny muted">{disclaimer}</p><b>GNU GPL v3.0</b>
      <LicenseText />
    </details>
  </SettingsPage>;
}

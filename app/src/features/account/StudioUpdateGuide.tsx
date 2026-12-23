import { useState } from 'react';
import type { BackendUpdate } from '../../data/backend/updates';
import { Row, Sheet } from '../../ui/components';
import { ChildPageLink } from '../../ui/pageNavigation';
import { useExternalLink } from '../settings/useExternalLink';

const title = '魔搭空间更新教程';
type Release = Extract<BackendUpdate, { status: 'new' }>;

export function StudioUpdateGuide({ notice }: { notice?: Release }) {
  const [visible, setVisible] = useState(false);
  const link = useExternalLink();
  return <>
    <Row list label={notice ? '后端有新版本，查看魔搭空间更新教程' : title} icon={notice ? 'refresh' : 'info'} title={notice ? '后端有新版本' : title}
      sub={notice && title} right={notice && 'v' + notice.latest} onClick={() => setVisible(true)} />
    {visible && <Sheet className="studio-guide-sheet" title={title} showClose close={() => setVisible(false)}>
      <div className="studio-guide">
        {notice && <>
          <strong>当前 v{notice.installed} · 可更新至 v{notice.latest}</strong>
          {notice.notes.length > 0 && <ul>{notice.notes.map((note, i) => <li key={i}>{note}</li>)}</ul>}
          <p><ChildPageLink to="/backend" onClick={() => setVisible(false)}>前往账号与连接</ChildPageLink></p>
        </>}
        <p><strong>请在自己原来的非公开创空间更新。</strong> 公开模板更新后，已复制的空间不会自动跟着更新。保留原存储、密钥和配对，不要重新复制空间或退出零跑子账号。</p>
        <h3><span>1</span>打开原空间，检查版本</h3>
        <p>登录魔搭，核对空间名称和所属账号。进入「内容」，用管理员密文（<code>LEAPMORE_ADMIN_TOKEN</code>）解锁管理台，展开「后端」版本栏，点「检查更新」。</p>
        <p>提示「暂无新版」就不用操作。暂时查不到时请稍后再试。如果看到「生成两份密文」，先确认打开的是自己的空间，并核对「空间管理 → 部署设置」中的原密文，别生成新的。</p>
        <h3><span>2</span>先备份，再准备更新</h3>
        <p>等行程和充电结束。到「备份与恢复」点「下载加密备份」，确认已保存 <code>.leapmore-backup</code> 文件，并另存原数据密钥（<code>LEAPMORE_DATA_KEY</code>）。记下车辆尾号、记录开关、电池容量和已配对手机。</p>
        <p><strong>找不到原密钥，或不确定重新部署后能否保留原存储，请先暂停。</strong> 备份可找回记录，但不含可直接使用的账号登录信息和手机授权。正常更新无需导入备份。</p>
        <details>
          <summary>有「准备更新」按钮</summary>
          <p>核对新版说明，勾选「我已保存备份和原数据密钥」，点「准备更新」。等到出现「已准备…，请重新部署」再继续。已经准备好就直接看第 3 步。</p>
          <p>暂时不方便重新部署时，点「取消已准备的更新」。否则空间下次启动就会尝试切换，包括平台自动重启。</p>
        </details>
        <details>
          <summary>旧空间没有版本栏，或提示手动更新</summary>
          <p>例如 0.4.0 需要先在原空间更换一次部署文件。以后管理台有「准备更新」时，直接用上面的方法。</p>
          <ol>
            <li>打开<a href="https://github.com/MiRaToo/ha-leapmotor-cn/releases" onClick={link.open} target="_blank" rel="noopener noreferrer">后端版本发布页</a>，找目标版本的「魔搭离线部署助手」或「魔搭上传包」。如果两者都没有，先保留旧版，不要下载自动生成的 Source code 代替。</li>
            <li>用浏览器打开助手 HTML，点「保存上传包」。跳过新建空间和生成密文。已有上传包可直接继续。</li>
            <li>只解压外层 ZIP 一次。确认有 <code>Dockerfile</code>、<code>LICENSE</code>、<code>README.md</code> 和 <code>leapmore-source.zip</code>。最后一个 ZIP 保持原样。</li>
            <li>回到原空间的「空间文件」，在最外层一起上传并替换这四个文件，确认保存。不要多套一层文件夹，不要上传备份、密钥或助手 HTML。</li>
          </ol>
          {link.error && <p role="alert">{link.error}</p>}
        </details>
        <h3><span>3</span>在原空间重新部署</h3>
        <p>打开「空间管理 → 部署设置」，保留原运行变量、密文、存储、端口和已有的恢复编号。点一次「重新部署」。若上传后已在构建，等待即可。</p>
        <p>部署期间采集会暂停，手机可能短暂离线。等空间显示「运行中」，刷新「内容」页，重新解锁管理台。</p>
        <h3><span>4</span>核对版本、配对和记录</h3>
        <p>确认管理台显示目标后端版本，也可在 LeapMore「我的 → 账号与连接 → 检查后端更新」核对。App 和后端的版本号可以不同。</p>
        <p>核对车辆尾号、记录开关、电池容量和「已配对的手机」里的权限。用原手机下拉刷新「记录」，查看升级前的一次行程和一次充电。能正常同步就无需重新配对。</p>
        <h3>遇到问题怎么办</h3>
        <details>
          <summary>无法准备更新，或提示上次更新未完成</summary>
          <p>确认已勾选备份确认框，行程和充电都已结束。校验失败或空间不足时，先核对当前版本，检查网络和可用存储后重新准备。不要删除数据库腾空间。</p>
        </details>
        <details>
          <summary>记录为空、变成模拟车或要求重新配对</summary>
          <p>先别清除数据、导入或配对。核对魔搭账号、空间、原存储、数据目录（<code>LEAPMORE_DATA_DIR</code>）、原数据密钥和恢复编号（<code>LEAPMORE_RESTORE_ID</code>）。真车的 <code>LEAPMORE_SIMULATE</code> 为 0，模拟车为 1，两种模式的记录和配对分开保存。</p>
        </details>
        <details>
          <summary>启动失败，如何回到上一个版本？</summary>
          <p>仅适用于通过「准备更新」切换的版本。若试启动中断，再启动一次可尝试回到上次可用版本。手动上传的版本无法用下面的方法撤回。</p>
          <p>仍需回退时，在原空间「部署设置」临时添加运行变量 <code>LEAPMORE_UPDATE_ROLLBACK</code>，值填 1，重新部署。核对版本、记录和授权后，移除该变量再重新部署。回退只切换程序，不会把数据恢复到过去。</p>
          <p>如需反馈，请说明前后版本、出错步骤和提示文字。截图请遮住地址、车架号、密钥、令牌和配对码。</p>
        </details>
      </div>
    </Sheet>}
  </>;
}

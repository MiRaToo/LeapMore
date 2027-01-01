# LeapMore

<img src="icons/brand/leaplink-icon-simple.png" alt="LeapMore 应用图标" width="72">

**开源免费 · 面向中国大陆零跑车主的第三方车辆助手**

用手机看车况、远程控车、记录行程和充电。也可以让 Home Assistant（HA）、魔搭或 Docker 后端负责记录，再把数据同步到手机。LeapMore 可以免费下载和使用，项目代码按 [GNU GPL v3.0](LICENSE)（GPL-3.0-only）发布。

[查看 LeapMore 0.2.6 更新说明](docs/releases/v0.2.6.md)

## 魔搭免上传部署

**已经有自己的空间？** 请看[魔搭空间更新教程](https://github.com/MiRaToo/ha-leapmotor-cn/blob/main/docs/STUDIO-UPDATE.md)。在原空间升级即可，无需重新复制或配对。

**[打开部署模板，生成密文](https://modelscope.cn/studios/Sumitt/leapmore-backend)** · [已有密文，直接复制创空间](https://modelscope.cn/studios/fork?target=Sumitt/leapmore-backend)

> **先把「公开」改成「非公开」。** 魔搭复制页可能沿用公开模板的可见性。请确认所有者是自己的账号，再填写密文。

1. 登录魔搭，打开模板，点「生成两份密文」。将数据密钥和管理员密文分别备份，刷新页面后无法找回。
2. 点「复制到我的魔搭」或空间顶部的「复制」。取一个英文名，选**非公开、Docker、免费 CPU**，把两份密文填到同名的密文变量，核对费用后点「复制创空间」。无需下载或上传源码。
3. 等自己的空间显示「运行中」，在「内容」页用管理员密文解锁。默认是模拟车辆。确认空间非公开且有车主授权后，将运行变量 `LEAPMORE_SIMULATE` 设为 `0` 并重启，用零跑子账号登录一次。独立后端 0.4.1 起，有里程权限的新车默认开启记录，可在管理台逐车关闭。
4. 点「配对新手机」并复制配对链接。在支持个人后端的 LeapMore 选择「连接个人后端 → 魔搭」，粘贴链接，再单独填写自己的[魔搭只读令牌](https://modelscope.cn/my/settings/token)。手机无需再登录零跑。已用手机登录的用户也可只同步记录。

公开模板没有车辆或管理接口。令牌能读取你账号下的其他资源，只填在自己的手机上。免费资源可能休眠，期间会漏记，请定期备份。[手机配对与模式切换](docs/backend-migration.md)

## 个人后端（试用）

LeapMore **0.2.6** 可继续连接 LeapToHA 0.4.0。使用虚拟组网、端口映射或反向代理时，需要 [LeapToHA 0.4.3](https://github.com/MiRaToo/ha-leapmotor-cn)。自管 Docker 已经启动时，按[网页短信登录步骤](docs/backend-migration.md#自管-docker-怎么用短信登录)操作。零跑验证码填在管理页，LeapMore 只填后端地址和配对码。

[登录与记录迁移说明](docs/backend-migration.md)介绍三种用法。手机可继续直接登录，也可在直连基础上只同步记录，或配对已登录子账号的 LeapToHA、魔搭或 Docker 个人服务。旧版 HA 同步入口保留。

完整后端首次配对默认勾选所选车辆的全部可用权限。生成配对码前可以取消不需要的权限。已配对的手机可以在后端逐车调整定位、车图和媒体、远程控制，再到 App 的「车辆授权」点「刷新授权」，无需重新配对。仅同步记录时默认不含位置，要同步轨迹请生成包含位置的记录专用码。

蓝牙钥匙向所有车型开放申请与续用，按车辆能力和账号授权核验。配对不会自动开通钥匙。安卓和 iOS 均需在手机上确认首次申请或续用原机钥匙，云端签发和近车认证仍待实车验证。完整后端模式暂不提供自动签到。详见[后端模式下的手机设置](docs/backend-settings.md)和[蓝牙钥匙使用指南](docs/backend-bluetooth.md)。

家中只有 HTTP 的 HA 可在集成选项里生成一次性长码，手机选「Home Assistant → HTTP 加密配对」。安卓版可先点「检查地址」，填写手机访问地址和端口。应用内的车辆操作和记录会加密。生成长码的 HA 管理网页仍需可信网络。请查看[连接步骤与风险提示](docs/backend-migration.md)。

## 下载与安装

优先从 [LeapMore 官网](https://leapmore.mirato66.cloud/#download) 下载安装包，也可查看 [GitHub 发布页](https://github.com/MiRaToo/LeapMore/releases/latest)。

| 系统 | 安装方式 |
| --- | --- |
| Android | 下载 APK，可覆盖安装之前的正式版。 |
| 鸿蒙 | 下载 HAP。文件名带有 unsigned 的安装包需要自行签名后安装。 |
| iOS / iPadOS | 同一个 IPA 包含主应用和桌面小组件。使用 SideStore 时选择「Keep App Extensions」，安装后打开 App 同步一次车况，再到桌面添加卡片。使用 LiveContainer 可以运行主应用，容器内的小组件无法添加到系统桌面。 |

打开 App 或从后台返回时会自动检查更新。同一版本会按当前平台的构建号判断更新。在「我的 → 关于 LeapMore」可关闭提醒、手动检查或直接下载安装包。GitHub、GitCode 和夸克网盘入口始终可见。GitCode 与网盘更新可能稍晚，下载时请核对版本号。[GitCode 发布页](https://gitcode.com/MiraRato/LeapMore/releases) · [夸克网盘备用下载](https://pan.quark.cn/s/9e6168a73f21) · [LeapMore 官网](https://leapmore.mirato66.cloud/) · [源码构建指南](app/README.md)

## 界面与功能

[![LeapMore 车况首页、行程卡片、行程详情、充电费用和能耗统计](docs/screenshots/overview.png)](docs/screenshots/overview.png)

截图来自新版应用的 Android 布局，使用演示账号和示意地图。

- 在**车况与远控**中查看续航、胎压和车辆状态。驻车时可按车型和账号权限操作门锁、车窗、后备箱和空调，支持操作密码或系统生物识别。[车况首页](docs/screenshots/vehicle.png) · [车辆控制](docs/screenshots/controls.png) · [空调与加热](docs/screenshots/climate.png)
- **行程与充电**支持左右滑动切换。「最近一次」直接显示进行中或最近一次记录的地图和详情，历史记录可按周、月或全部查看。有采样时，可以分别查看车速或充电功率、电量和电池最低温曲线。在行程列表左滑或打开详情，可把轨迹导出为 CSV 或带地图和图表的 PNG 长图。分享前请留意起终点等位置隐私。每笔充电都可修改电费和电价，也可恢复自动估算。[行程卡片](docs/screenshots/trip-cards.png) · [行程详情](docs/screenshots/trips.png) · [充电记录](docs/screenshots/charges.png)
- **能耗统计**可查看本周、本月行驶里程，以及累计天数、里程和能耗。可按需添加、移除或拖动卡片。手机与 HA 记录支持合并和导出 CSV。[能耗统计](docs/screenshots/statistics.png) · [记录同步](docs/screenshots/data-sources.png)
- **手机直连蓝牙钥匙**支持 Android 和 iOS。车辆与账号获得授权后，可先在手机开通并保存钥匙，靠近车辆时再尝试自动识别和连接。共享账号需要车辆授予对应权限。具体可用功能取决于车型、车辆广播和系统蓝牙权限。
- 在「我的 → 车辆外观」拖动**缩放比例**，可在 70% 到 120% 之间调整车图或车模大小，首页同步显示。每辆车的 2D 和 3D 比例分别保存在本机，点右侧百分比可恢复到 100%。双指缩放 3D 车模后，双击可回到保存的比例。
- **自定义车衣**为车头、车尾、左右侧和车顶各提供 4 个独立槽位，可叠放图片或内置图案、设置渐变两端颜色，并按车辆保存预设。
- **桌面小组件**在 Android、iOS 和鸿蒙提供小、中、大三种布局。中、大卡片右上角使用 LeapMore 的 L+ 标识。在「我的 → 桌面卡片与快捷方式」（iOS 为「桌面卡片与控制中心」）可查看各尺寸，并按车辆开启小组件免密码控车。验证一次操作密码后，即可在已解锁的设备上点按卡片发送指令。iOS / iPadOS 的桌面直控从 17 起可用。[小组件预览](docs/screenshots/widgets.png)
- **系统快捷方式**支持 iOS 快捷指令与控制中心、Android 快捷设置磁贴。在同一页可为每辆车单独开启「快捷方式免密码控车」。首次开启需验证操作密码，之后确认操作即可发送。
- **侧滑返回**：有返回按钮的二级页面可从内容区向右滑动，iOS / iPadOS 也可从屏幕左缘起手，返回目标与按钮一致。有匹配快照时，拖动会露出返回页预览；没有快照时，只拖动当前页，松手后返回。弹层打开时不退页，地图、图表、车模和滑块保留原有手势；显示底部导航的一级标签页不退页。
- **一级页面横滑切换**：在内容区左右拖动，页面跟手移动；松手续滑或回弹。顺序为「车辆 → 行程 → 充电 → 统计 → 我的」，到两端停止。行程和充电共用底部的「记录」入口，首次在这两页之间横滑也会跟手露出目标页。Android 默认使用轻量底栏，可在「我的 → 应用外观 → 底部导航」切换为液态玻璃。iPhone 和 iPad 统一使用系统原生标签栏，外观跟随系统版本和辅助功能设置。
- **弹层下滑**：可关闭的底部弹层支持从拖动条下拉，内容已在顶部时也能从弹层内下拉。滚动列表和输入控件保留原操作；下拉只取消或关闭弹层，不会执行确认操作。

## 开始使用

1. 打开 App 后使用你自己的零跑账号登录并选车。首次选车时，可以选择车型的电池容量预设，或在「我的 → 车辆管理」中稍后填写。也可以先使用演示账号体验界面。
2. 手机登录后，在「我的 → 记录同步」分别开关「手机后台记录」和「从后端同步记录」。只用后端登录时，进入「我的 → 记录同步」，选择自动同步或点「立即同步」。在 HA 或个人服务管理页开启后台采集。切换数据源或关闭采样后，仍可查看本车已保存的手机和 HA 历史，重叠里程只计一次。
3. 使用 HA 作为个人后端时，在登录页选择「连接个人后端 → Home Assistant」。已登录零跑的用户可在「我的 → 记录同步」选择「仅同步记录」，或通过「HA 同步」继续使用原有连接。[LeapToHA 集成](https://github.com/MiRaToo/ha-leapmotor-cn)提供所需的车辆记录。
4. iOS 默认使用 Apple 地图，也可切换至高德。在「我的 → 高德地图 Key」可配置个人 Web 服务 Key，Android 保存后自动使用高德高清底图。静态地图和带地图的长图导出可能消耗个人 Key 额度。

手机采样可能受到车辆上报、网络和后台限制影响。耗电量与电费包含按 SOC、容量及电价计算的估算，实际金额以充电账单为准。

## 隐私与反馈

系统版本将会话凭据放在设备的安全存储中，历史记录保存在本机。零跑车况、HA 同步和地址查询会访问相应服务。显示或导出地图时，应用会向地图服务请求对应区域的底图，轨迹和图表在本机合成。在「我的 → 实验功能」为当前账号开启自动签到后，App 会通过零跑官方页面检查并办理当日签到。反馈问题前，请移除手机号、车架号、精确位置、令牌和操作密码。

遇到网络或车况异常，可从登录页或「我的 → 故障诊断与导出」检测连接。登录并选车后，还可以检查车辆列表、车况和 3D 车模，查看动力类型与续航的判定依据。蓝牙连接失败后可查看手机端的扫描、连接、认证和设置确认记录。已配对的 HA、Docker 或魔搭服务还可提供后台采样、刷新和授权耗时，按当前设备权限合并导出 TXT 或 CSV。[查看诊断方法](docs/backend-bluetooth.md#导出手机和后端诊断)。

LeapMore 与零跑汽车无隶属关系。遇到问题可在 [GitHub Issues](https://github.com/MiRaToo/LeapMore/issues) 提交版本号、设备系统和复现步骤。

## 贡献者与致谢

- [@paulzhaojoy](https://github.com/paulzhaojoy) 分享了 [iOS 蓝牙钥匙实现](https://github.com/paulzhaojoy/leapcontrol-ios-app) 和实车回执，帮助改进蓝牙认证与重连。
- 感谢[所有代码贡献者](https://github.com/MiRaToo/LeapMore/graphs/contributors)和参与实车测试、反馈问题的车主。

## 赞赏

如果 LeapMore 对你有帮助，欢迎自愿支持项目维护。下载、使用及全部功能均免费。

- 爱发电：[支持 LeapMore](https://afdian.com/a/mirato)
- 微信：扫一扫下方赞赏码。

<img src="docs/wechat-reward.png" alt="LeapMore 微信赞赏码" width="220">

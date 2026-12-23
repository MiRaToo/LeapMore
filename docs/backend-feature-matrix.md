# LeapMore 后端功能验收表

2026-12-21 · 本地实验工作区 · 对照 GitHub 主线 `e16e50b` 和 iOS 蓝牙修复 `0b732e4`

**后端整体验收仍未完成。** 24 组中，N05 自动签到仅在直连使用，另外 23 组属于后端目标。N01 在 Android 和 iOS 接入了跨车型的后端首绑与原机续用，仍待实车验收。其余组已有实现或部分验证，仍需在相同车辆、授权、平台和观测数据下比对。下表中的“模拟”均指合成数据或受控回放，不能据此推定真实车辆、真实账号或平台后台行为。

## 三种入口

| 手机入口 | 车辆登录、车况与控车 | 记录和切换影响 |
|---|---|---|
| 登录零跑，保留原有同步 | 手机直连，继续使用本机操作密码、蓝牙与签到 | 沿用手机、原有 HA、混合和关闭选项，无需配对新服务。 |
| 直连后到「记录同步 → 仅同步记录」 | 保持直连。仅接受不具备控车权限的记录设备 | 通过完整 VIN 匹配当前车辆。原来启用手机记录时保留手机记录并开启混合，其他情况只启用同步。断开后保留手机记录或关闭同步，原有 HA 可手动选择。 |
| 「连接个人后端 → 切换到后端」或登录页连接 | 后端管理零跑会话，手机持有设备授权。HA 常规连接另需 HA 授权。局域网 HTTP 由管理员发码，手机只持有设备授权 | 验证后选择是否确认。确认切换会清除手机零跑会话和原控车密码授权，暂停原直连蓝牙钥匙。后端连接时仍可选手机记录，车况来自后端。切回直连需重新登录并重新授权。 |

## 测试环境与证据范围

| 环境 | 本轮证据 | 仍缺的证据 |
|---|---|---|
| 手机直连与旧版 HA | [直连回放](../app/tests/browser-local-session.mjs)、[版本升级](../app/tests/browser-upgrade.mjs)、[旧版 HA 回放](../app/tests/browser-ha.mjs)。包含旧版页面实际写入模拟会话、混合去重、离线和恢复 | 旧版登录会话验证来自浏览器同源升级。真机安全存储迁移待测。 |
| HA 后端 | [浏览器回放](../app/tests/browser-backend.mjs)和[隔离 HA 联调](../app/tests/browser-standalone-ha.mjs)已通过。后者分别运行真实 HA 2024.11.0 和 2026.12.2，使用临时授权与模拟车辆，覆盖配对、锁控、行程和充电、重载、保留里程但撤销控制和定位、撤销设备。服务侧复测见 LeapToHA 仓库的 `docs/LEAPMORE-HA.md` | 本行的测试在隔离 HA 上运行。真实零跑账号、设备权限和车辆联调待验证。 |
| 独立服务 | [浏览器回放](../app/tests/browser-backend.mjs)覆盖 HTTP 协议。[跨仓联调](../app/tests/browser-standalone.mjs)启动本机 Python 服务，以模拟车辆验证管理员配对、第二辆车、锁控、记录、重启和撤权 | 上游登录、车辆和回执均为模拟，未实车验证。 |
| 常驻 Docker | 本机隔离 Linux 通过镜像首次构建、Compose 启动、异常停机、加密恢复及旧授权失效。复测入口是 LeapToHA 仓库的 `tools/check_standalone_docker.py` | 未部署到用户环境。仍需验证真实车辆长期采集、网络超时、存储迁移和采样缺口。 |
| 魔搭 Docker | 实际免费创空间已验证构建、嵌入管理页和外部 API。非公开模式下使用临时只读魔搭令牌，完整和仅记录两种设备的 40 次 HTTPS 请求通过。另用真实网关核对了 6 次模拟 C10 指令与车况，记录专用设备控车被拒绝。验证后已撤销测试设备和临时令牌。 | 网页体验地址不能直接作为手机 API。专用 API 另需魔搭鉴权。未验证实车、零跑外网接入、长时间运行、休眠唤醒或平台存储长期性。 |
| 原生宿主 | iPhone 16 模拟器覆盖安装后保留五项演示偏好。iOS 27.3 和 Android 16 各用一台全新模拟器完成配对、冷启动、记录和原生档案保存。Android 另有 44 项设备端测试通过。HarmonyOS 调试 HAP 本地编译，另用包内页面复测只读同步 | 锁屏、进程退出、后台保活、系统授权和设备蓝牙仍需真机验收。 |

针对魔搭的 `node tests/browser-standalone.mjs --studio-direct --packaged --controls` 用本机假网关检查最终手机页面、平台凭据更新、20 个模拟操作以及导出与重启。去掉 `--packaged --controls` 并加上 `--records --sources` 检查手机直连和仅同步记录。两者均需独立的本机回环测试环境。`tools/check_unattended_history.py` 在独立服务端用加速时钟从空档案生成行程与充电、校验分页和重启后的增量读取。

## 逐项状态

表中“后端回放”涵盖 HA 和独立 HTTP 两条模拟路径。“直连专项”指 `browser-local-session.mjs` 对应的独立参数。“协议”指 [backend-protocol.test.ts](../app/tests/backend-protocol.test.ts) 检查请求与字段。“工作线程”指 [backend-quick-worker.test.ts](../app/tests/backend-quick-worker.test.ts) 检查原生控车逻辑。未列入已验内容的动作要继续复测。

| 编号 | 实现与复测入口 | 已验证的范围 | 缺口 |
|---|---|---|---|
| A01 账号与车辆 | 登录、后端配对、选车、连接管理 | 直连短信、续期与旧版升级回放。后端双车选第二辆、取消与确认切换、离线断开、重新直连、重授权、撤权后离线重开。协议覆盖共享到期。 | 不同角色真机迁移、共享实际到期和各平台正式安装包升级待测。 |
| A02 车辆设置 | 车辆管理、昵称、能源、常用操作 | 直连切车、纯电与增程识别、容量和电价记忆。协议检查直连与后端收藏范围。 | 两后端须逐车核对车型、年款、电池预设、别名和常用操作。 |
| A03 首页与实时车况 | 首页刷新、车控、座舱、充电 | [同源回放](../app/tests/backend-parity.mjs)按 6 种车型、33 帧报文逐项比对 49 个车况字段和嵌套数据。浏览器检查刷新、采集时间、离线快照和过期禁控。 | 车外温度原始读数缺失，两边均为空。各款实车的年款差异、传感器缺失与更新延迟待验证。 |
| A04 定位与媒体 | 首页、车辆位置、地点搜索、发送目的地、驻车照片 | 同源回放覆盖有符号坐标、后备组、越界、脱敏、照片采集时间、图片去重和模型预览。后端回放打开照片、拒绝外链，撤销定位后隐藏位置。协议检查导航入参。 | 地图切换、真实地址与坐标转换、真实照片内容、车机收到目的地待核对。 |
| A05 车辆外观 | 车辆外观、模型缓存与回退 | 直连专项 `--vehicle-appearance-only` 覆盖 2D、3D 和缓存。后端回放检验双资源包解码、仅图片与无模型回退。 | 合成资源包未验证真实大模型渲染。商城车型、各面车衣、渐变、车漆和预设待逐项比对。 |
| C01 车身 | 首页、车控、快捷入口 | 两后端实跑模拟车辆的锁控、车窗、遮阳帘、尾门和寻车页面，核对取消不提交。另有状态查询和丢失回执回放。直连专项 `--window-control-only` 检查开度回读。 | 遮阳帘、各档开度、尾门及寻车真实响应待核对。 |
| C02 空调 | 空调页、快捷入口 | 两后端实跑开关、单独调温、调温与方向盘加热组合、风挡除霜。修正页面把座椅字段误发给空调接口的问题。直连回放验证操作密码与除霜确认。 | 两后端逐车型验证温度、风量、自动与手动、各模式和页面记忆。 |
| C03 舒适配置 | 座舱、座椅、方向盘与后视镜 | [座舱单测](../app/tests/cabin.test.ts)与协议检查座位参数、档位和能力映射。两后端实跑二排左座、方向盘、后视镜三项连发。 | 各排各座实际档位、折叠限制和加热通风回读待测。 |
| C04 备车 | 立即备车、预设、预约管理 | 两后端实跑冬季预设备车，并在预约列表增加、核对、删除一项预约。另有工作线程模拟备车。 | 组合目的地、编辑、重复、启停、删除和执行后确认待实测。 |
| C05 充电与预热 | 充电、充电计划、电池预热 | 后端车主及共享车均要求控制权限、对应能力和上游授权。预约 190 与健康充电 480 分开判断。两后端实跑预约充电、预热、上限 90% 改为 85% 及健康充电开启后的上限保护。回放验证只授其一、刷新无越权、撤权隐藏旧设置，功率和充电历史仍可读。直连专项 `--health-charging-only` 验证原有联动与防重。 | 冲突、预约全周期、停止充电、解锁充电枪、预热回读待测。 |
| C06 哨兵 | 车控中的哨兵入口 | [哨兵逻辑](../app/src/features/vehicle/useLiveSentry.ts)接入车辆客户端。直连专项 `--sentry-only` 覆盖主账号三档、前台复核、行驶跳过、权限变化。 | 后端保持与取消、退后台再返回、主子账号真实能力待核对。 |
| C07 验证与失败恢复 | 操作密码、每次确认、查询车况 | 后端回放密码错误、锁定和未设置，提交结果未知时仅查询原编号。直连专项 `--operation-pin-only`、`--door-lock-timeout-only` 和工作线程覆盖取消、超时、重复提交防护。 | 真实生物识别、长时断网、切车中断及车端回执仍待验证。 |
| R01 记录来源 | 数据管理、记录同步、后台指南、手动记录、诊断 | 直连、仅同步记录、切换到后端和断开回归。拒绝控车越权和 VIN 不符，换账号与迟到响应不恢复旧授权。[iOS 采样](../app/tests/backend-trip-sampler.test.ts)及 [Android 采样](../app/native/android-test/BackendRecordingTest.java)用模拟车况。 | 真机前后台交接、手动开始和结束、断网后继续、系统清理进程待测。HarmonyOS 沿用现有手机采集限制。 |
| R02 行程 | 记录、行程详情、轨迹与曲线 | 旧版 HA 回放含活动行程、采样曲线与历史。同源回放核对 2 km 行程、最高车速、电池温度、轨迹和续航。未授权定位时拒绝轨迹请求。服务缺少位置脱敏声明时仅请求能力说明。 | 后端长列表、手动结束后继续、跨工况续航、长间隔缺口和补记待实测。 |
| R03 充电 | 充电记录、曲线、费用设置 | 旧版 HA 回放含活动充电、官方与采样记录、计费。后端回放核对充入量。直连专项 `--charge-cycle-only` 验证手机采样关闭后的官方历史。 | 两后端必须逐条区分官方充入量和估算，复核地点、交直流、功率、温度、费用修正与恢复。 |
| R04 历史一致性 | 切换来源、清理本地记录、轨迹导出 | [合并单测](../app/tests/combined-records.test.ts)、[导出单测](../app/tests/track-export.test.ts)、直连与 HA 混合去重、后端离线读缓存。[七天档案](../app/tests/browser-backend-archive.mjs)验证增量、无定位重配及导出核验。旧版 HA 本地删除后未删除服务记录。[本机副本](../app/tests/backend-history-copy.test.ts)验证费用、去重和去除位置。 | 后端卸载与重装、跨月局部重叠、不同平台交接、CSV 和带地图的 PNG 长图待逐端核对。 |
| R05 统计 | 统计页与编辑卡片 | 同源回放覆盖 9 项统计与充电读取。HA 和独立服务浏览器回放分别核对 25 张卡片主读数、趋势图切换和日历选日。直连专项 `--stats-layout-only`、`--energy-recovery-only` 覆盖布局、缓存与失败恢复。 | 两种后端的实际历史、多时区跨月、长时间离线、拖动排序、复杂电价和逐个图表数据点仍待检查。 |
| N01 蓝牙钥匙 | 车辆 → 控制 → 蓝牙钥匙 | [Android 与 iOS 测试版](backend-bluetooth.md) 可在额外授权后由后端申请，原机可以续用。三种部署包均经过合成首绑、复用、撤权及重试测试。 | 需要实测零跑云能否给这部配对手机签发、原有直连记录续用、近车认证、感应区、自动解闭锁和离线期限。其他平台和车型仍不支持通过此入口开通。 |
| N02 桌面小组件 | 桌面卡片与控制中心或快捷方式 | 直连专项 `--widget-direct-only`。后端回放检查撤权后免密码入口，iOS 和 Android 工作线程模拟七种动作。Android 模拟器执行 [6 项布局测试](../app/native/android-test/WidgetLayoutTest.java)，检查各尺寸、空白卡片和地图授权。HarmonyOS 代码已编译。 | 三端系统桌面实际显示、地图、锁屏限制、主 App 未启动、系统刷新、撤权后缓存待真机复测。 |
| N03 系统快捷操作 | iOS 快捷指令与控制中心、Android 快捷设置 | 工作线程模拟备车、通风、寻车、确认与授权变化。后端回放核对收窄权限后不可绑定该车。Android 模拟器执行 [4 项宿主授权测试](../app/native/android-test/QuickAccessTest.java)，检查通道、操作密码、直连续期与数据范围。 | 两组备车、所有空调预设、关窗通风、锁车与寻车须经系统原生入口复测。 |
| N04 近车与演示 | 演示账号 → 车控 → 中控手机遥控器 | 源码保留[演示入口](../app/src/features/vehicle/VehicleControl.tsx)和[平台能力判断](../app/src/features/vehicle/vehicleBluetooth.ts)。直连回放含切换演示账号后恢复。 | 本轮未验证量产车机遥控。iOS、Android 的钥匙支持不能证明车机遥控可用。 |
| N05 自动签到 | 手机直连 → 我的 → 实验功能 | [签到单测](../app/tests/check-in.test.ts)覆盖状态和提交逻辑。后端回放验证整车后端模式隐藏入口、不清直连偏好，仅读历史时保持直连入口。 | **后端首版暂缓。** 直连实际签到、前台恢复、同日去重、重试和人工验证提示待线上环境验证。 |
| S01 个人与外观 | 我的、资料、外观、隐私、地图、更新与赞赏 | 复用现有页面，个人资料按账号范围选择。后端回放覆盖部分设置导航。 | 应用图标、主题色、导航、手势、悬浮按钮、地图 Key、更新及赞赏仍需逐平台操作。 |
| S02 故障与缓存 | 连接管理、故障诊断与导出、缓存管理 | 支持合并手机蓝牙阶段与后端摘要，按完整连接和记录专用连接分别验证 TXT、CSV，兼容旧服务或离线导出。直连专项 `--cache-only`、`--cloud-recovery-only` 验证缓存、身份与续期。 | 后端仅读取和设置服务允许的身份。诊断内容、TXT 和 CSV 脱敏、模型与蓝牙诊断、完整清理需实机检查。 |

## 接口与数据核对

- [车辆适配器](../app/src/data/backend/client.ts)用 [直连客户端](../app/src/data/cloud/LiveClient.ts)的公开类型做编译检查。29 个公开成员覆盖车辆与状态 3 项、诊断 3 项、媒体 6 项、校验与控制 4 项、配置及回读 4 项、统计与充电 9 项。签名匹配不代表能力等价，`getBluetoothKey` 目前明确返回不可开通，`bluetoothStatus` 仅检查后端状态。
- [16 类指令](../app/src/data/cloud/remote.ts)均做入参和请求绑定检查，含 `lock`、`trunk`、`shade`、`window`、`find`、`climate`、`seat`、`cabinHeat`、`charge`、`stopCharge`、`unlockChargeConnector`、`sentry`、`prepare`、`prepareSchedule`、`preheat`、`navigation`。计划充电和健康充电分支分别覆盖。需分开记录受理、结果未知、状态查询与实际读回，不能以“已发送”结案。
- 以 [CarState](../app/src/data/types.ts) 的 49 个顶层字段为准。按车辆和时间、能源、车身与轮胎、座舱、行驶与位置、电池与充电六组逐值检查。后端额外区分采集时间和车辆上报时间。位置、里程和控制权限标志必须是布尔值，迟到的旧读数不能覆盖更新车况或恢复已撤权限。
- 以 [统计卡片清单](../app/src/features/records/energyCards.ts) 的 25 项为准。不同尺寸和图表分别检查。保留未知值、零值与真实缺口，禁止通过插值或替换官方数据掩盖差异。

### 联调补充

- [配对测试](../app/tests/backend-transport.test.ts)和[原生桥接回放](../app/tests/backend-native-pairing.test.ts)检查 iOS、鸿蒙、浏览器和无法获取安装公钥的安卓客户端可正常保留其余权限。安卓完整配对可以登记安装公钥，只读配对不登记，两者都不会发起钥匙申请。[授权刷新测试](../app/tests/backend-access.test.ts)检查相同车辆上报时间下定位与媒体可分别恢复，位置仍须同时通过车辆列表和车况授权。
- 管理员可将配对码限定为「仅同步记录」，完整后端入口拒绝误用，随后仍能从只读入口使用该码。只读设备不调用车况和车控接口。使用完整码进入只读模式默认不带位置，需明确包含位置的记录专用码才能同步轨迹。
- [授权专项](../app/tests/browser-history-access.mjs)检查离线、明确拒绝、恢复、共享到期、缓存读取、导出中断及重启。网络中断可以查看上次有权读取的缓存。失去历史权限后停止展示相应记录，手机直连继续工作。
- [控车页面联调](../app/tests/backend-control-ui.mjs)使用全新安装的浏览器配置、两条真实本机传输路径和模拟车辆。每条路径按提交顺序核对 20 次操作和 20 个不同请求编号。核对仅调温时复用已保存的操作密码，其他操作保留确认框，取消不提交。收窄权限、重载和撤权都不补发。独立后端按每台设备每分钟最多 12 次控制请求的限制分两批执行。协议脚本的 16 类指令与本组 20 次页面操作口径不同。
- [双端专项](../app/tests/backend-devices.mjs)让两个隔离的浏览器配置同时连接一个独立后端的同一辆模拟车。第一台仅配对，不登录零跑。第二台用合成手机会话，只从后端获取记录。两端车况分别显示 70% 和 55%。单独撤销第二台的记录权限后，其手机会话保留，第一台重载后也能继续控车。
- [本机 VIN 历史](../app/tests/browser-history-transfer.mjs)覆盖取消、跨车隔离、并发导入、定位授权、手动电费、原账号缓存移除和入口检查。[升级回放](../app/tests/browser-upgrade.mjs)使用 0.2.0 Build 37 的原始代码生成历史副本，核对升级后的行程、轨迹、费用和零元单价。
- [独立服务联调](../app/tests/browser-standalone.mjs)检查 320 像素管理页、默认授权、双车配对、备份恢复、采集状态、撤权后重启及同机迁移。在第二辆车上分别收回和恢复控车、定位与媒体，检查第一辆车授权保持不变、配对只发生一次。模拟服务没有车模或照片文件，[图片回放](../app/tests/browser-backend.mjs)另用内嵌图片检查原车图和驻车照片在撤权后的隐藏及重新授权后的恢复。填写 23.45 元后切回直连，核对同车记录自动恢复且无手动合并入口。同车重新接入只读历史后，费用保留且充电只计一次。
- 七天模拟档案首次下载 37 页，重启新增一个样本时只读一页。手机上 14 段行程、7 次充电、8,981 条已知关联。21 组的覆盖声明均为 `partial`，与原始协议一致。带定位时有 8,400 个轨迹点。去除定位后，历史传输和档案里均无坐标，轨迹为空。两份导出均通过 Python 离线核验。
- [车模分片](../app/tests/browser-backend-packages.mjs)使用两个共 24,117,470 字节的无脚本合成 ZIP，在独立服务和两个 HA 版本分别传输 47 片，验证重组长度及哈希。真实车型渲染和上游素材可得性仍待验证。
- [后端回放](../app/tests/browser-backend.mjs)核对 25 张统计卡片，离开后返回再核对全部读数，并对两条路径的续航达成率、上次充电后里程和能耗做截图比对。固定期望值仅适用于合成输入。

### HA 局域网加密接入

[手机端协议测试](../app/tests/backend-lan.test.ts)检查自定义网段地址、普通配对码拒绝、加密回复与请求的对应关系、取消、权限拒绝和断网。入口不读取 HA 管理员令牌。测试使用模拟数据，覆盖默认 HTTPS、明确同意的局域网 HTTP 与旧版 HA 同步之间的隔离。支持自定义网段的 IPv4 直连，包含虚拟组网。管理网页与页面上显示的长码仍需可信网络保护。

[原生传输专项](../app/tests/native-lan/README.md)使用真实 Swift 和 Java 加密库，鸿蒙使用接口替身。三端的模拟消息另送入配套 Python 服务检查操作和去重。浏览器回放将测试地址定向到独立回环 HA，通过真实选项表单签发本次短期授权。没有在测试脚本中保存用户的地址、HA 会话或长码。

HA 2024.11.0 和 2026.12.2 均通过局域网配对、模拟车控、历史和撤权。取消警告和误填普通短码均未发出配对请求。新版还验证了 20 次页面提交、四种记录来源和 47 片车模重组。手机登录加后端同步时，模拟控车只通过手机发送。

完整配对测试还在空目录下载一份当前车的档案，调用 `tools/check_history_export.py` 核对样本、行程、充电、关联和摘要，另验证损坏和截断的副本均会被拒绝。

## 本地复测

### 同一份原始数据的离线比对

在 `app/` 运行 [Node 脚本](../app/tests/backend-parity.mjs)。使用支持 `node:module.registerHooks` 的 Node 版本和项目依赖。配套 LeapToHA 可放在同一父目录，也可以把环境变量改为它的绝对路径。脚本在子进程中调用 [Python 回放](../app/tests/backend-parity.py)，禁用字节码写入，拦截外部网络请求，直接读取两端源代码。无需运行 HA 或登录零跑。

```sh
LEAPMORE_SERVICE_ROOT=../../LeapToHA LEAPMORE_PYTHON=python3.12 node tests/backend-parity.mjs
```

本轮样例覆盖 C16 增程、C10 纯电共享车、B01、T03、S01、B10。直连客户端解析车辆列表及原始报文。后端调用 `parse_car_state` 或 `parse_t03_car_state`，再经 `project_vehicle`、`project_state` 和手机后端客户端读取结果。脚本还逐条检查统计与媒体请求的上游方法、路径和参数，要求回放数据全部消费。

- **车况**共 1,617 项顶层比对，嵌套对象逐值检查。48 项有非空样例，`outsideTempC` 两边始终为空。顶层可选字段省略和 `null` 均表示未知，零值和 `false` 分开核对。样例含 T03 的 40.6% 精确电量、4.95 kW 交流充电、挡位和电源状态。缺失或无效开关不当作关闭。C16 在缺少燃油证据的样例中，记录保留原始 117 km，首页依据车型显示 126 km。
- **位置与媒体**按同一组经纬度成对取值，禁止拼接不同来源、越界回落或丢失已知负号。未授权时不向采样帧写入位置。照片和模型用合成地址识别选中的图片，校验时间、顺序和车型，未请求真实图片或模型文件。
- **统计与记录**共 21 组统计、5 组媒体响应。统计覆盖车辆客户端的 9 项读取，包括当日、跨月、交付天数、零值、残缺分项、排名边界、油耗、充电分页去重和位置权限。6 帧连续行驶与停车样本得到单段 2 km、最高 55 km/h、耗电 0.6 kWh、续航达成率约 66.7%。以 90% 效率和每千瓦时 1 元模拟，18.9 kWh 官方充入量对应 21 元估算费用。

另外，[浏览器回放](../app/tests/browser-backend.mjs)将同一份模拟接口响应分别送入独立服务 HTTP 和 HA WebSocket 通道，逐卡读取实际页面数值，包括近 6 周排名、周月累计、上次充电后里程与能耗、能耗构成和费用。这组界面数据与原始报文模拟分别构造，覆盖两段不同的处理过程。统计数值对照使用浏览器回放。原生界面测试单独覆盖配对、车况、记录和文件导出。

### 浏览器与跨仓联调

从当前实验副本的 `app/` 运行，使用项目要求的 Node 版本和本地依赖。浏览器测试会清理测试地址的存储。使用专属临时浏览器配置，在回环地址开启 CDP，切勿复用日常浏览器。以下端口可替换，测试串行运行。开发服务器只用于本地测试。

```sh
npm run typecheck
npm test
npm run dev -- --port 5242 --strictPort
```

另开终端，启动专用 HA 模拟器。原有 HA 回归和直连混合回归各使用一个新模拟实例，以免夹具状态互相影响。

```sh
LEAPMORE_HA_TEST_PORT=8242 LEAPMORE_TEST_APP_PORT=5242 node tests/mock-ha.mjs
```

在运行浏览器测试的终端中设置本机地址。运行后端回放无需实际 HA、零跑账号或服务凭据。

```sh
export LEAPMORE_CDP_ORIGIN=http://127.0.0.1:9542
export LEAPMORE_DEMO_ORIGIN=http://127.0.0.1:5242/
export LEAPMORE_HYBRID_HA_TEST_ORIGIN=http://127.0.0.1:8242
node tests/browser-backend.mjs
node tests/browser-backend.mjs --records-only
node tests/browser-local-session.mjs
node tests/browser-local-session.mjs --widget-direct-only
node tests/browser-upgrade.mjs
```

升级脚本需要本地 Git 历史包含发布提交 `12a5592` 和 `016cbcd`，并有可用的 `tar`。脚本只读导出 Web 源码，复用当前依赖，在临时回环地址加载三个版本。已验证 0.1.9 直接升级至当前版，以及 0.1.9 经 0.1.10 升级至当前版。每条路径在升级过程中仅请求一次模拟短信、登录和换证。直接升级后仍选中原车、原手机记录与直连模式，签到入口保留，未写入后端凭据。脚本退出时清理临时副本。

iOS 原生覆盖验证单独使用一台 iPhone 16 模拟器，系统为 iOS 27.3。先安装从 `e16e50b` 导出的基线包，确认能打开登录页。在该临时设备的 WebKit 容器中预置五项演示偏好，随后保留数据覆盖安装相同包名、相同版本 0.1.13 Build 36 的实验包。已核对安装后的原生程序和网页入口与实验产物一致，演示模式、B10、深色主题、手机记录和主动选择记录标记均保留。首页显示演示车 195 km、42%，B10 未加载 3D 模型。模拟配对链接只验证至系统打开确认框。未测试真机账号、钥匙串或真实配对，完成后已删除这台临时设备。

将直连专项参数换为表内其他参数即可复测对应入口。重新启动 HA 模拟器后运行原有 HA 流程。

```sh
LEAPMORE_HA_TEST_APP="$LEAPMORE_DEMO_ORIGIN" LEAPMORE_HA_TEST_ORIGIN="$LEAPMORE_HYBRID_HA_TEST_ORIGIN" node tests/browser-ha.mjs
```

独立服务联调另需将 `LEAPMORE_SERVICE_ROOT` 指向配套 LeapToHA 工作树，将 `LEAPMORE_PYTHON` 指向已安装其服务依赖的 Python 解释器。执行 `node tests/browser-standalone.mjs`，脚本会在本机回环地址启动临时模拟实例并生成一次性测试凭据。

隔离 HA 联调复用 `LEAPMORE_SERVICE_ROOT`，另将 `LEAPMORE_HA_PYTHON` 指向安装了测试版 Home Assistant 和集成依赖的解释器。执行 `node tests/browser-standalone-ha.mjs`，它调用 LeapToHA 的 `tools/check_app_ha.py` 创建临时 HA 实例和模拟车辆，结束后清理临时凭据。不要填入现有 HA 地址、令牌或车辆信息。

在上面的临时环境中追加以下测试。涉及 HA 的测试可分别使用最低支持版本和当前验证版本。

```sh
node tests/native-lan/check.mjs
node tests/browser-history-access.mjs
node tests/browser-history-transfer.mjs
node tests/browser-standalone.mjs --controls
node tests/browser-standalone-ha.mjs --controls
node tests/browser-standalone-ha.mjs --lan --controls
node tests/browser-standalone-ha.mjs --lan --records --sources
node tests/browser-backend-packages.mjs --lan
node tests/browser-standalone-ha.mjs --records
node tests/browser-standalone.mjs --sources
node tests/browser-standalone-ha.mjs --records --sources
node tests/browser-standalone.mjs --bluetooth-records
node tests/browser-standalone-ha.mjs --bluetooth-records
node tests/browser-backend-packages.mjs
node tests/browser-backend-packages.mjs --ha
node tests/browser-backend-archive.mjs
```

使用 `--sources` 时，先将手机模拟账号与后端只读设备绑定，再逐个切换四种来源。选择「后端同步」、关闭自动同步、重载后核对手机会话与原有设备授权。检查手动同步恢复，并从手机模拟端提交一次解锁。两种后端均只收到配对、车辆和历史请求。关闭「自动同步」只停用定时刷新，打开记录页仍可读取数据。如要暂停历史同步，选择「App 后台记录」或「关闭记录」。

`--bluetooth-records` 在直连账号下同时启用只读后端和模拟的 iOS 蓝牙插件，验证蓝牙手选、列表失效、取消、超时、重试、连接、诊断导出和签到入口。配对前后的手机钥匙保持可用。该测试没有执行签到，也没有在后端模式签发钥匙。

使用 iOS 模拟器包的 `App.app/public` 静态目录也能运行 `--bluetooth-records`。将基址改为鸿蒙 HAP 的 `resources/rawfile/www` 目录后，两个脚本都可运行 `--harmony-records`。测试模拟原生网络和存储插件，保留手机登录与原先的鸿蒙后台记录限制，检查后端同步、只读行程与充电、断开和签到入口。两种测试的服务端使用模拟车，浏览器端的模拟插件无法代替系统及真机验证。

将浏览器基址改为手机安装包中提取的静态资源根目录后，使用 `--packaged --controls` 分别运行两个 `browser-standalone` 脚本。该模式不会导入开发服务器的源文件。浏览器凭据仅存内存，原生冷启动、系统保存和直连混合仍用各自的专项测试覆盖。

从 iPhone IPA 的 `Payload/App.app/public`、Android APK 的 `assets/public`、鸿蒙 HAP 的 `resources/rawfile/www` 分别提供静态文件服务。按实际文件来源选择下列命令之一。使用[临时原生接口替身](../app/tests/backend-native-lan.mjs)检查设备授权的存取、加密报文、文件保存和临时文件清理。只向回环 HA 转发模拟车辆请求。版本检查由内存内的空列表响应，不访问外部服务。iOS、Android 在模拟文件系统中重组被分片的档案，鸿蒙使用文本导出方式，均由独立程序检查下载文件。这些检查不能替代系统文件选择器和实际网络验证。

```sh
node tests/browser-standalone-ha.mjs --packaged --lan --bridge=ios
node tests/browser-standalone-ha.mjs --packaged --lan --bridge=android
node tests/browser-standalone-ha.mjs --packaged --lan --bridge=openharmony --controls
```

双端测试另起一个全新的本机 Chromium 测试配置，使用独立的数据目录与不同的调试端口。例如第二个端口为 9543 时，在原环境运行 `LEAPMORE_SECOND_CDP_ORIGIN=http://127.0.0.1:9543 node tests/browser-standalone.mjs --devices`。请勿使用个人浏览器配置，测试会向本机测试地址写入合成会话。

### Android 原生复测

本轮使用全新 Android 16 AOSP arm64 模拟器（API 36），独立运行 adb 并关闭 USB 和无线发现。确认模拟器身份后启用飞行模式，安装 0.1.13 Build 36 Debug 和配套测试包。共运行 44 项，逐个核对方法名和结束状态，全部通过，无跳过。其中 43 项是[项目原生测试](../app/native/android-test)，另有一项框架包名自检。

- 18 项[直连与后台采样测试](../app/native/android-test/VehicleRecorderTest.java)和 3 项[后端采样测试](../app/native/android-test/BackendRecordingTest.java)，包括前台服务恢复、模拟超时通知、授权收窄与缓存脱敏。
- 12 项[钥匙授权、协议与迁移测试](backend-bluetooth.md#隔离验证)。使用合成凭据和模拟对端，未与蓝牙硬件或车辆通信。
- 4 项快捷操作宿主测试和 6 项小组件布局测试。另生成 21 张 `RemoteViews` 截图，抽查明暗主题、空白卡片、地图布局和无定位时隐藏地图。未将卡片安装在真机桌面。

使用全新、无账号的临时模拟器，指定专用 adb 服务和目标序列号。在 `app/` 同步原生工程、构建并复测。后台服务生命周期测试要求 API 35 以上且没有原会话和采集绑定。

```sh
(
set -e
node scripts/native.mjs android
(cd android && ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest)
export ADB_SERVER_SOCKET="${ADB_SERVER_SOCKET:?请指定专用 adb 服务地址}"
export ANDROID_SERIAL="${ANDROID_SERIAL:?请指定临时模拟器序列号}"
test "$(adb -s "$ANDROID_SERIAL" shell getprop ro.boot.qemu)" = 1
test "$(adb -s "$ANDROID_SERIAL" shell getprop ro.boot.qemu.avd_name)" = "${AVD_NAME:?请指定临时模拟器名称}"
adb -s "$ANDROID_SERIAL" install -t android/app/build/outputs/apk/debug/app-debug.apk
adb -s "$ANDROID_SERIAL" install -t android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s "$ANDROID_SERIAL" shell am instrument -w -r -e widgetSnapshots true com.leapmore.app.test/androidx.test.runner.AndroidJUnitRunner
)
```

另从 `MainActivity` 冷启动确认登录欢迎页。模拟独立服务链接在冷启动和前台都能打开预览，地址可核对，配对码以掩码显示。模拟 HA 链接冷启动停在授权入口，并保留原有 HA 历史同步入口。远程 HTTP 地址、重复配对码参数均未进入配对页。该组入口测试未提交配对。后续[合成账号实测](../app/tests/android-backend/README.md)在独立的本机服务上完成一次设备配对，验证第二辆车、无定位和控制授权、杀进程后重启、行程、充电与撤权。iOS 对应测试见[模拟器界面测试](../app/tests/ios-backend/README.md)。

两端通过模拟器的系统文件选择器实际保存归档，随后用配套 LeapToHA 的 `tools/check_history_export.py` 离线校验。Android 读回 25 个采样，iOS 读回 26 个，均有 1 段行程、1 次充电和 17 条记录与采样的关联。两次运行相互独立，实时采样数会随运行时间改变。iOS 同时验证取消后仍能返回保存。两台模拟器均只给车况与里程权限，未触发真实车辆操作。

另在全新 iPhone 16 模拟器上连接隔离的 HA 2026.12.2，使用测试服务生成的临时 HA 授权和配对码。通过设备授权、杀进程重开、查看行程与充电、取消后再保存。离线读回 25 个采样、1 段行程、1 次充电和 16 条关联。该次连接验证的是常规 HA 授权。另用隔离 HA 验证了局域网加密配对。临时模拟器从欢迎页进入、确认警告和车辆范围、重开应用、查看 3.6 公里行程、核对 25 次采样及一段行程和一次充电，随后打开系统文件选择器。该加密场景仍需复验原生文件写入和读回。两次验证的实际网络均为回环，尚需验证真机与家庭网络。

### 正式验收

正式验收时，分别记录直连、HA、魔搭与常驻 Docker 的版本、平台、角色、车辆配置、授权、输入时刻、输出时刻、差异和复测结果。使用脱敏回放或分时验证，避免同一个零跑账号在两处争用会话。

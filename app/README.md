# 从源码构建 LeapMore

LeapMore 使用 React、TypeScript 和 Vite。Android 与 iOS 使用 Capacitor，鸿蒙使用 OpenHarmony Capacitor 适配器。构建会从 `native/` 生成平台工程。

## 个人后端联调

[魔搭免上传部署](../README.md#魔搭免上传部署) · [打开模板](https://modelscope.cn/studios/Sumitt/leapmore-backend) · [直接复制创空间](https://modelscope.cn/studios/fork?target=Sumitt/leapmore-backend)

0.2.6 保留手机登录与旧版 HA 同步。[登录和记录切换](../docs/backend-migration.md)列出各模式的账号、权限和数据变化。[手机设置](../docs/backend-settings.md)说明记录和电量估算的来源。[蓝牙钥匙](../docs/backend-bluetooth.md)介绍配对权限、设备限制和故障诊断。

## 安装依赖和本地预览

准备 Node.js 22.12 或以上版本和 pnpm 11。从仓库根目录执行：

```sh
cd app
pnpm install --frozen-lockfile
pnpm test
pnpm dev --port 5175
```

浏览器访问 `http://127.0.0.1:5175`，可用演示账号查看车况和记录。执行 `pnpm build` 可生成 Web 构建产物。安装版 App 才能使用设备安全存储、生物识别、桌面卡片等原生功能。

## 本地审查和版本核对

在有完整 Git 历史和标签的干净工作树内，使用 Node.js 24 与锁定依赖运行 `npm run build:identity`。输出包括版本、构建号、提交、原生代码目录树、协议源码摘要和本次 Web 产物的 SHA-256。构建号需高于历史发布版本。同版本修订使用新的构建号和独立标签，脚本只读取标签。

构建完成后执行 `npm run test:browser:ci`。默认启动临时 `google-chrome`，可将 `CHROME_BIN` 指向本机 Chromium 兼容浏览器。脚本只使用回环端口、临时浏览器配置和模拟数据，检查真实 IndexedDB 中断、轨迹导出取消、底图失败和按需加载恢复。

如本机还有已安装依赖的配套后端，可从 `app/` 运行三端离线回放。按本机路径设置这两个环境变量。用例与各宿主差异见[回放说明](tests/recording-parity.md)。

```sh
export LEAPMORE_SERVICE_ROOT=../../LeapToHA
export LEAPMORE_PYTHON=../../venv/bin/python
npm run test:pair
"$LEAPMORE_PYTHON" "$LEAPMORE_SERVICE_ROOT/tools/check_app_contract.py" . --controls
```

**升级和回退。** 首次同步会按授权范围从旧快照分批构建索引，只有完整提交后才启用新数据。卸载应用可能清除本机记录。直接安装旧版无法读取新布局中的增量。降级前暂停采集和同步，备份当前存储并核对完整导出。维护端需在同一应用存储内，对每个已授权档案调用 `restoreLegacyArchive(config, vehicleId, signal)`，对直连帧调用对应实例的 `CloudFrameStore.restoreLegacy()`。重读验证游标、计数和最新记录后才可换回旧版。转换需要额外空间，失败时保留当前版本重试。以上为维护接口，未提供用户可点的降级操作。

## Android

准备 JDK 21 和 Android SDK 36，并设置 `JAVA_HOME` 和 `ANDROID_HOME`。在 `app/` 执行：

```sh
pnpm native:android
cd android
./gradlew :app:assembleDebug
```

调试 APK 位于 `app/android/app/build/outputs/apk/debug/app-debug.apk`。如需分发自己的构建，执行 `./gradlew :app:assembleRelease`，对齐 APK 后用自己的密钥签名。

## iOS

首次同步时会下载固定版本的 [GmSSL](https://github.com/guanzhi/GmSSL/tree/24ae482701a7b124826c382fffc55c19f76d475d) 源码，校验 SHA-256 后缓存到生成的 iOS 工程。主应用使用其中的国密算法处理蓝牙钥匙，随包附带 Apache 2.0 许可证。

完成原生同步后，可在 `app/` 执行 `bash tests/ios-sm/check.sh`，用模拟证书和 Bouncy Castle 应答端测试 iOS 钥匙。需要 JDK 17 或以上版本。脚本默认使用 Gradle 缓存中的 `bcprov-jdk18on-1.87.jar`，也可用 `BCPROV_JAR` 指定路径。

准备 Xcode 26 或以上版本、iOS 26 或以上 SDK，并安装 Ruby 的 `xcodeproj` gem。执行 `pnpm native:ios` 后，用 Xcode 打开 `app/ios/App/App.xcodeproj`。为 App 和桌面卡片扩展选择同一签名团队及可用的 App Group，再编译安装。默认 App Group 为 `group.com.leapmore.app`。个人团队构建时可按自己的签名配置调整 Bundle ID 和 App Group。

执行 `pnpm package:ios` 生成一个真机侧载包 `ios/build/LeapMore-v<版本>-ios.ipa`。该文件带有临时签名，保留主应用与桌面小组件共享车况所需的 App Group。GitHub Actions 的「iOS IPA」工作流在版本标签或手动运行时提供同一份产物。

iPhone 和 iPad 在所有受支持的系统版本上使用 UIKit 原生标签栏。图标由 LeapMore 提供，玻璃效果和降低透明度等辅助功能由系统处理。「行程」和「充电」共用「记录」入口。

Android 默认使用轻量底栏，可在「我的 → 应用外观 → 底部导航」启用液态玻璃。设备会保留用户选择。鸿蒙使用轻量底栏。网页预览可在「我的 → 实验功能」切换玻璃效果。

鸿蒙切换主标签和行程、充电记录时，只在底栏下方的内容层执行动画。回归时冷启动后首次打开「统计」和「我的」，再连续点按、左右滑动，检查文字和图表在整个动画中都没有盖住底栏或出现在手势区。进入详情页和返回时仍使用整页转场。

使用 SideStore 导入 IPA 时选择「Keep App Extensions」，让主应用和小组件一起重签。安装后打开 LeapMore 同步一次车况，再添加小组件。使用 LiveContainer 可导入同一文件运行主应用，容器内的小组件无法注册到系统桌面。[LiveContainer 官方说明](https://github.com/LiveContainer/livecontainer.github.io/blob/main/docs/faq.md)

回归桌面配色时，先在「我的 → 应用外观」选「跟随系统」，用演示车添加小、中、大号卡片。退出主应用后，依次切换系统浅色、深色、浅色，核对文字、按钮和大号位置区域。再分别固定应用浅色和深色，检查系统切换时全彩卡片是否保留手动选择。若系统支持桌面着色或透明效果，另查图标与文字是否清晰。旧版快照只记录了当时的实际配色，覆盖安装后需打开应用同步一次主题选项。

## 鸿蒙

准备 DevEco Studio、支持 API 26 的 HarmonyOS SDK 和 [OpenSSL 3.5.4 官方源码包](https://github.com/openssl/openssl/releases/tag/openssl-3.5.4)。在 `app/` 执行以下命令生成 arm64 与 x86_64 两种架构的库；脚本会先校验源码包的 SHA-256。库输出目录须为新目录，已有构建可复用。

```sh
sh scripts/build-harmony-openssl.sh /path/to/openssl-3.5.4.tar.gz /path/to/ohos-openssl
LEAPMORE_OHOS_OPENSSL_DIR=/path/to/ohos-openssl pnpm native:harmony
```

蓝牙钥匙使用与 iOS 一致的 VehicleSM 和 GmSSL 版本。同步脚本按 `scripts/ios-gmssl.rb` 中固定的版本号和 SHA-256 检查 `ios/App/` 或 `openharmony/` 下的 `gmssl-<版本号>.tar.gz`，缺失时下载并校验。定位、手机采集和蓝牙驱动的源码在 `native/harmony/`。请修改源码后再同步，生成的工程会被覆盖。

在 DevEco Studio 打开生成的 `app/openharmony` 工程，安装模块依赖，以 release 模式构建 HAP。分发前从 `app/` 执行 `node scripts/harmony-release-paths.mjs /path/to/release.hap`，检查安装包是否带有构建机的个人目录路径。

鸿蒙主窗口由 ArkWeb 绘制状态栏和手势区下方的背景。保留 `viewport-fit=cover` 和网页的安全区边距，系统栏使用透明底色。重建后分别在浅色和深色下查看车辆、记录、统计、我的、车辆位置及底部弹窗，检查背景是否连续，标题和按钮是否避开系统栏。使用 DevEco 窗口检查器核对 Web 组件实际高度，自动化工具返回的可点击区域会排除状态栏。

用 DevEco SDK 的 `ark_disasm` 检查未混淆 HAP 内的卡片注册、三种尺寸、深浅色资源以及桌面和应用内预览的编译方法。可在 PATH 中配置工具，或在 macOS 的 `app/` 下执行以下命令。

```sh
DEVECO_SDK_HOME=/Applications/DevEco-Studio.app/Contents/sdk node tests/harmony-widget-package.mjs /path/to/release.hap
```

在模拟器上用演示车辆添加小、中、大号卡片。保留原卡片覆盖安装，核对续航、电量、车门和按钮是否同步变化。将应用退到后台，切换系统深浅色，再检查应用固定配色、系统特大字体、显示缩放和退出演示后的空状态。修改 `WidgetBody.ets` 时将响应式值直接从状态读取，或用单个对象字面量传给 `@Builder`。部分编译器会丢失组件自定义 getter，按值传给构建函数的参数也可能一直停在首帧。

在 `app/` 运行 `node --experimental-strip-types --test tests/harmony-*.test.ts` 检查后台采集、蓝牙状态机和鸿蒙原生接口。默认使用模拟设备，指定 `LEAPMORE_TEST_NATIVE_CIPHER` 为本地测试用的 Node 原生模块绝对路径即可复用 C++ 适配器。还需在签名安装后检查熄屏采集、蓝牙权限及连接、桌面卡片和文件保存。实车验证前请准备实体钥匙。

要验证后端授权回执，沿用 `test:pair` 的 `LEAPMORE_SERVICE_ROOT` 和 `LEAPMORE_PYTHON`，运行 `node --experimental-strip-types tests/harmony-key-parity.mjs`。此测试使用后端的模拟车辆和一次性测试身份，禁用网络，不会开通真实钥匙。

## 同一版本只更新一个平台

以 0.2.1 的 iOS 修订为例。保留 `app/package.json` 的 `version`，将 `buildNumber` 从 38 增至 39。提交修复并核对构建，使用新标签 `v0.2.1-build39` 标记源码，保留原 `v0.2.1` 标签。只构建需要更新的平台。

在原 `v0.2.1` 正式发布中替换同名 IPA，保留 APK 和 HAP。建议把该附件的标签（label）填写为 `Build 39`，方便官网不可用时从 GitHub 核对。更新发布说明中的平台修订内容并运行 **Sync website downloads**。仅替换附件时可手动运行同步工作流，定时任务每六小时检查一次。

同步流程先验证三份文件，再从 IPA 主应用的 Info.plist、APK 的 versionCode 和 HAP 的 module.json 读取各自构建号。鸿蒙减去打包偏移量 1000000。没有 Android SDK 的环境使用 APK 内的 leapmore-build.json。安装包、官网按钮和 `downloads/latest.json` 一起更新。核对 ios 为 39、android 和 openharmony 仍为 38，只有 iOS 下载链接的内容版本应改变。每个平台的跳过提醒只针对当次构建。

## 构建选项

- 应用版本来自 `app/package.json`。官方版本优先查阅官网的 [各平台安装包清单](https://leapmore.mirato66.cloud/downloads/latest.json)。官网暂不可用或清单无效时，应用检查 GitHub 的 `MiRaToo/LeapMore` 和 GitCode 的 `MiraRato/LeapMore`，按当前系统查找带 APK、IPA 或 HAP 的最新版本。自建版本可分别用 `VITE_RELEASE_REPOSITORY` 和 `VITE_GITCODE_RELEASE_REPOSITORY` 指定两个仓库。仓库值格式为 `所有者/仓库名`。
- 用户在 App 中填写自己的零跑、HA 和高德授权。若 HA 只有 HTTP，使用新版 LeapToHA 的[HTTP 加密配对](../docs/backend-migration.md)。填写手机访问的 IPv4、带方括号的 IPv6 地址或域名及端口。支持可信网络中的虚拟组网、端口映射和反向代理，仍受各平台的网络策略限制。自定义构建可用 `LEAPMORE_ANDROID_HA_HTTP_HOST` 将明文连接白名单限定在一个指定的局域网 IPv4 或 `.local` 主机。iOS 可用 `LEAPMORE_IOS_HA_HTTP_HOST` 配置一个明确的 `.local` 主机。
- 发布构建使用默认的关闭 WebView 调试设置。车模由已授权车况接口按需获取，源码仓库只提供查看器代码、通用图标和演示数据。

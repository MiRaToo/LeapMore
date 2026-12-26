# 在已有安卓和 iOS 模拟器上测试设备授权

从 LeapMore 的 `app/` 运行。默认先在已启动的安卓模拟器运行，再使用现有 iPhone 模拟器。测试会临时切到独立的 LeapMore QA。请留出几分钟，等测试结束再使用模拟器。没有新建模拟器、清空设备或重装个人 App 的步骤。

测试只启动一次性的本机 HA 和模拟车，**不要提供家庭 HA 地址、账号、配对码、真实钥匙或操作密码**。模拟器用临时构建的应用访问回环端口 18123。原来的内网地址校验和加密处理仍运行，测试副本只接受固定模拟地址，将请求交给回环服务。公网访问、手机真机路由和蓝牙硬件需要另测。

验证定位、媒体和诊断时，在下方命令最后加 `--views`。测试从两项都未授权开始，使用同一配对连续授权、收回、再次授权，检查每次刷新和冷启动后的结果。随后从「我的 → 故障诊断与导出」读取后端诊断，核对仅发出一次 `diagnostics/summary`。加上 `--phone-recording` 时安卓改测后台记录。此路径不发送控车、蓝牙或撤销设备请求。测试期间仅使用隔离的模拟车辆。

## 准备

- 安卓使用已启动的 `LeapMore_API_35` 和独立 ADB 服务，默认序列号 `emulator-5738`，端口 `5786`。需要匹配的 `ANDROID_HOME`、JDK 21、已缓存的 Gradle 构建依赖。模拟器与构建 SDK 分开放置时，可通过 `LEAPMORE_ADB` 指定已在用的 adb 可执行文件。
- iOS 需要 Xcode、装有 xcodeproj 的 Ruby 和现有的 `LeapMore UI · iPhone 17`。可用 `--ios-device` 指定另一台现有 iPhone 模拟器的完整名称或 UDID。若之前关机，脚本会启动并在退出时关闭。已有 Swift 包缓存时传入 `--swift-cache` 指定路径。
- 配套 LeapToHA 默认位于 `../../LeapToHA`，可通过 `--service` 指定。把 `LEAPMORE_HA_PYTHON` 设为可运行其 `tools/check_app_ha.py` 的 Python 解释器路径。确保回环端口 18123 空闲。不要以优化模式运行测试，断言是验证的一部分。

```sh
git rev-parse --show-toplevel
git status --short --branch
git rev-parse --short HEAD
node scripts/native.mjs android
node scripts/native.mjs ios
python3 -B -u tests/simulator-access/run.py --ha-python "$LEAPMORE_HA_PYTHON"
```

单端运行可加 `--platform android` 或 `--platform ios`。默认的双端运行在前一端通过后才启动下一端。两端分别建立一次新的模拟配对。运行时应看到各自的 `PASS` 行。

如运行被中断，请先核对测试应用和端口，保留原 App 及其数据。

## 前后台刷新

两端会核验首次配对带上本机安装公钥，日志仅记有无，不打印公钥。随后在首页等待前台续期，点一次「刷新」，核对模拟 HA 收到带有 `refresh: true` 和同车查看标识的请求。进入授权页继续测量两个请求，随后回到系统桌面，检查停止提速及原页恢复后的第一条车况请求。Android 加 `--platform android --views --phone-recording` 后，还会在临时副本首次配对后的冷启动中模拟旧版已同意手机补记的设置，打开「记录同步」，核对停车时从前台快档转为后台慢档，再回到前台。此项会为临时 QA 包授予通知权限。测试车始终处于模拟环境。

独立的定时器测试位于 [recording-cadence](../recording-cadence/)，覆盖回到前台时复用上次采样时间、迟到的释放事件、等待写入和错误退避。

[安卓空白模拟器专项](../android-backend/README.md)和 [iOS 档案导出专项](../ios-backend/README.md)保留用于需要全新存储环境的场景。

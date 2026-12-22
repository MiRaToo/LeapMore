# Android 原生配对回归

日常验证先用[现有安卓和 iOS 模拟器的授权回归](../simulator-access/README.md)。下文另测首次安装和档案导出，使用专门的空白设备。

[verify.py](verify.py) 用系统 UIAutomator 操作未经改造的 Debug APK。测试直接启动 LeapToHA 的独立服务、临时模拟账号和两辆模拟车，服务只监听本机随机端口。通过 `adb reverse` 使用应用原有的回环地址支持。无需开启 WebView 调试、替换证书、获取 root 或连接车辆。

| 环节 | 实际检查 |
| --- | --- |
| 全新安装 | 只接受指定的空白 AOSP 36 arm64 模拟器，要求飞行模式开启、无外部路由、无已有端口转发、未安装应用。 |
| 配对 | 系统链接只预填邀请。点击「验证并查看车辆」前，服务没有收到配对请求。只给模拟车 2 授予 `state` 和 `mileage`，同时核对服务端记录、授权预览和选车页。 |
| 车况与冷启动 | 检查第二辆车的 341 km 和 70% 电量、后端接收时间、车控和定位未授权。强停进程再启动，核对进程变化、车况重新请求、原设备授权保留，配对只发生一次。 |
| 记录 | 从底栏进入行程和充电，检查 3.6 km 及交流充电。所有历史请求均须指定第二辆车并传 `omit_location: true`，车况返回的坐标和坐标系必须为空。 |
| 档案 | 在记录设置点「导出历史档案」，核对行程和充电，通过系统文件选择器存入空白模拟器的下载目录。读回唯一的档案文件，用 `tools/check_history_export.py` 核对 SHA-256、脱敏结构、条目数和采样关联。 |
| 撤权 | 管理端撤销该设备，手动刷新得到 401。强停重启后仍提示「本机授权已失效」，再次检查连接返回 401。全程不得发起车控、媒体或蓝牙操作。 |

## 复测环境

在 LeapMore 的 `app/` 下运行。需要本机已安装的专用 Android SDK（官方 AOSP 36 `default;arm64-v8a` 镜像、emulator、platform-tools 和最新命令行工具）、JDK 21、已安装应用依赖的工作树、包含独立服务依赖的 Python 3.12+ 环境。以下示例使用 macOS arm64、adb 37.0.3 和 emulator 37.3.10。`ANDROID_HOME`、`JAVA_HOME`、`LEAPMORE_PYTHON` 均指向已准备好的绝对路径，独立服务仓库默认与 LeapMore 并列。

先按仓库说明记录构建基线并生成 APK。已有同版 APK 可以跳过编译。

```sh
git rev-parse --show-toplevel
git status --short --branch
git rev-parse --short HEAD
node scripts/native.mjs android
(cd android && ./gradlew --offline --no-daemon :app:assembleDebug)
```

## 隔离启动与验证

下面在独立子 shell 中新建临时 AVD 和 adb 服务。示例保留临时目录中的截图与汇总，结束后只关闭本次启动的两个进程。复测前确保 5658、5659、5686 端口空闲。

```sh
bash tests/android-backend/run.sh
```

需要连同设备端测试一起执行时，先在 `android/` 运行 `./gradlew --offline --no-daemon :app:assembleDebugAndroidTest`，再从 `app/` 运行 `LEAPMORE_ANDROID_INSTRUMENTED=1 bash tests/android-backend/run.sh`。撤权回归结束后，脚本只清空这台新建测试模拟器内的 LeapMore 应用数据。过期配对不能带入要求全新安装的直连服务用例。脚本向同一台临时模拟器安装测试 APK，检查没有跳过用例，将设备端结果记在 `report/instrumented.txt`。

成功后 `report/summary.json` 记录 APK 的 SHA-256、断言、接口状态计数及耗时。截图只保存登录页和邀请验证后的页面。服务与数据库在脚本退出时清理。保留所需的 `report/` 后，删除本次打印的专用临时目录，连同模拟器数据和调试密钥一起清理。

本测试覆盖模拟器中的 Android 客户端和独立服务的实际 HTTP 交互。模拟车辆产生的车况与记录无法验证真实账号、真车、公网 HTTPS、蓝牙和整机后台寿命。

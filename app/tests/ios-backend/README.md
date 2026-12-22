# iOS 首次连接与冷启动

日常验证先用[现有安卓和 iOS 模拟器的授权回归](../simulator-access/README.md)。下文另测首次安装和档案导出，使用专门的空白设备。

从 LeapMore 的 `app/` 运行。需要装有模拟器的 Xcode、含 xcodeproj 的 Ruby、已安装的 npm 依赖，以及能启动独立服务的 Python 3.12 环境。下例假设 LeapToHA 位于相邻目录，Xcode 有可用的 iOS 27.3 运行时，可用 `xcrun simctl list runtimes` 确认。

测试在临时目录复制同步后的 App 工程，加一个 UI 测试目标，启动全新的本机模拟服务。只向新建的专用模拟器发放第二辆模拟车的车况、里程和历史权限。授权由测试生成并随测试环境失效。不要把临时目录、Xcode 日志或原始 xcresult 分享到外部。

```sh
set -eu
git rev-parse --show-toplevel
git status --short --branch
git rev-parse --short HEAD
node scripts/native.mjs ios
work="$(mktemp -d)"
mkdir -m 700 "$work/staging"
ruby tests/ios-backend/project.rb "$work/staging"
xcodebuild -project "$work/staging/ios/App/App.xcodeproj" \
  -scheme BackendUITests -configuration Debug \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$work/BuildCache" -onlyUsePackageVersionsFromResolvedFile \
  CODE_SIGN_IDENTITY=- COMPILER_INDEX_STORE_ENABLE=NO build-for-testing
id="$(xcrun simctl create LeapMore-Backend-Review com.apple.CoreSimulator.SimDeviceType.iPhone-16 com.apple.CoreSimulator.SimRuntime.iOS-27-3)"
cleanup_test_simulator() {
  xcrun simctl shutdown "$id" || true
  xcrun simctl delete "$id"
}
trap cleanup_test_simulator EXIT
xcrun simctl boot "$id"
xcrun simctl bootstatus "$id" -b
python3 -B tests/ios-backend/run.py --service ../../LeapToHA --device "$id" \
  --build "$work"/BuildCache/Build/Products/BackendUITests_*.xctestrun \
  --result "$work/result.xcresult" --save-local
```

已在本机缓存好 Swift 包时，可在 xcodebuild 命令加 `-clonedSourcePackagesDirPath` 指向缓存和 `-skipPackageUpdates -disableAutomaticPackageResolution`，避免测试期间更新。

测试先在全新安装上打开配对链接、查看权限、进首页，随后终止进程并重开同一辆车。进入记录设置后核对一段行程、一次充电，点击「保存档案」，从系统文件选择器取消并检查返回状态。默认只验证取消路径，并检查界面上的档案名。上例另加 `--save-local`，会在同一次会话中第二次打开选择器，确认位置为「我的 iPhone」后保存。部分系统版本不向界面测试暴露完整文件名，所以保存模式在写入后直接核对文件名和内容。脚本只搜索本次专用模拟器的共享容器，要求恰好一个名为 `leapmore-archive-*.txt` 的新档案。配套 LeapToHA 校验器检查 SHA-256、字段范围、条数和采样关联。请勿向测试设备登录个人云盘。

独立服务模式须只配对一次、至少两次查询车况并拉取历史，全程不得发起车控、媒体或蓝牙请求。真机签名、蓝牙、系统后台行为与已有安装的安全存储迁移仍需单独验证。

## 用临时 Home Assistant 复测

需要配套 LeapToHA 工作树，以及安装了 Home Assistant 的独立 Python 环境。确保回环端口 18123 空闲。另建一台全新模拟器，按上述步骤构建并运行，给 `run.py` 追加 `--ha-python /绝对路径/ha环境/bin/python`。在此模式下，脚本改用配套的 `tools/check_app_ha.py` 启动临时 HA，使用第 1 辆模拟车，走 HA 手动授权、配对、冷启动、历史读取和可选的本机保存流程。它只在临时测试环境接受 iOS 的 `capacitor://localhost` 来源。

## 用局域网加密连接复测

在另一份新目录运行 `ruby tests/ios-backend/project.rb "$work/staging" --lan`，按上文构建并启动新的模拟器。运行 `run.py` 时同时传入 `--ha-python /绝对路径/ha环境/bin/python --lan "$work/staging"`。测试专用 App 只在临时目录把已通过校验的模拟地址指向回环 HA，不在家庭网络开放端口。安装包内的实际私网路由需要真机验证。

此模式从登录页手工选择局域网 HTTP，使用真实 HA 模拟管理员生成的一次性长码，确认警告后查看权限、绑定、冷启动、查询记录并导出。校验配对仅发生一次、未使用 HA 管理员令牌、重开后有多次车况读取且未发起车控。

只使用脚本生成的临时授权。请不要在参数、测试代码或测试设备上放入现有 HA 的凭据。保留结果时只选已脱敏的测试摘要和授权完成后的截图。原始结果包可能包含键盘输入与配对链接。

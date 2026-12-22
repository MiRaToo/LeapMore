# C10 本机模拟器回归

这些用例仅面向已经配对的专用 iOS 模拟器，使用本机独立模拟服务。它们会在模拟环境切换车图、翻看车辆、发送尾门与车窗指令。运行前核对模拟服务处于 demo 场景、名称为模拟车 1、尾门和车窗均关闭。

从隔离副本的 app 目录运行以下命令。该副本的上级应有原型目录 prototype/car3d 和 prototype/assets。Git 忽略这些模型与车图。若本机服务端口不同，相应调整地址。

```sh
LEAPMORE_LOCAL_3D_DEMO=1 LEAPMORE_LOCAL_CAR_ASSETS=1 \
  LEAPMORE_C10_REVIEW_ORIGIN=http://127.0.0.1:17860 node scripts/native.mjs ios
```

- 用已有的 `tests/ios-backend/project.rb` 生成空目录下的临时 UI 测试工程，然后把本目录的 `Review.swift` 复制到临时工程的 `ios/App/Pairing.swift`。工程只用于 iOS Simulator。
- 先用 `BackendUITests` scheme 执行 `build-for-testing`，再用对应的 xctestrun 对指定模拟器运行 `test-without-building`。每次用 `-only-testing:BackendUITests/ReviewC10/方法名` 单独运行一项，关闭并行，检查 Xcode 测试附件。
- 先执行 `testAppearance`，从原有商城选图切换至自动获取，验证两车切换、静态图和重启恢复。商城选图内容保留。用 `testHome` 检查旋转、双击复位和首页切换。
- 用 `testBody` 检查模拟控车和状态同步。结束后检查尾门和车窗均已关闭。若中断，在模拟器内核实并恢复相同状态。
- 记录专用模拟器原始外观，切为深色后执行 `testNightAndZoom`，再恢复原外观。对照两张夜景截图中的后端接收时间，以及缩放和复位后的车身。
- 单元测试命令为 `npm test`。不启用本地素材开关时，构建不会复制原型车图和模型，生产服务与 HA 仍使用原来的媒体来源。

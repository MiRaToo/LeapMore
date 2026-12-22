# iOS 蓝牙连接回归

在 `app/` 目录运行。这里的测试入口与正式 iOS target 分开，初始状态为手机已获得模拟钥匙，等待近车认证。不会申请真实钥匙，也没有控车通道。

## 连接与授权

```sh
node --experimental-strip-types --test tests/ios-key-connection.test.ts tests/key-authorization.test.ts
work=$(mktemp -d)
xcrun swiftc native/ios/VehicleKeyTransport.swift tests/ios-key-lab/main.swift -o "$work/radio"
"$work/radio"
xcrun swiftc native/ios/VehicleKeyGrant.swift tests/ios-key-grant/main.swift -o "$work/grants"
"$work/grants"
```

第一组 Swift 测试使用系统蓝牙状态枚举，不会启动蓝牙管理器。第二组检查现有钥匙的迁移、暂停和设置待确认。测试协议版本、分包与回执时，先同步 iOS 工程，再运行 `bash tests/ios-sm/check.sh`。

## iPhone 模拟器

使用已安装的 Xcode 和 iPhone 模拟器。在 `app/` 同步原生工程后，用空目录构建独立的模拟器应用。

```sh
node scripts/native.mjs ios
lab=$(mktemp -d)
node tests/ios-key-lab/build.mjs "$lab"
xcrun simctl install booted "$lab/BluetoothLab.app"
xcrun simctl launch booted com.leapmore.lab.bluetooth
```

若同时启动多台设备，请用目标设备的 UDID 替换 `booted`。入口只加载当前 iOS 工程的 WebView 静态资源及本地测试桥，应用标识与正式 App 不同。顶部「直连」「HA」「魔搭」切换手机、HA WebSocket 和独立 HTTP 后端的模拟响应。右上角切换场景或重置。

| 场景 | 验收 |
| --- | --- |
| 首次连接 | 点「手动选择本车蓝牙」选择「模拟 C10」，依次显示连接、查找服务、开启回执、认证、同步设置 |
| 选错车辆 | 选「模拟车辆 2」，认证被拒后应能重选，不能显示已连接 |
| 原钥匙重连、旧设备离线 | 设备可用时重连，离线时重新搜索。也可以手动发起扫描 |
| 设置未确认、设置被拒 | 显示钥匙已认证，自动解闭锁待确认。重新同步后提示消失 |
| 连接超时、认证被拒、回调丢失 | 有明确错误和重试按钮。回调丢失模拟原生连接无返回，约 19 秒后前端结束等待 |

## 浏览器回放

先启动仅监听本机回环地址的应用预览和隔离的浏览器调试实例，按 `tests/cdp.mjs` 设置 `LEAPMORE_CDP_ORIGIN` 与 `LEAPMORE_DEMO_ORIGIN`。请使用独立测试配置，脚本会清空预览地址的站点数据。

```sh
node tests/ios-key-lab/check.mjs
node tests/ios-key-lab/check.mjs --slow
```

慢速用例在第 34 秒才选择设备，验证总用时超过 60 秒时，各阶段仍能独立完成。真实授权到期仍会终止连接。模拟结果无法证明某台车已接受真机钥匙。

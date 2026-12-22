# 局域网原生传输回归

在 LeapMore 的 `app/` 运行。只需本机 Node、项目的 TypeScript、带 CryptoKit 的 Swift 和 JDK 21。脚本会在临时目录编译测试程序，退出时清理，不生成 App 包。可在命令后加 `ios`、`android`、`harmony` 单独检查。

```sh
node tests/native-lan/check.mjs
```

Android 测试默认从本机 DevEco Studio 读取 JDK 和测试依赖。其他环境可设 `JAVA_HOME`，并把 OkHttp JVM 5.1.0、Okio JVM、Kotlin 标准库和 org.json 四个 jar 文件用冒号拼接到 `LEAPMORE_LAN_CLASSPATH`。测试不会下载依赖。

下例另用相邻 LeapToHA 仓中的 Python 服务检查协议互通。选用已安装该仓测试依赖及 cryptography 的 Python 环境。

```sh
LEAPMORE_PYTHON=python3 LEAPMORE_SERVICE_ROOT=../../LeapToHA node tests/native-lan/check.mjs
```

用例覆盖原始 IPv4 地址校验、授权范围、损坏的配对信息、Cookie 和认证头隔离、加密请求与响应、重放、非 200、认证标签错误、超限响应、无权限位置剥离和原有 HTTPS 授权入口。

- iOS 使用真实 CryptoKit、URLSession 和内存 URLProtocol，验证后台记录、快捷控车和前台共用的发送函数。
- Android 使用 JDK 的 AES-GCM 和 OkHttp。脚本只在临时源码副本加入内存拦截器，替换系统时钟、安全存储和 Base64 的 Android 接口。
- 鸿蒙运行转译后的小组件代码，以 Node 模拟系统加密和 RCP 接口。鸿蒙系统库的真机行为需另行验证。
- 可选的 Python 检查使用 LeapToHA 自带的模拟车辆和临时配对。每份原生请求都经过实际的 LAN 处理器、权限检查和 SQLite 防重放记录。重复投递同一密文须被拒绝，每个平台只执行一次模拟寻车，撤销授权后须收到经认证的拒绝。

所有消息仅经内存和本机进程管道传递。测试没有访问真实账户、车辆、家庭网络或 HA 实例，也无法验证设备网络权限、系统代理或后台调度。

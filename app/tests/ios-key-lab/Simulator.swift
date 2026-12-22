// Standalone, simulator-only host for the same built web UI as the iOS app.
// No production native plugins, persistent storage, BLE, or cloud endpoints.
#if !targetEnvironment(simulator)
#error("Bluetooth lab only runs in the iOS Simulator")
#endif
import UIKit
import WebKit
import UniformTypeIdentifiers

final class LocalAssets: NSObject, WKURLSchemeHandler, WKNavigationDelegate {
    let assets = Bundle.main.bundleURL.appendingPathComponent("public").resolvingSymlinksInPath()
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, url.host == "localhost" else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let path = url.path.count > 1 ? url.path : "/index.html"
        let file = assets.appendingPathComponent(path).standardizedFileURL.resolvingSymlinksInPath()
        guard file.path.hasPrefix(assets.path + "/"), let data = try? Data(contentsOf: file) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        task.didReceive(URLResponse(url: url, mimeType: type, expectedContentLength: data.count, textEncodingName: nil))
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        decisionHandler(url?.scheme == "capacitor" && url?.host == "localhost" ? .allow : .cancel)
    }
}

final class LabController: UIViewController {
    private let modes = UISegmentedControl(items: ["直连", "HA", "魔搭"])
    private let cases = [("success","首次连接"), ("known","原钥匙重连"), ("rediscover","旧设备离线"),
                         ("settings","设置未确认"), ("settingsRejected","设置被拒"), ("reject","认证被拒"),
                         ("timeout","连接超时"), ("lost","回调丢失")]
    private let scenario = UIButton(type: .system)
    private let assets = LocalAssets()
    private var current = 0
    private var web: WKWebView?
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        view.tintColor = UIColor(red: 0.02, green: 0.46, blue: 0.38, alpha: 1)
        let title = UILabel()
        title.text = "蓝牙模拟测试 · 不连接实车"
        title.font = .systemFont(ofSize: 13, weight: .semibold)
        title.textColor = .secondaryLabel
        let reset = UIButton(type: .system)
        reset.setTitle("重置", for: .normal)
        reset.addAction(UIAction { [weak self] _ in self?.refresh() }, for: .touchUpInside)
        let row = UIStackView(arrangedSubviews: [title, reset])
        let args = UserDefaults.standard
        modes.selectedSegmentIndex = ["direct", "ha", "backend"].firstIndex(of: args.string(forKey: "mode") ?? "") ?? 0
        modes.addAction(UIAction { [weak self] _ in self?.refresh() }, for: .valueChanged)
        current = cases.firstIndex { $0.0 == args.string(forKey: "scenario") } ?? 0
        var style = UIButton.Configuration.tinted()
        style.image = UIImage(systemName: "chevron.down")
        style.preferredSymbolConfigurationForImage = .init(pointSize: 10)
        style.imagePlacement = .trailing
        style.imagePadding = 6
        style.buttonSize = .small
        scenario.configuration = style
        scenario.showsMenuAsPrimaryAction = true
        let controls = UIStackView(arrangedSubviews: [modes, scenario])
        controls.spacing = 10
        modes.setContentHuggingPriority(.defaultLow, for: .horizontal)
        let header = UIStackView(arrangedSubviews: [row, controls])
        header.axis = .vertical
        header.spacing = 3
        view.addSubview(header)
        header.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            header.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
            header.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16),
            scenario.widthAnchor.constraint(equalToConstant: 132)
        ])
        refresh(automate: args.bool(forKey: "auto"))
    }
    private func refresh(automate: Bool = false) {
        web?.stopLoading()
        web?.removeFromSuperview()
        let item = cases[current]
        scenario.configuration?.title = item.1
        scenario.menu = UIMenu(title: "切换场景会重置模拟数据", children: cases.enumerated().map { i, option in
            UIAction(title: option.1, state: current == i ? .on : .off) { [weak self] _ in
                self?.current = i
                self?.refresh()
            }
        })
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(assets, forURLScheme: "capacitor")
        let path = ["direct", "ha", "backend"][modes.selectedSegmentIndex]
        let source = try! String(contentsOf: Bundle.main.url(forResource: path, withExtension: "js")!, encoding: .utf8)
            .replacingOccurrences(of: "__LAB_SCENARIO__", with: item.0)
            .replacingOccurrences(of: "__LAB_AUTO__", with: automate ? "true" : "false")
        config.userContentController.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart,
                                                               forMainFrameOnly: true))
        let page = WKWebView(frame: .zero, configuration: config)
        page.navigationDelegate = assets
        page.scrollView.contentInsetAdjustmentBehavior = .never
        view.addSubview(page)
        page.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            page.topAnchor.constraint(equalTo: modes.bottomAnchor, constant: 10),
            page.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            page.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            page.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        page.load(URLRequest(url: URL(string: "capacitor://localhost/index.html#/home?panel=control")!))
        web = page
    }
}

@main final class LabDelegate: UIResponder, UIApplicationDelegate {}

final class LabScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = LabController()
        self.window = window
        window.makeKeyAndVisible()
    }
}

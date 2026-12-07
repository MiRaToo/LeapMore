import Capacitor
import UIKit
import WebKit

@available(iOS 26.0, *)
@objc(LeapGlassNavigationPlugin)
final class LeapGlassNavigationPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapGlassNavigationPlugin"
    let jsName = "LeapGlassNavigation"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise)]
    private var navigation: GlassNavigationView?
    private var systemTabBar: SystemGlassTabBar?

    @objc func update(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard call.getBool("visible") == true else {
                self.navigation?.hide()
                self.systemTabBar?.overlay.isHidden = true
                call.resolve()
                return
            }
            if call.getBool("systemTabBar") == true {
                self.navigation?.hide()
                guard let webView = self.bridge?.webView, webView.traitCollection.userInterfaceIdiom == .phone,
                      let parent = self.bridge?.viewController,
                      let selected = call.getInt("selected"), (0..<4).contains(selected) else {
                    self.systemTabBar?.overlay.isHidden = true
                    call.resolve(["system": false])
                    return
                }
                let tabBar: SystemGlassTabBar
                if let existing = self.systemTabBar {
                    tabBar = existing
                } else {
                    guard let icons = self.decodedIcons(from: call) else {
                        call.resolve(["system": false])
                        return
                    }
                    tabBar = SystemGlassTabBar(parent: parent, webView: webView, icons: icons) { [weak self] index in
                        self?.notifyListeners("systemTabSelected", data: ["index": index])
                    }
                    self.systemTabBar = tabBar
                }
                tabBar.update(selected: selected, dark: call.getBool("dark") == true)
                call.resolve(["system": true])
                return
            }
            self.systemTabBar?.overlay.isHidden = true
            guard let webView = self.bridge?.webView, webView.bounds.width > 0,
                  let x = call.getDouble("x"), let y = call.getDouble("y"),
                  let width = call.getDouble("width"), let height = call.getDouble("height"),
                  let viewportWidth = call.getDouble("viewportWidth"),
                  let lens = call.getArray("lensFrame", Double.self), lens.count == 4,
                  let iconFrames = call.getArray("iconFrames", Double.self), iconFrames.count == 16,
                  let selected = call.getInt("selected"), (0..<4).contains(selected),
                  let highlighted = call.getInt("highlighted"), (0..<4).contains(highlighted),
                  ([x, y, width, height, viewportWidth] + lens + iconFrames).allSatisfy({ $0.isFinite }),
                  width > 0, height > 0, viewportWidth > 0 else {
                self.navigation?.hide()
                call.reject("无法同步 iOS 原生导航栏")
                return
            }
            let navigation = self.navigation ?? GlassNavigationView(glassEffect: UIGlassEffect(style: .regular))
            if call.getArray("iconMasks", String.self) != nil {
                guard let images = self.decodedIcons(from: call) else {
                    self.navigation?.hide()
                    call.reject("无法读取导航图标")
                    return
                }
                navigation.setIcons(images)
            }
            guard navigation.hasIcons else {
                call.reject("导航图标尚未加载")
                return
            }
            let scale = webView.bounds.width / CGFloat(viewportWidth)
            func frame(_ values: [Double], at offset: Int = 0) -> CGRect {
                CGRect(x: CGFloat(values[offset]) * scale, y: CGFloat(values[offset + 1]) * scale,
                       width: CGFloat(values[offset + 2]) * scale, height: CGFloat(values[offset + 3]) * scale)
            }
            let focus = call.getArray("focusFrame", Double.self)
            let dark = call.getBool("dark") == true
            navigation.frame = CGRect(x: CGFloat(x) * scale, y: CGFloat(y) * scale,
                                      width: CGFloat(width) * scale, height: CGFloat(height) * scale)
            navigation.overrideUserInterfaceStyle = dark ? .dark : .light
            navigation.update(lens: frame(lens), iconFrames: (0..<4).map { frame(iconFrames, at: $0 * 4) },
                              selected: selected, highlighted: highlighted, dark: dark,
                              moving: call.getBool("moving") == true,
                              reduceMotion: call.getBool("reduceMotion") == true,
                              focused: focus.flatMap { $0.count == 4 && $0.allSatisfy { $0.isFinite } ? frame($0) : nil })
            if navigation.superview !== webView { webView.addSubview(navigation) }
            navigation.isHidden = false
            self.navigation = navigation
            call.resolve()
        }
    }

    private func decodedIcons(from call: CAPPluginCall) -> [UIImage]? {
        guard let masks = call.getArray("iconMasks", String.self), masks.count == 4 else { return nil }
        let icons = masks.compactMap { mask -> UIImage? in
            guard let data = Data(base64Encoded: mask), let image = UIImage(data: data, scale: 4) else { return nil }
            return image.withRenderingMode(.alwaysTemplate)
        }
        return icons.count == masks.count ? icons : nil
    }
}

@available(iOS 26.0, *)
@MainActor
private final class SystemGlassTabBar: NSObject, UITabBarControllerDelegate {
    let overlay = TabBarOverlay()
    private let controller = UITabBarController()
    private let onSelect: (Int) -> Void

    init(parent: UIViewController, webView: WKWebView, icons: [UIImage], onSelect: @escaping (Int) -> Void) {
        self.onSelect = onSelect
        super.init()
        controller.viewControllers = zip(["车辆", "记录", "统计", "我的"], icons).map { title, icon in
            let page = UIViewController()
            page.view.backgroundColor = .clear
            page.tabBarItem = UITabBarItem(title: title, image: icon, selectedImage: icon)
            return page
        }
        controller.delegate = self
        parent.addChild(controller)
        overlay.frame = webView.bounds
        overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        overlay.tabBar = controller.tabBar
        controller.view.backgroundColor = .clear
        controller.view.frame = overlay.bounds
        controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        overlay.addSubview(controller.view)
        webView.addSubview(overlay)
        controller.didMove(toParent: parent)
    }

    func update(selected: Int, dark: Bool) {
        controller.overrideUserInterfaceStyle = dark ? .dark : .light
        if controller.selectedIndex != selected {
            controller.selectedIndex = selected
        }
        overlay.isHidden = false
    }

    func tabBarController(_ tabBarController: UITabBarController, didSelect viewController: UIViewController) {
        onSelect(tabBarController.selectedIndex)
    }
}

private final class TabBarOverlay: UIView {
    weak var tabBar: UITabBar?

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard let tabBar, !tabBar.isHidden, tabBar.point(inside: tabBar.convert(point, from: self), with: event) else {
            return nil
        }
        return super.hitTest(point, with: event)
    }
}

@available(iOS 26.0, *)
private final class GlassNavigationView: UIVisualEffectView {
    private let indicator = UIView()
    private let lensEffect = UIVisualEffectView(effect: UIGlassEffect(style: .clear))
    private let lensShade = UIView()
    private let icons = (0..<4).map { _ in UIImageView() }
    private let lensForeground = UIView()
    private let lensMask = UIView()
    private let lensIcons = (0..<4).map { _ in UIImageView() }
    private let focus = UIView()
    private var lensLifted = false
    private var lensInFront = false
    var hasIcons: Bool { icons.allSatisfy { $0.image != nil } }

    init(glassEffect: UIGlassEffect) {
        super.init(effect: glassEffect)
        cornerConfiguration = .capsule()
        // The web buttons remain the only hit targets and accessibility elements.
        isUserInteractionEnabled = false
        accessibilityElementsHidden = true
        lensEffect.cornerConfiguration = .capsule()
        lensShade.backgroundColor = .black
        pin(lensShade, to: lensEffect.contentView)
        pin(lensEffect, to: indicator)
        focus.layer.borderWidth = 2
        contentView.addSubview(indicator)
        for icon in icons {
            icon.contentMode = .scaleAspectFit
            contentView.addSubview(icon)
        }
        // Redraw the original glyphs above the moving glass, clipped to its face.
        lensForeground.alpha = 0
        lensMask.backgroundColor = .black
        lensForeground.mask = lensMask
        for icon in lensIcons {
            icon.contentMode = .scaleAspectFit
            lensForeground.addSubview(icon)
        }
        contentView.addSubview(lensForeground)
        contentView.addSubview(focus)
    }

    required init?(coder: NSCoder) { return nil }

    private func pin(_ view: UIView, to parent: UIView) {
        view.translatesAutoresizingMaskIntoConstraints = false
        parent.addSubview(view)
        NSLayoutConstraint.activate([
            view.leadingAnchor.constraint(equalTo: parent.leadingAnchor),
            view.trailingAnchor.constraint(equalTo: parent.trailingAnchor),
            view.topAnchor.constraint(equalTo: parent.topAnchor),
            view.bottomAnchor.constraint(equalTo: parent.bottomAnchor),
        ])
    }

    func setIcons(_ images: [UIImage]) {
        for index in icons.indices {
            let image = images[index].withRenderingMode(.alwaysTemplate)
            icons[index].image = image
            lensIcons[index].image = image
        }
    }

    private func color(_ hex: Int, alpha: CGFloat = 1) -> UIColor {
        UIColor(red: CGFloat(hex >> 16) / 255, green: CGFloat(hex >> 8 & 255) / 255,
                blue: CGFloat(hex & 255) / 255, alpha: alpha)
    }

    private func setLensInFront(_ inFront: Bool) {
        guard lensInFront != inFront else { return }
        lensInFront = inFront
        contentView.insertSubview(indicator, belowSubview: inFront ? lensForeground : icons[0])
    }

    func hide() {
        isHidden = true
        resetLensLift()
    }

    private func resetLensLift() {
        lensLifted = false
        for view in [lensEffect, lensShade, lensMask, lensForeground] { view.layer.removeAllAnimations() }
        lensEffect.transform = .identity
        lensMask.transform = .identity
        lensForeground.alpha = 0
        setLensInFront(false)
    }

    private func updateLensLift(moving: Bool, reduceMotion: Bool, dark: Bool) {
        let restingShade: CGFloat = dark ? 0.28 : 0.08
        if reduceMotion || UIAccessibility.isReduceMotionEnabled {
            resetLensLift()
            lensShade.alpha = restingShade
            return
        }
        guard lensLifted != moving else {
            if !moving { lensShade.alpha = restingShade }
            return
        }
        lensLifted = moving
        if moving { setLensInFront(true) }
        UIView.animate(withDuration: moving ? 0.12 : 0.18, delay: 0,
                       options: [.beginFromCurrentState, .curveEaseOut, .allowUserInteraction]) {
            let transform = moving ? CGAffineTransform(scaleX: 1.18, y: 1.18) : .identity
            self.lensEffect.transform = transform
            self.lensMask.transform = transform
            self.lensForeground.alpha = moving ? 1 : 0
            self.lensShade.alpha = moving ? 0 : restingShade
        } completion: { finished in
            if finished && !self.lensLifted { self.setLensInFront(false) }
        }
    }

    func update(lens: CGRect, iconFrames: [CGRect], selected: Int, highlighted: Int, dark: Bool,
                moving: Bool, reduceMotion: Bool, focused: CGRect?) {
        indicator.frame = lens
        lensShade.layer.cornerRadius = lens.height / 2
        lensForeground.frame = bounds
        let face = lens.insetBy(dx: 1, dy: 1)
        lensMask.bounds = CGRect(origin: .zero, size: face.size)
        lensMask.center = CGPoint(x: face.midX, y: face.midY)
        lensMask.layer.cornerRadius = face.height / 2
        updateLensLift(moving: moving, reduceMotion: reduceMotion, dark: dark)
        if let focused {
            focus.isHidden = false
            focus.frame = focused
            focus.layer.cornerRadius = focused.height / 2
            focus.layer.borderColor = UIColor.systemBlue.resolvedColor(with: traitCollection).cgColor
        } else {
            focus.isHidden = true
        }
        for index in icons.indices {
            let tint = index == selected ? color(dark ? 0x8bc9ec : 0x176b9b) : color(dark ? 0xc0cad2 : 0x53616e)
            icons[index].tintColor = tint
            icons[index].frame = iconFrames[index]
            lensIcons[index].tintColor = index == highlighted ? color(dark ? 0xb4cad8 : 0x476779) : tint
            lensIcons[index].frame = iconFrames[index]
        }
    }
}

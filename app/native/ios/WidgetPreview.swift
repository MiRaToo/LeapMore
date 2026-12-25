import Capacitor
import SwiftUI
import UIKit
import WidgetKit

@MainActor
enum WidgetPreview {
    static func render(_ call: CAPPluginCall) {
        guard let kind = WidgetSummaryStore.Size(rawValue: call.getString("size") ?? ""),
              let summary = call.getObject("summary"), JSONSerialization.isValidJSONObject(summary),
              let data = try? JSONSerialization.data(withJSONObject: summary),
              var value = try? JSONDecoder().decode(WidgetSnapshot.self, from: data) else {
            call.reject("小组件预览数据不可用")
            return
        }
        let custom = call.getBool("custom") == true
        let measured = custom ? nil : WidgetBounds.measured(kind)
        let size = measured ?? CGSize(width: call.getDouble("width") ?? 0, height: call.getDouble("height") ?? 0)
        guard WidgetBounds.valid(size) else {
            call.reject("小组件预览尺寸无效")
            return
        }
        let category = call.getDouble("fontScale") ?? 1
        let font = custom ? CGFloat(min(1.6, max(0.85, category))) : UIFontMetrics(forTextStyle: .body).scaledValue(for: 1)
        // Read the supplied snapshot only. Never publish it, request a timeline,
        // read another account's cached telemetry or create a command target.
        value.directTarget = nil
        value.directActions = nil
        let now = Date.now
        let entry = VehicleEntry(date: now, reading: WidgetReading(value: value, at: now, data: nil, issue: nil))
        let layout = WidgetLayout(small: kind == .small, large: kind == .large,
                                  width: size.width, height: size.height, fontScale: font)
        let family: WidgetFamily = kind == .small ? .systemSmall : kind == .large ? .systemLarge : .systemMedium
        let view = CardContent(entry: entry, family: family, layout: layout, fontScale: font,
                               width: size.width, height: size.height, preview: true)
            .frame(width: size.width, height: size.height)
            .environment(\.colorScheme, value.colorScheme == "dark" ? .dark : .light)
            .allowsHitTesting(false)
        guard let image = snapshot(view, size: size), let png = image.pngData() else {
            call.reject("无法生成小组件预览")
            return
        }
        call.resolve(["image": "data:image/png;base64," + png.base64EncodedString(),
                      "width": Double(size.width), "height": Double(size.height), "actual": measured != nil])
    }

    private static func snapshot<V: View>(_ view: V, size: CGSize) -> UIImage? {
        let scale = min(3, 1152 / max(size.width, size.height))
        if #available(iOS 16.0, *) {
            let renderer = ImageRenderer(content: view)
            renderer.scale = scale
            renderer.proposedSize = ProposedViewSize(size)
            return renderer.uiImage
        }
        let host = UIHostingController(rootView: view)
        host.view.bounds = CGRect(origin: .zero, size: size)
        host.view.backgroundColor = .clear
        host.view.layoutIfNeeded()
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            host.view.layer.render(in: context.cgContext)
        }
    }
}

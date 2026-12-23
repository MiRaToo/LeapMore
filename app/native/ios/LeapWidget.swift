import AppIntents
import SwiftUI
import WidgetKit
import UIKit

private struct VehicleEntry: TimelineEntry {
    let date: Date
    let reading: WidgetReading
    var value: WidgetSnapshot { reading.value }
    var updated: Date? { reading.at }
    var stale: Bool { !reading.isFresh(at: date) }
}
private struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> VehicleEntry {
        let value = WidgetSnapshot(vehicleName: "我的 C10", reportTime: "07:17", tireBars: ["2.31", "2.29", "2.30", "2.31"], soc: "42%", range: "195 km", rangeLabel: "剩余续航",
                             state: "已驻车", charging: "未插枪", inside: "24℃", locked: "已锁", odometer: "12,345 km",
                             simulated: true, canLocate: true, canLock: true, canControl: true, canTrunk: true, canFind: true)
        let now = Date.now
        return VehicleEntry(date: now, reading: WidgetReading(value: value, at: now, data: nil, issue: nil))
    }

    func getSnapshot(in context: Context, completion: @escaping (VehicleEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : read(date: .now))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<VehicleEntry>) -> Void) {
        let now = Date.now
        let entry = read(date: now)
        LeapWidgetStorage.summaries?.markRead(entry.reading)
        // Retry local storage even when the app's first reload raced with the
        // extension. WidgetKit chooses the actual refresh time. No network.
        let retry = now.addingTimeInterval(entry.reading.issue == nil ? 3600 : 900)
        if let updated = entry.updated, !entry.stale {
            completion(Timeline(entries: [entry, VehicleEntry(date: updated.addingTimeInterval(901), reading: entry.reading)], policy: .after(retry)))
        } else {
            completion(Timeline(entries: [entry], policy: .after(retry)))
        }
    }

    private func read(date: Date) -> VehicleEntry {
        VehicleEntry(date: date, reading: WidgetTap.snapshot())
    }
}

private struct Card: View {
    let entry: VehicleEntry
    @Environment(\.widgetFamily) private var family
    @ScaledMetric(relativeTo: .body) private var fontScale: CGFloat = 1

    var body: some View {
        GeometryReader { bounds in
            let layout = WidgetLayout(small: family == .systemSmall, large: family == .systemLarge,
                                      width: bounds.size.width, height: bounds.size.height, fontScale: fontScale)
            CardContent(entry: entry, family: family, layout: layout, fontScale: fontScale)
                .frame(width: bounds.size.width, height: bounds.size.height)
        }
    }
}

private struct CardContent: View {
    let entry: VehicleEntry
    let family: WidgetFamily
    let layout: WidgetLayout
    let fontScale: CGFloat
    private var compact: Bool { layout.tier == 0 }
    private var labelSize: CGFloat { min(12, layout.label * max(1, fontScale)) }
    @Environment(\.colorScheme) private var scheme
    private var item: WidgetSnapshot { entry.value }
    private var small: Bool { family == .systemSmall }
    private var large: Bool { family == .systemLarge }
    private var dark: Bool { item.colorScheme.map { $0 == "dark" } ?? (scheme == .dark) }
    private var background: Color { color("surface") }
    private var ink: Color { color("ink") }
    private var muted: Color { color("muted") }
    private var accent: Color { color("accent") }
    private var selected: Color { color("selected") }
    private var divider: Color { color("divider") }
    private var powerColor: Color { color("power") }
    private var sentryActive: Bool { !entry.stale && item.sentry == true }
    private var state: String { entry.stale ? "缓存车况" : item.directFeedback ?? item.state ?? "状态未知" }

    private func color(_ role: String) -> Color {
        Color("widget_" + role + (dark ? "_dark" : "_light"))
    }

    private func icon(_ name: String, size: CGFloat) -> some View {
        Image("widget_icon_" + name).renderingMode(.template).resizable().scaledToFit()
            .frame(width: size, height: size).accessibilityHidden(true)
    }

    @ViewBuilder
    private func actionLabel(_ title: String, iconName: String, active: Bool) -> some View {
        let badge = icon(iconName, size: layout.icon)
            .frame(width: layout.badge, height: layout.badge)
            .background(active ? selected : color("tile"), in: Circle())
        if small {
            HStack(spacing: 3) { badge; Text(title) }
        } else {
            VStack(spacing: layout.tight ? 1 : 2) { badge; Text(title) }
        }
    }

    @ViewBuilder
    private func action(_ title: String, iconName: String, key: String, permitted: Bool?, active: Bool = false) -> some View {
        let label = actionLabel(title, iconName: iconName, active: active)
            .font(.system(size: labelSize, weight: .medium)).lineLimit(1).minimumScaleFactor(0.82)
            .foregroundStyle(active ? accent : ink)
            .frame(maxWidth: .infinity, minHeight: layout.actionHeight)
            .contentShape(Rectangle())
        if #available(iOSApplicationExtension 17.0, *), permitted == true, !entry.stale,
           let action = item.directActions?[key], !action.isEmpty, let target = item.directTarget {
            Button(intent: DirectWidgetIntent(slot: key, action: action, target: target)) { label }.buttonStyle(.plain)
        } else if small, #available(iOSApplicationExtension 17.0, *), permitted == true, !entry.stale {
            Button(intent: VehicleActionIntent(key)) { label }.buttonStyle(.plain)
        } else if !small, permitted == true, !entry.stale,
                  let url = URL(string: "com.leapmore.app://widget/action?action=" + key) {
            Link(destination: url) { label }
        } else { label.opacity(0.52) }
    }

    private var actions: some View {
        let lockTitle = item.lockAction ?? "解锁"
        return HStack(spacing: 0) {
            action(lockTitle, iconName: lockTitle == "解锁" ? "unlock" : "lock",
                   key: "lock", permitted: item.canLock, active: lockTitle == "上锁")
            action("空调", iconName: "fan", key: "climate", permitted: item.canControl, active: item.climateOn == true)
            if !small {
                action("后备箱", iconName: item.trunkOpen == true ? "tailgate_open" : "tailgate", key: "trunk", permitted: item.canTrunk ?? item.canControl, active: item.trunkOpen == true)
                action("寻车", iconName: "find", key: "find", permitted: item.canFind ?? item.canControl)
            }
        }
    }

    private var header: some View {
        HStack(spacing: small ? 3 : 5) {
            Text(item.vehicleName ?? "LeapMore")
                .font(.system(size: small ? 11 : compact ? 12 : large ? 15 : 13, weight: .semibold)).minimumScaleFactor(0.8)
                .frame(maxWidth: .infinity, alignment: .leading)
            if sentryActive {
                Text("• 哨兵模式").fontWeight(.medium).foregroundStyle(color("sentry")).layoutPriority(2)
            }
            if !small || !sentryActive || state != "已驻车" || item.directFeedback != nil {
                Circle().fill(["已驻车", "行驶中"].contains(state) ? powerColor : muted)
                    .frame(width: 5, height: 5).accessibilityHidden(true)
                Text(state).foregroundStyle(muted).minimumScaleFactor(0.8).layoutPriority(1)
            }
            if !small, !layout.tight, !(compact && sentryActive), item.directFeedback == nil, let time = item.reportTime {
                Text(time).monospacedDigit().layoutPriority(-1).foregroundStyle(muted).minimumScaleFactor(0.8)
                    .accessibilityLabel("车况上报时间 " + time)
            }
        }
        .font(.system(size: small ? 9 : min(11, labelSize))).lineLimit(1)
    }

    private var battery: some View {
        let percent = Double((item.soc ?? "").replacingOccurrences(of: "%", with: "")) ?? 0
        let width: CGFloat = small ? 13 : 18
        return HStack(spacing: 1) {
            RoundedRectangle(cornerRadius: 3).strokeBorder(muted, lineWidth: 1)
                .frame(width: width, height: small ? 8 : 10)
                .overlay(alignment: .leading) {
                    RoundedRectangle(cornerRadius: 1).fill(powerColor)
                        .frame(width: (width - 4) * min(100, max(0, CGFloat(percent))) / 100)
                        .padding(2)
                }
            Capsule().fill(muted).frame(width: 1.5, height: 4)
            Text(item.soc ?? "—").padding(.leading, 2)
        }
        .accessibilityElement(children: .ignore).accessibilityLabel("电量 " + (item.soc ?? "—"))
    }

    @ViewBuilder
    private func readings<Content: View>(stacked: Bool, spacing: CGFloat, align: HorizontalAlignment = .leading,
                                         baseline: VerticalAlignment = .center, @ViewBuilder content: () -> Content) -> some View {
        if stacked { VStack(alignment: align, spacing: spacing, content: content) }
        else { HStack(alignment: baseline, spacing: spacing, content: content) }
    }

    private var telemetry: some View {
        let charging = item.chargeStatus == "charging"
        let power = charging ? item.power.flatMap { $0.isEmpty ? nil : $0 } : nil
        return readings(stacked: small || large, spacing: small ? 1 : large ? 3 : 8, align: small && art == nil ? .trailing : .leading) {
            HStack(spacing: 9) {
                battery
                if large, let fuel = item.fuel, !fuel.isEmpty {
                    HStack(spacing: 3) {
                        icon("fuel", size: 15).foregroundStyle(color("fuel"))
                        Text(fuel)
                    }.accessibilityElement(children: .ignore).accessibilityLabel("油量 " + fuel)
                }
            }
            .font(.system(size: small ? 11 : 12, weight: .medium)).monospacedDigit()
            HStack(spacing: 3) {
                if !small { icon(charging ? "bolt" : "plug", size: 13) }
                Text(power ?? item.charging ?? "状态未知")
            }
            .font(.system(size: large ? 11 : 10))
            .foregroundStyle(charging || item.chargeStatus == "done" ? accent : muted)
        }.lineLimit(1).minimumScaleFactor(0.75)
    }

    private var rangeLine: some View {
        let value = item.range ?? "— km"
        let hasUnit = value.hasSuffix("km")
        let caption = item.rangeLabel ?? "剩余续航"
        return readings(stacked: small, spacing: small ? 0 : 4, baseline: .firstTextBaseline) {
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(hasUnit ? String(value.dropLast(2)).trimmingCharacters(in: .whitespaces) : value)
                    .font(.system(size: layout.range, weight: .semibold)).tracking(small ? -0.9 : -1.2)
                    .monospacedDigit().minimumScaleFactor(0.58)
                if hasUnit { Text("km").font(.system(size: small ? 10 : 12)).foregroundStyle(muted) }
            }.layoutPriority(1)
            if caption != "剩余续航" && !(small && art != nil) {
                Text(caption).font(.system(size: small ? 9 : 11)).foregroundStyle(muted).minimumScaleFactor(0.75)
            }
        }.lineLimit(1).accessibilityElement(children: .ignore).accessibilityLabel(caption + " " + value)
    }

    @ViewBuilder
    private var tireReadings: some View {
        if let readings = item.tireBars, readings.count == 4 {
            let alert = item.tireAlert == true
            VStack(alignment: .leading, spacing: 3) {
                Text(alert ? "胎压异常 · bar" : "胎压 · bar").foregroundStyle(alert ? color("sentry") : muted)
                ForEach(0..<2, id: \.self) { row in
                    HStack(spacing: 9) {
                        ForEach(0..<2, id: \.self) { column in
                            let i = row * 2 + column
                            HStack(spacing: 2) {
                                Text(["左前", "右前", "左后", "右后"][i]).foregroundStyle(muted)
                                Spacer(minLength: 0)
                                Text(readings[i]).font(.system(size: 12, weight: .semibold)).monospacedDigit()
                            }.accessibilityElement(children: .combine)
                        }
                    }
                }
            }.font(.system(size: 10)).frame(maxWidth: 160, alignment: .leading).lineLimit(1).minimumScaleFactor(0.75)
        }
    }

    private func metric(_ title: String, value: String, unit: String = "") -> some View {
        let hasUnit = !unit.isEmpty && value.hasSuffix(unit)
        return VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.system(size: 11)).foregroundStyle(muted)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(hasUnit ? String(value.dropLast(unit.count)).trimmingCharacters(in: .whitespaces) : value)
                    .font(.system(size: 15, weight: .semibold)).monospacedDigit()
                if hasUnit { Text(unit).font(.system(size: 10)).foregroundStyle(muted) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .lineLimit(1).minimumScaleFactor(0.67)
    }

    private var location: some View {
        let example = item.simulated == true
        let map = item.mapImage.flatMap { Data(base64Encoded: $0) }.flatMap { UIImage(data: $0) }
        return Link(destination: URL(string: "com.leapmore.app://widget/action?action=location")!) {
            GeometryReader { bounds in
                ZStack(alignment: .bottomLeading) {
                    if let map {
                        Image(uiImage: map).resizable().scaledToFill()
                            .frame(width: bounds.size.width, height: bounds.size.height)
                    } else if example {
                        Image(dark ? "widget_roads_dark" : "widget_roads_light")
                            .renderingMode(.original).resizable().scaledToFill()
                            .frame(width: bounds.size.width, height: bounds.size.height)
                        icon("car", size: 15).foregroundStyle(.white)
                            .frame(width: 24, height: 24).background(Color(red: 0.27, green: 0.47, blue: 0.64), in: Circle())
                            .overlay(Circle().stroke(.white, lineWidth: 1.2))
                            .padding(5).background(.blue.opacity(0.15), in: Circle())
                            .position(x: bounds.size.width * 0.56, y: bounds.size.height * 0.38)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 4) {
                            Text(example ? "世纪公园" : (map == nil ? "车辆位置" : item.mapSource ?? "地图")).font(.system(size: 11, weight: .semibold))
                            Image(systemName: "chevron.right").font(.system(size: 8))
                        }
                        if map == nil { Text(example ? "演示位置" : "在 App 中查看").font(.system(size: 10)).foregroundStyle(muted) }
                    }
                    .padding(.horizontal, 7).padding(.vertical, 5)
                    .background(background.opacity(0.96), in: RoundedRectangle(cornerRadius: 7)).padding(6)
                }.clipShape(RoundedRectangle(cornerRadius: 12))
            }
        }
        .accessibilityLabel("查看车辆位置")
    }

    private var art: String? {
        guard let model = item.vehicleArt, model == "c10" || model == "b10" else { return nil }
        return "widget_vehicle_" + model
    }

    private func carImage(_ name: String) -> some View {
        Image(name).renderingMode(.original).resizable().scaledToFit()
            .frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityHidden(true)
    }

    private var overview: some View {
        HStack(spacing: small ? 3 : 7) {
            VStack(alignment: .leading, spacing: small ? 1 : compact ? 2 : large ? 7 : 4) {
                rangeLine
                telemetry
                if large { tireReadings }
            }.frame(maxWidth: .infinity, alignment: .leading)
            if art != nil || (large && item.canLocate == true) {
                VStack(spacing: 4) {
                    if let art { carImage(art) }
                    if large && item.canLocate == true {
                        location.frame(maxWidth: .infinity, minHeight: 62, maxHeight: .infinity)
                    }
                }.frame(maxWidth: .infinity)
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var vehicle: some View {
        VStack(spacing: 0) {
            header
            if small && art == nil {
                HStack(spacing: 3) {
                    rangeLine
                    Spacer(minLength: 0)
                    telemetry
                }.frame(maxHeight: .infinity)
            } else {
                overview.padding(.vertical, large && !compact ? 6 : 0)
            }
            if large {
                HStack(spacing: 5) {
                    metric("车门", value: item.locked == "锁状态未知" ? "—" : item.locked ?? "—")
                    metric("车内温度", value: item.inside ?? "—", unit: "℃")
                    if let distance = item.odometer, !distance.isEmpty {
                        metric("总里程", value: distance, unit: "km")
                    }
                }
                .padding(.bottom, compact ? 4 : 8)
            }
            divider.frame(height: 1)
            actions.padding(.top, large && !compact ? 3 : 0).layoutPriority(1)
        }
        .padding(.horizontal, layout.side)
        .padding(.top, layout.tight ? 2 : compact ? 6 : large ? 14 : 9)
        .padding(.bottom, layout.tight ? 1 : small || compact ? 3 : 5)
    }

    private var pending: some View {
        VStack(spacing: 6) {
            icon("car", size: 24)
                .foregroundStyle(accent)
                .frame(width: 42, height: 42)
                .background(selected, in: RoundedRectangle(cornerRadius: 12))
            Text("LeapMore").font(.system(size: 15, weight: .semibold))
            Text(entry.reading.issue?.notice ?? "打开应用同步车况").font(.system(size: 12)).foregroundStyle(muted)
        }
        .lineLimit(1).minimumScaleFactor(0.75)
        .accessibilityElement(children: .combine)
    }

    var body: some View {
        let content = Group {
            if item.vehicleName?.isEmpty == false { vehicle }
            else { pending }
        }
        .foregroundStyle(ink)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .widgetURL(URL(string: "com.leapmore.app://widget/action?action=open"))
        if #available(iOSApplicationExtension 17.0, *) {
            content.containerBackground(background, for: .widget)
        } else { content.background(background) }
    }
}

struct LeapMoreWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "LeapMoreVehicle", provider: Provider()) { entry in Card(entry: entry) }
            .configurationDisplayName("LeapMore 车辆")
            .description("在桌面查看续航、充电与车况。")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
            .contentMarginsDisabled()
    }
}

@main
struct LeapMoreWidgets: WidgetBundle {
    var body: some Widget {
        LeapMoreWidget()
        if #available(iOSApplicationExtension 18.0, *) {
            PrepareVehicleControl()
            StartClimateControl()
            StopClimateControl()
            LockVehicleControl()
            FindVehicleControl()
            AdditionalVehicleControls().body
        }
    }
}

@available(iOSApplicationExtension 18.0, *)
private struct AdditionalVehicleControls: WidgetBundle {
    var body: some Widget {
        CoolVehicleControl()
        HeatVehicleControl()
        VentVehicleControl()
        DefrostVehicleControl()
        WindowCloseVehicleControl()
        WindowVentVehicleControl()
    }
}

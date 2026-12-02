import AppIntents
import SwiftUI
import WidgetKit

private struct Snapshot: Decodable {
    var vehicleName: String? = nil
    var soc: String? = nil
    var range: String? = nil
    var rangeLabel: String? = nil
    var fuel: String? = nil
    var state: String? = nil
    var sentry: Bool? = nil
    var charging: String? = nil
    var chargeStatus: String? = nil
    var power: String? = nil
    var inside: String? = nil
    var locked: String? = nil
    var odometer: String? = nil
    var colorScheme: String? = nil
    var lockAction: String? = nil
    var climateOn: Bool? = nil
    var trunkOpen: Bool? = nil
    var simulated: Bool? = nil
    var canLock: Bool? = nil
    var canControl: Bool? = nil
    var canTrunk: Bool? = nil
    var canFind: Bool? = nil
    var directTarget: String? = nil
    var directActions: [String: String]? = nil
    var directFeedback: String? = nil
}
private struct VehicleEntry: TimelineEntry {
    let date: Date
    let value: Snapshot
    let updated: Date?
    var stale: Bool { updated.map { date.timeIntervalSince($0) > 900 } ?? true }
}
private struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> VehicleEntry {
        let value = Snapshot(vehicleName: "C10 增程", soc: "42%", range: "782 km", rangeLabel: "CLTC", fuel: "38%", state: "已驻车", sentry: true, charging: "未插枪", inside: "24℃", locked: "已锁", odometer: "12,345 km")
        return VehicleEntry(date: .now, value: value, updated: .now)
    }

    func getSnapshot(in context: Context, completion: @escaping (VehicleEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : read(date: .now))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<VehicleEntry>) -> Void) {
        let now = Date.now
        let entry = read(date: now)
        if let updated = entry.updated, !entry.stale {
            completion(Timeline(entries: [entry, VehicleEntry(date: updated.addingTimeInterval(901), value: entry.value, updated: updated)], policy: .never))
        } else {
            completion(Timeline(entries: [entry], policy: .never))
        }
    }

    private func read(date: Date) -> VehicleEntry {
        let snapshot = WidgetTap.snapshot()
        let value = snapshot.data.flatMap { try? JSONDecoder().decode(Snapshot.self, from: $0) } ?? Snapshot()
        return VehicleEntry(date: date, value: value, updated: snapshot.at)
    }
}

private struct Card: View {
    let entry: VehicleEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme
    private var item: Snapshot { entry.value }
    private var small: Bool { family == .systemSmall }
    private var large: Bool { family == .systemLarge }
    private var dark: Bool { item.colorScheme.map { $0 == "dark" } ?? (scheme == .dark) }
    private var background: Color { color("surface") }
    private var tile: Color { color("tile") }
    private var ink: Color { color("ink") }
    private var muted: Color { color("muted") }
    private var accent: Color { color("accent") }
    private var selected: Color { color("selected") }
    private var divider: Color { color("divider") }
    private var powerColor: Color { color("power") }
    private var sentryActive: Bool { !entry.stale && item.sentry == true }
    private var state: String { entry.updated == nil ? "待同步" : entry.stale ? "缓存车况" : item.directFeedback ?? item.state ?? "状态未知" }

    private func color(_ role: String) -> Color {
        Color("widget_" + role + (dark ? "_dark" : "_light"))
    }

    private func metric(_ title: String, iconName: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 3) {
                icon(iconName, size: 12)
                Text(title)
            }.font(.caption2).foregroundStyle(muted)
            Text(value).font(.system(size: 14, weight: .semibold)).monospacedDigit()
        }
        .lineLimit(1).minimumScaleFactor(0.65).frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 7).padding(.vertical, 6)
        .background(tile, in: RoundedRectangle(cornerRadius: 10))
    }

    private func icon(_ name: String, size: CGFloat) -> some View {
        Image("widget_icon_" + name).renderingMode(.template).resizable().scaledToFit()
            .frame(width: size, height: size).accessibilityHidden(true)
    }

    private var logo: some View {
        let side: CGFloat = small ? 20 : large ? 34 : 25
        return Image("widget_logo").renderingMode(.original).resizable().scaledToFit()
            .frame(width: side, height: side)
            .clipShape(RoundedRectangle(cornerRadius: side * 0.23)).accessibilityHidden(true)
    }

    @ViewBuilder
    private func action(_ title: String, iconName: String, key: String, permitted: Bool?, active: Bool = false) -> some View {
        let label = VStack(spacing: 3) {
            icon(iconName, size: 17)
            Text(title).font(.system(size: 11)).lineLimit(1).minimumScaleFactor(0.75)
        }
        .foregroundStyle(active ? accent : ink)
        .frame(maxWidth: .infinity, minHeight: small ? 48 : 55)
        .background(active ? selected : .clear)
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
            divider.frame(width: 1)
            action("空调", iconName: "fan", key: "climate", permitted: item.canControl, active: item.climateOn == true)
            if !small {
                divider.frame(width: 1)
                action("后备箱", iconName: item.trunkOpen == true ? "tailgate_open" : "tailgate", key: "trunk", permitted: item.canTrunk ?? item.canControl, active: item.trunkOpen == true)
                divider.frame(width: 1)
                action("寻车", iconName: "find", key: "find", permitted: item.canFind ?? item.canControl)
            }
        }
    }

    private var range: some View {
        let value = item.range ?? "— km"
        let hasUnit = value.hasSuffix("km")
        return VStack(alignment: .leading, spacing: 2) {
            Text(item.rangeLabel ?? "续航").font(.system(size: 11)).foregroundStyle(muted)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(hasUnit ? String(value.dropLast(2)).trimmingCharacters(in: .whitespaces) : value)
                    .font(.system(size: small ? 26 : large ? 50 : 35, weight: .bold)).monospacedDigit()
                if hasUnit { Text("km").font(.system(size: small ? 10 : large ? 15 : 12, weight: .semibold)) }
            }.lineLimit(1).minimumScaleFactor(0.65)
        }
    }

    private var sentryBadge: some View {
        HStack(spacing: 4) {
            Circle().frame(width: 5, height: 5).accessibilityHidden(true)
            Text("哨兵模式").lineLimit(1)
        }
        .font(.system(size: small ? 10 : 11, weight: .semibold))
        .foregroundStyle(color("sentry")).layoutPriority(1)
    }

    private var chargeBadge: some View {
        let charging = item.chargeStatus == "charging"
        let highlight = charging || item.chargeStatus == "done"
        let label = item.power.flatMap { $0.isEmpty ? nil : $0 } ?? item.charging ?? "状态未知"
        return HStack(spacing: 3) {
            if !small { icon(charging ? "bolt" : "plug", size: 12) }
            Text(label)
        }
        .font(.system(size: 10, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.75)
        .foregroundStyle(highlight ? powerColor : muted)
        .padding(.horizontal, 5).padding(.vertical, 3)
        .background(highlight ? color("power_surface") : tile, in: Capsule())
    }

    private var header: some View {
        HStack(spacing: 5) {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.vehicleName ?? "LeapMore")
                    .font(.system(size: small ? 11 : large ? 15 : 13, weight: .semibold)).lineLimit(1)
                HStack(spacing: 5) {
                    if sentryActive { sentryBadge }
                    if !small || !sentryActive || item.directFeedback != nil {
                        Text(state).font(.system(size: small ? 9 : 11)).foregroundStyle(muted).lineLimit(1)
                    }
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
            logo
        }
    }

    private var batteryPercentage: some View {
        HStack(spacing: 4) {
            if !small { icon("battery", size: 13).foregroundStyle(muted) }
            Text(item.soc ?? "—").font(.system(size: 12, weight: .semibold)).monospacedDigit()
        }.fixedSize().accessibilityLabel("电量 " + (item.soc ?? "—"))
    }

    private var rangeLine: some View {
        HStack(alignment: .bottom, spacing: 4) {
            range
            Spacer(minLength: 0)
            if small {
                VStack(alignment: .trailing, spacing: 2) {
                    batteryPercentage
                    chargeBadge
                }
            } else {
                if !large { batteryPercentage }
                chargeBadge
            }
        }
    }

    private func level(_ title: String, iconName: String, value: String?, tint: Color) -> some View {
        let percent = value.flatMap { Double($0.dropLast($0.hasSuffix("%") ? 1 : 0)) }
        let fraction = min(100, max(0, percent ?? 0)) / 100
        return HStack(spacing: 6) {
            icon(iconName, size: 15).foregroundStyle(muted)
            Text(title).foregroundStyle(muted)
            GeometryReader { proxy in
                Capsule().fill(divider).overlay(alignment: .leading) {
                    Capsule().fill(tint).frame(width: proxy.size.width * CGFloat(fraction))
                }
            }
            .frame(height: 4).accessibilityHidden(true)
            Text(percent == nil ? "—" : value ?? "—").monospacedDigit().frame(minWidth: 30, alignment: .trailing)
        }
        .font(.system(size: 11)).lineLimit(1)
    }

    var body: some View {
        let content = VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: large ? 9 : small ? 3 : 5) {
                header
                rangeLine
                if large {
                    VStack(spacing: 6) {
                        level("电量", iconName: "battery", value: item.soc, tint: powerColor)
                        if let fuel = item.fuel, !fuel.isEmpty {
                            level("油量", iconName: "fuel", value: fuel, tint: color("fuel"))
                        }
                    }
                    Spacer(minLength: 0)
                    HStack(spacing: 6) {
                        metric("车门", iconName: "lock", value: item.locked == "锁状态未知" ? "—" : item.locked ?? "—")
                        metric("车内温度", iconName: "thermometer", value: item.inside ?? "—")
                        if let distance = item.odometer, !distance.isEmpty {
                            metric("总里程", iconName: "gauge", value: distance)
                        }
                    }
                } else { Spacer(minLength: 0) }
            }
            .padding(.horizontal, small ? 8 : 12).padding(.vertical, small ? 6 : 9)
            divider.frame(height: 1)
            actions.frame(height: small ? 48 : 55)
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

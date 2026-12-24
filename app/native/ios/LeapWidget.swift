import AppIntents
import SwiftUI
import WidgetKit
import UIKit

private struct VehicleEntry: TimelineEntry {
    let date: Date
    let reading: WidgetReading
    var value: WidgetSnapshot { reading.display(at: date) }
    var cachedEnergy: Bool { value.range != reading.value.range || value.soc != reading.value.soc }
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
        let size: WidgetSummaryStore.Size = context.family == .systemSmall ? .small : context.family == .systemLarge ? .large : .medium
        LeapWidgetStorage.summaries?.markRead(entry.reading, size: size)
        // Retry local storage even when the app's first reload raced with the
        // extension. WidgetKit chooses the actual refresh time. No network.
        let missing = WidgetSnapshot.missing(entry.value.range)
        let retry = now.addingTimeInterval(entry.reading.issue == nil && !missing ? 3600 : 900)
        let dates = [entry.updated, entry.reading.cache?.range?.at, entry.reading.cache?.soc?.at]
            .compactMap { $0?.addingTimeInterval(901) }.filter { $0 > now && $0 <= retry }
        let entries = [entry] + Set(dates).sorted().map { VehicleEntry(date: $0, reading: entry.reading) }
        completion(Timeline(entries: entries, policy: .after(retry)))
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
            CardContent(entry: entry, family: family, layout: layout, fontScale: fontScale, width: bounds.size.width, height: bounds.size.height)
                .frame(width: bounds.size.width, height: bounds.size.height)
        }
    }
}

private struct CardContent: View {
    let entry: VehicleEntry
    let family: WidgetFamily
    let layout: WidgetLayout
    let fontScale: CGFloat
    let width: CGFloat
    let height: CGFloat
    private var shortDetails: Bool { compact || height < 310 }
    private var bodyWidth: CGFloat { max(0, width - 2 * layout.side) }
    private var compact: Bool { layout.tier == 0 }
    private var detailLabel: CGFloat { compact ? 10 : layout.tier == 2 ? 12 : 11 }
    private var detailValue: CGFloat { compact ? 12 : layout.tier == 2 ? 16 : 14 }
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
    private var powerColor: Color { color("power") }
    private var sentryActive: Bool { !entry.stale && item.sentry == true }
    private var state: String {
        if entry.stale { return "缓存车况" }
        if let feedback = item.directFeedback { return feedback }
        if entry.cachedEnergy { return "含缓存数据" }
        return item.state ?? "状态未知"
    }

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

    @ViewBuilder private var timestamp: some View {
        if !small, !layout.tight, !(compact && sentryActive), item.directFeedback == nil, let time = item.reportTime {
            Text(compact ? time : time + " 更新").monospacedDigit().layoutPriority(-1).foregroundStyle(muted).minimumScaleFactor(0.8)
                .accessibilityLabel("车况上报时间 " + time)
        }
    }

    private var header: some View {
        HStack(spacing: small ? 3 : 5) {
            Text(item.vehicleName ?? "LeapMore")
                .font(.system(size: small ? (compact ? 11 : 12) : compact ? 12 : 13, weight: .semibold)).minimumScaleFactor(0.8)
                .frame(maxWidth: .infinity, alignment: .leading)
            if sentryActive {
                Text("• 哨兵模式").fontWeight(.medium).foregroundStyle(color("sentry")).layoutPriority(2)
            }
            if !large { timestamp }
            if !small || !sentryActive || state != "已驻车" || item.directFeedback != nil {
                Circle().fill(["已驻车", "行驶中"].contains(state) ? powerColor : muted)
                    .frame(width: 5, height: 5).accessibilityHidden(true)
                Text(state).foregroundStyle(muted).minimumScaleFactor(0.8).layoutPriority(1)
            }
            if large { timestamp }
        }
        .font(.system(size: small ? 9 : min(11, labelSize))).lineLimit(1)
    }

    private var splitRange: Bool {
        !small && item.electricRange?.isEmpty == false && item.fuelRange?.isEmpty == false
    }

    private func distance(_ value: String) -> some View {
        let hasUnit = value.hasSuffix("km")
        return HStack(alignment: .firstTextBaseline, spacing: 2) {
            Text(hasUnit ? String(value.dropLast(2)).trimmingCharacters(in: .whitespaces) : value)
                .font(.system(size: large ? layout.range * (splitRange ? 0.5 : 0.76) : summarySize, weight: .semibold))
                .monospacedDigit().tracking(-0.5)
            if hasUnit { Text("km").font(.system(size: small ? 9 : large ? 10 : 12)).foregroundStyle(muted) }
        }
    }

    private var battery: some View {
        Text(item.soc ?? "—")
            .font(.system(size: small ? (compact ? 12 : 14) : large ? layout.range * 0.5 : compact ? 14 : 16, weight: .medium)).monospacedDigit()
            .accessibilityLabel("电量 " + (item.soc ?? "—"))
    }

    private var rangeLine: some View {
        let total = WidgetSnapshot.missing(item.range) ? "暂无续航" : (item.range ?? "")
        let caption = item.rangeLabel ?? "剩余续航"
        return HStack(spacing: 2) {
            if !small && (splitRange || item.fuel?.isEmpty != false) {
                icon("bolt", size: compact ? 13 : 17).foregroundStyle(powerColor)
            }
            if splitRange, let electric = item.electricRange, let gas = item.fuelRange {
                distance(electric).accessibilityElement(children: .ignore).accessibilityLabel("纯电续航 " + electric)
                battery.padding(.horizontal, compact ? 1 : 3)
                icon("drop", size: compact ? 12 : 16).foregroundStyle(color("fuel"))
                distance(gas).accessibilityElement(children: .ignore).accessibilityLabel("燃油续航 " + gas)
            } else {
                if WidgetSnapshot.missing(item.range) {
                    Text(total).font(.system(size: small ? 11 : 14, weight: .medium)).foregroundStyle(muted)
                } else {
                    distance(total).accessibilityElement(children: .ignore).accessibilityLabel(caption + " " + total)
                }
                if !small { battery.padding(.leading, 3) }
            }
        }
    }

    private var telemetry: some View {
        let charging = item.chargeStatus == "charging"
        let power = charging ? item.power.flatMap { $0.isEmpty ? nil : $0 } : nil
        let caption = item.rangeLabel ?? "剩余续航"
        return HStack(spacing: compact ? 4 : 7) {
            if splitRange {
                Text((caption == "剩余续航" ? "总" : caption) + " " + (item.range ?? "— km"))
            } else if !small && caption != "剩余续航" { Text(caption) }
            if large, let fuel = item.fuel, !fuel.isEmpty {
                HStack(spacing: 2) {
                    icon("fuel", size: 12).foregroundStyle(color("fuel"))
                    Text(fuel)
                }.accessibilityElement(children: .ignore).accessibilityLabel("油量 " + fuel)
            }
            Text(power ?? item.charging ?? "状态未知")
                .foregroundStyle(charging || item.chargeStatus == "done" ? accent : muted)
        }.font(.system(size: small && !compact ? 12 : 10)).foregroundStyle(muted)
    }

    @ViewBuilder
    private var tireReadings: some View {
        if let readings = item.tireBars, readings.count == 4 {
            let alert = item.tireAlert == true
            VStack(alignment: .leading, spacing: shortDetails ? 2 : 4) {
                Text(alert ? "胎压异常  bar" : "胎压  bar").fontWeight(.medium).foregroundStyle(alert ? color("sentry") : muted)
                ForEach(0..<2, id: \.self) { row in
                    HStack(spacing: compact ? 5 : 9) {
                        ForEach(0..<2, id: \.self) { column in
                            let i = row * 2 + column
                            HStack(spacing: 2) {
                                Text(["左前", "右前", "左后", "右后"][i]).foregroundStyle(muted)
                                Spacer(minLength: 0)
                                Text(readings[i]).font(.system(size: detailValue, weight: .semibold)).monospacedDigit()
                            }.accessibilityElement(children: .combine)
                        }
                    }
                }
            }.font(.system(size: detailLabel)).frame(maxWidth: .infinity, alignment: .leading).lineLimit(1).minimumScaleFactor(0.75)
        }
    }

    private func metric(_ title: String, value: String, unit: String = "") -> some View {
        let hasUnit = !unit.isEmpty && value.hasSuffix(unit)
        return HStack(alignment: .firstTextBaseline, spacing: 2) {
            Text(title).font(.system(size: detailLabel)).foregroundStyle(muted)
            Spacer(minLength: 0)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(hasUnit ? String(value.dropLast(unit.count)).trimmingCharacters(in: .whitespaces) : value)
                    .font(.system(size: detailValue, weight: .semibold)).monospacedDigit()
                if hasUnit { Text(unit).font(.system(size: detailLabel)).foregroundStyle(muted) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .lineLimit(1).minimumScaleFactor(0.67)
    }

    private var mapImage: UIImage? {
        guard large, item.canLocate == true, let encoded = item.mapImage,
              let data = Data(base64Encoded: encoded) else { return nil }
        return UIImage(data: data)
    }

    // The pin is baked into the raster. Scale and crop the entire map around it.
    // Older square snapshots were centered. New 320 × 252 images use widgetMapAnchor.
    private func mapBackground(_ map: UIImage?) -> some View {
        let example = item.simulated == true
        let base = color("overview")
        return GeometryReader { bounds in
            let w = bounds.size.width, h = bounds.size.height
            let x = w * 0.74, y = h * 0.5 + (compact ? 9 : 22)
            ZStack(alignment: .topLeading) {
                if let map {
                    let square = map.size.width == map.size.height
                    let px = map.size.width * (square ? 0.5 : 0.74)
                    let py = map.size.height * (square ? 0.5 : 0.60)
                    let sx = max(x / px, (w - x) / (map.size.width - px))
                    let sy = max(y / py, (h - y) / (map.size.height - py))
                    let scale = max(sx, sy)
                    Image(uiImage: map).renderingMode(.original).resizable()
                        .frame(width: map.size.width * scale, height: map.size.height * scale)
                        .offset(x: x - px * scale, y: y - py * scale)
                } else if example {
                    Image(dark ? "widget_roads_dark" : "widget_roads_light")
                        .renderingMode(.original).resizable().scaledToFill().frame(width: w, height: h)
                }
                LinearGradient(colors: [base, base.opacity(0)], startPoint: UnitPoint(x: 0.43, y: 0.5),
                               endPoint: UnitPoint(x: 0.73, y: 0.5)).frame(width: w, height: h)
                LinearGradient(colors: [base, base.opacity(0)], startPoint: .top,
                               endPoint: UnitPoint(x: 0.5, y: 0.56)).frame(width: w, height: h)
                if example && map == nil {
                    icon("car", size: 15).foregroundStyle(.white)
                        .frame(width: 24, height: 24).background(Color(red: 0.27, green: 0.47, blue: 0.64), in: Circle())
                        .overlay(Circle().stroke(.white, lineWidth: 1.2))
                        .padding(5).background(.blue.opacity(0.15), in: Circle())
                        .position(x: x, y: y)
                }
            }.frame(width: w, height: h, alignment: .topLeading).clipped().accessibilityHidden(true)
        }
    }

    private var location: some View {
        let example = item.simulated == true
        return Link(destination: URL(string: "com.leapmore.app://widget/action?action=location")!) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(example ? "世纪公园" : item.mapSource ?? "车辆位置").font(.system(size: 11, weight: .semibold))
                    Image(systemName: "chevron.right").font(.system(size: 8))
                }
                if item.mapImage == nil { Text(example ? "演示位置" : "在 App 中查看").font(.system(size: 10)).foregroundStyle(muted) }
            }
            .padding(.horizontal, 7).padding(.vertical, 5)
            .background(background.opacity(0.96), in: RoundedRectangle(cornerRadius: 7))
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
            .contentShape(Rectangle())
        }.accessibilityLabel("查看车辆位置")
    }

    private var art: String? {
        guard let model = item.vehicleArt, model == "c10" || model == "b10" else { return nil }
        return "widget_vehicle_" + model
    }

    private func carImage(_ name: String) -> some View {
        Image(name).renderingMode(.original).resizable().scaledToFit()
            .frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityHidden(true)
    }

    private var summarySize: CGFloat {
        // Keep room for the header, range caption and the existing action targets.
        min(layout.range, max(16, (height - layout.actionHeight - (layout.tight ? 34 : 48)) / 1.18))
    }

    private var summaryCaption: String {
        if splitRange, let electric = item.electricRange, let fuel = item.fuelRange {
            return "电 " + electric.replacingOccurrences(of: " km", with: "") + " · 油 " + fuel
        }
        let label = item.rangeLabel ?? ""
        return label.isEmpty || label == "续航" ? "剩余续航" : label
    }

    private var chargeReading: some View {
        let charging = item.chargeStatus == "charging"
        let power = charging ? item.power.flatMap { $0.isEmpty ? nil : $0 } : nil
        return VStack(alignment: .trailing, spacing: compact ? 2 : 5) {
            HStack(spacing: 3) {
                if !small || width >= 144 {
                    icon("battery", size: small ? 16 : 22)
                        .foregroundStyle(WidgetSnapshot.missing(item.soc) ? muted : powerColor)
                }
                battery
            }
            HStack(spacing: 3) {
                if !small || width >= 144 { icon("plug", size: small ? 10 : 12) }
                Text(power ?? item.charging ?? "状态未知").font(.system(size: small ? 10 : detailLabel))
            }
            .foregroundStyle(charging || item.chargeStatus == "done" ? accent : muted)
        }
    }

    private var compactOverview: some View {
        HStack(spacing: small ? 2 : 6) {
            VStack(alignment: .leading, spacing: layout.tight ? 0 : 2) {
                Text(summaryCaption).font(.system(size: small ? 10 : detailLabel)).foregroundStyle(muted)
                if WidgetSnapshot.missing(item.range) {
                    Text("暂无续航").font(.system(size: small ? 11 : 14)).foregroundStyle(muted)
                } else {
                    distance(item.range ?? "—")
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
            if let art, !small, bodyWidth >= 232 {
                carImage(art).frame(width: bodyWidth * 0.27)
            }
            chargeReading.frame(width: bodyWidth * (small ? 0.43 : 0.29), alignment: .trailing)
        }
        .lineLimit(1).minimumScaleFactor(0.65)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var overview: some View {
        HStack(spacing: 4) {
            VStack(alignment: .leading, spacing: compact ? 2 : 4) {
                rangeLine
                telemetry
            }.lineLimit(1).minimumScaleFactor(0.7).frame(maxWidth: .infinity, alignment: .leading)
            if let art { carImage(art).frame(width: bodyWidth * 0.38) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var metrics: some View {
        VStack(spacing: shortDetails ? 2 : 5) {
            metric("车门", value: item.locked == "锁状态未知" ? "—" : item.locked ?? "—")
            metric("车内温度", value: item.inside ?? "—", unit: "℃")
            if let distance = item.odometer, !distance.isEmpty {
                metric("总里程", value: distance, unit: "km")
            }
        }
    }

    private var details: some View {
        HStack(spacing: bodyWidth * 0.035) {
            if item.canLocate == true {
                VStack(alignment: .leading, spacing: shortDetails ? 5 : 12) {
                    tireReadings
                    metrics
                }.frame(width: bodyWidth * 0.47)
                location.frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                tireReadings
                metrics
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var vehicle: some View {
        VStack(spacing: 0) {
            VStack(spacing: 0) {
                header
                if large {
                    overview.frame(height: shortDetails ? 46 : 64)
                    details.padding(.top, shortDetails ? 2 : 6)
                } else {
                    compactOverview
                }
            }
            .padding(.horizontal, layout.side)
            .padding(.top, layout.tight ? 2 : compact ? 6 : large ? 12 : 9)
            .padding(.bottom, layout.tight ? 2 : large ? (compact ? 6 : 12) : 3)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background {
                if large && item.canLocate == true { mapBackground(mapImage) }
            }
            .background(color("overview"))
            actions.padding(.horizontal, layout.side)
                .padding(.top, small || compact ? 0 : 3)
                .padding(.bottom, layout.tight ? 1 : small || compact ? 3 : 5)
                .background(background).layoutPriority(1)
        }
    }

    private var pending: some View {
        VStack(spacing: 6) {
            icon("car", size: 24)
                .foregroundStyle(accent)
                .frame(width: 42, height: 42)
                .background(selected, in: RoundedRectangle(cornerRadius: 12))
            Text("LeapMore").font(.system(size: 15, weight: .semibold))
            Text(entry.reading.issue?.notice ?? "打开应用同步车况")
                .font(.system(size: 12)).foregroundStyle(muted).multilineTextAlignment(.center).lineLimit(3).padding(.horizontal, 8)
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
        // Clip the entire rendered stack, including the map and the two background fills.
        .clipShape(ContainerRelativeShape())
        .widgetURL(URL(string: "com.leapmore.app://widget/action?action=open"))
        if #available(iOSApplicationExtension 17.0, *) {
            content.containerBackground(for: .widget) { ContainerRelativeShape().fill(background) }
        } else { content.background(background, in: ContainerRelativeShape()) }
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

import AppIntents
import SwiftUI
import WidgetKit
import UIKit

private extension EnvironmentValues {
    var leapWidgetFullColor: Bool {
        if #available(iOS 16.0, iOSApplicationExtension 16.0, *) {
            return widgetRenderingMode == .fullColor && showsWidgetContainerBackground
        }
        return true
    }
}

struct VehicleEntry: TimelineEntry {
    let date: Date
    let reading: WidgetReading
    var value: WidgetSnapshot { reading.display(at: date) }
    var cachedEnergy: Bool { value.range != reading.value.range || value.soc != reading.value.soc }
    var updated: Date? { reading.at }
    var stale: Bool { !reading.isFresh(at: date) }
}
struct CardContent: View {
    let entry: VehicleEntry
    let family: WidgetFamily
    let layout: WidgetLayout
    let fontScale: CGFloat
    let width: CGFloat
    let height: CGFloat
    var preview = false
    private var sizeKey: String { small ? "small" : large ? "large" : "medium" }
    private var tuning: WidgetTuning? { item.layouts?[sizeKey] }
    private var fields: [WidgetField] { item.visibleFields(size: sizeKey) }
    private var upperScale: CGFloat {
        let limit = !large && !fields.isEmpty && height - barHeight < 80 ? 1.0 : 1.15
        return CGFloat(min(limit, max(0.85, tuning?.upperScale ?? item.upperScale ?? 1)))
    }
    private var barHeight: CGFloat {
        let ratio = tuning?.upperRatio ?? Double(layout.defaultRatio)
        let requested = (height * (100 - CGFloat(ratio)) / 100).rounded()
        return max(48, min(height - layout.minOverview, requested))
    }
    private var buttonScale: CGFloat {
        let cell = (width - layout.side * 2) / (small ? 2 : 4)
        let horizontal = (cell - (small ? 8 : 4)) / (layout.badge + (small ? 2 * labelSize : 0))
        let vertical = (barHeight - 3) / (layout.badge + (small ? 0 : 1.4 * labelSize))
        return min(horizontal, vertical, CGFloat(min(1.25, max(0.75, tuning?.buttonScale ?? 1))))
    }
    private var bottom: CGFloat { layout.tight ? 2 : large ? (compact ? 6 : 10) : 3 }
    private var bodyHeight: CGFloat { (height - barHeight - layout.top - bottom) / upperScale }
    private var inlineRows: Int { large || fields.isEmpty ? 0 : small && fields.count > 2 ? 2 : 1 }
    private var inlineHeight: CGFloat { min(small ? 20 : 24, max(12, (bodyHeight - 35) / CGFloat(max(1, inlineRows)) - 2)) }
    private var rangeRoom: CGFloat { bodyHeight - (compact ? 14 : 16) - CGFloat(inlineRows) * (inlineHeight + 2) }
    private var condensed: Bool { inlineRows > 0 && rangeRoom < 35 }
    private var summaryHeight: CGFloat { max(40, min(compact ? 52 : 66, bodyHeight * 0.28)) }
    private var detailRoom: CGFloat { bodyHeight - summaryHeight - (compact ? 16 : 20) }
    private var chipGap: CGFloat { detailRoom >= 130 ? 4 : 2 }
    private var chipHeight: CGFloat { max(14, min(30, (detailRoom - 3 * chipGap) / 5.5)) }
    private var chipInset: CGFloat { bodyWidth < 230 ? 5 : 9 }
    private var bodyWidth: CGFloat { max(0, width - 2 * layout.contentSide) / upperScale }
    private var compact: Bool { layout.tier == 0 }
    private var detailLabel: CGFloat { compact ? 10 : layout.tier == 2 ? 12 : 11 }
    private var detailValue: CGFloat { max(9, min(compact ? 12 : 14, chipHeight * 0.69, bodyWidth / 18)) }
    private var chipLabel: CGFloat { min(detailLabel, max(8, detailValue * 0.84)) }
    private var labelSize: CGFloat { min(12, layout.label * max(1, fontScale)) }
    @Environment(\.colorScheme) private var scheme
    @Environment(\.leapWidgetFullColor) private var fullColor
    private var systemStyled: Bool { !preview && !fullColor }
    private var item: WidgetSnapshot { entry.value }
    private var small: Bool { family == .systemSmall }
    private var large: Bool { family == .systemLarge }
    private var dark: Bool { item.usesDarkPalette(systemDark: scheme == .dark) }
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
        // WidgetKit recolors opaque layers together in tinted and clear modes.
        // Let the system supply the backdrop and separate badges by opacity.
        if systemStyled {
            switch role {
            case "overview": return .clear
            case "surface", "tile": return .primary.opacity(0.09)
            case "selected": return .primary.opacity(0.18)
            case "muted": return .primary.opacity(0.94)
            default: return .primary
            }
        }
        return Color("widget_" + role + (dark ? "_dark" : "_light"))
    }

    private func icon(_ name: String, size: CGFloat) -> some View {
        Image("widget_icon_" + name).renderingMode(.template).resizable().scaledToFit()
            .frame(width: size, height: size).accessibilityHidden(true)
    }

    @ViewBuilder
    private func actionLabel(_ title: String, iconName: String, active: Bool) -> some View {
        let badge = icon(iconName, size: layout.icon * buttonScale)
            .frame(width: layout.badge * buttonScale, height: layout.badge * buttonScale)
            .background(active ? selected : color("tile"), in: Circle())
            .overlay {
                // System tint removes the green state indicator.
                if systemStyled && active { Circle().strokeBorder(ink, lineWidth: 1.5) }
            }
        if small {
            HStack(spacing: 3) { badge; Text(title) }
        } else {
            VStack(spacing: layout.tight ? 1 : 2) { badge; Text(title) }
        }
    }

    @ViewBuilder
    private func action(_ title: String, iconName: String, key: String, permitted: Bool?, active: Bool = false) -> some View {
        let label = actionLabel(title, iconName: iconName, active: active)
            .font(.system(size: max(9, labelSize * buttonScale), weight: .medium)).lineLimit(1).minimumScaleFactor(0.82)
            .foregroundStyle(active ? accent : ink)
            .frame(maxWidth: .infinity).frame(height: barHeight)
            .contentShape(Rectangle())
        if preview {
            // Detached rendering cannot host controls. Draw the same label only.
            label.opacity(permitted == true && (!small || supportsSmallActions) ? 1 : 0.52)
        } else if #available(iOS 17.0, iOSApplicationExtension 17.0, *), permitted == true, !entry.stale,
           let action = item.directActions?[key], !action.isEmpty, let target = item.directTarget {
            Button(intent: DirectWidgetIntent(slot: key, action: action, target: target)) { label }.buttonStyle(.plain)
        } else if small, #available(iOS 17.0, iOSApplicationExtension 17.0, *), permitted == true, !entry.stale {
            Button(intent: VehicleActionIntent(key)) { label }.buttonStyle(.plain)
        } else if !small, permitted == true, !entry.stale,
                  let url = URL(string: "com.leapmore.app://widget/action?action=" + key) {
            Link(destination: url) { label }
        } else { label.opacity(0.52) }
    }

    private var supportsSmallActions: Bool {
        if #available(iOS 17.0, iOSApplicationExtension 17.0, *) { return true }
        return false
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
            Text(compact ? time : time + " 更新").monospacedDigit().foregroundStyle(muted).minimumScaleFactor(0.8)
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
            timestamp
            if !small || !sentryActive || state != "已驻车" || item.directFeedback != nil {
                Circle().fill(["已驻车", "行驶中"].contains(state) ? powerColor : muted)
                    .frame(width: 5, height: 5).accessibilityHidden(true)
                Text(state).foregroundStyle(muted).minimumScaleFactor(0.8).layoutPriority(1)
            }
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
                .font(.system(size: summarySize, weight: .semibold))
                .monospacedDigit().tracking(-0.5)
            if hasUnit { Text("km").font(.system(size: small ? 9 : 12)).foregroundStyle(muted) }
        }
    }

    private var battery: some View {
        Text(item.soc ?? "—")
            .font(.system(size: small ? (compact ? 12 : 14) : compact ? 14 : 16, weight: .medium)).monospacedDigit()
            .accessibilityLabel("电量 " + (item.soc ?? "—"))
    }

    @ViewBuilder
    private var tireReadings: some View {
        if let readings = item.tireBars, readings.count == 4 {
            let alert = item.tireAlert == true
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text(alert ? "胎压异常" : "胎压").fontWeight(.medium).foregroundStyle(alert ? color("sentry") : muted)
                    Spacer(minLength: 0)
                    Text("bar").foregroundStyle(muted)
                }.frame(maxHeight: .infinity)
                ForEach(0..<2, id: \.self) { row in
                    HStack(spacing: compact ? 4 : 8) {
                        ForEach(0..<2, id: \.self) { column in
                            let i = row * 2 + column
                            HStack(spacing: 2) {
                                Text(["左前", "右前", "左后", "右后"][i]).foregroundStyle(muted)
                                Spacer(minLength: 0)
                                Text(readings[i]).font(.system(size: min(13, detailValue), weight: .semibold)).monospacedDigit()
                            }.frame(maxWidth: .infinity).accessibilityElement(children: .combine)
                        }
                    }.frame(maxHeight: .infinity)
                }
            }
            .font(.system(size: chipLabel)).lineLimit(1).minimumScaleFactor(0.7)
            .padding(.horizontal, chipInset).padding(.vertical, chipGap * 0.65)
            .frame(maxWidth: .infinity).frame(height: chipHeight * 2.5)
            .background(background, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
        }
    }

    private func metric(_ title: String, value: String, unit: String = "") -> some View {
        let hasUnit = !unit.isEmpty && value.hasSuffix(unit)
        return HStack(alignment: .firstTextBaseline, spacing: 2) {
            Text(title).font(.system(size: chipLabel)).foregroundStyle(muted)
            Spacer(minLength: 0)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(hasUnit ? String(value.dropLast(unit.count)).trimmingCharacters(in: .whitespaces) : value)
                    .font(.system(size: detailValue, weight: .semibold)).monospacedDigit()
                if hasUnit { Text(unit).font(.system(size: chipLabel)).foregroundStyle(muted) }
            }
        }
        .padding(.horizontal, chipInset)
        .frame(maxWidth: .infinity, alignment: .leading).frame(height: chipHeight)
        .background(background, in: Capsule())
        .accessibilityElement(children: .combine)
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
                        .opacity(item.mapNeedsBlending(dark: dark) ? 0.55 : 1)
                } else if example {
                    Image(dark ? "widget_roads_dark" : "widget_roads_light")
                        .renderingMode(.original).resizable().scaledToFill().frame(width: w, height: h)
                }
                LinearGradient(colors: [base, base.opacity(0)], startPoint: UnitPoint(x: 0.47, y: 0.5),
                               endPoint: UnitPoint(x: 0.74, y: 0.5)).frame(width: w, height: h)
                LinearGradient(colors: [base, base.opacity(0)], startPoint: UnitPoint(x: 0.5, y: 0.26),
                               endPoint: UnitPoint(x: 0.5, y: 0.57)).frame(width: w, height: h)
                if example && map == nil {
                    let pin = Color(red: 0.27, green: 0.47, blue: 0.64)
                    icon("car", size: 15).foregroundStyle(.white)
                        .frame(width: 24, height: 24).background(pin, in: Circle())
                        .overlay(Circle().stroke(.white, lineWidth: 1.2))
                        .padding(5).background(pin.opacity(0.18), in: Circle())
                        .position(x: x, y: y)
                }
            }.frame(width: w, height: h, alignment: .topLeading).clipped().accessibilityHidden(true)
        }
    }

    @ViewBuilder private var location: some View {
        let example = item.simulated == true
        let label = VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                if systemStyled { Image(systemName: "mappin.circle.fill") }
                Text(example ? "世纪公园" : item.mapSource ?? "车辆位置").font(.system(size: 11, weight: .semibold))
                Image(systemName: "chevron.right").font(.system(size: 8))
            }
            if item.mapImage == nil { Text(example ? "演示位置" : "在 App 中查看").font(.system(size: 10)).foregroundStyle(muted) }
        }
        .padding(.horizontal, 7).padding(.vertical, 5)
        .background(background.opacity(0.96), in: RoundedRectangle(cornerRadius: 7))
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
        .contentShape(Rectangle())
        if preview { label }
        else {
            Link(destination: URL(string: "com.leapmore.app://widget/action?action=location")!) { label }
                .accessibilityLabel("查看车辆位置")
        }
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
        let available = large ? summaryHeight : rangeRoom
        return min(layout.range, max(13, (available - (condensed ? 1 : detailLabel + 4)) / 1.1))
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
        let fuel = large ? item.fuel.flatMap { $0.isEmpty ? nil : $0 } : nil
        return VStack(alignment: .trailing, spacing: fuel != nil ? 1 : compact || inlineRows > 0 ? 2 : 5) {
            HStack(spacing: 3) {
                if !small || width >= 144 {
                    icon(condensed && charging ? "plug" : "battery", size: small || condensed || (large && compact) ? 16 : 22)
                        .foregroundStyle(WidgetSnapshot.missing(item.soc) ? muted : powerColor)
                }
                battery
            }
            if let fuel {
                HStack(spacing: 3) {
                    icon("fuel", size: 12).foregroundStyle(color("fuel"))
                    Text(fuel).font(.system(size: detailLabel)).monospacedDigit().foregroundStyle(muted)
                }.accessibilityElement(children: .ignore).accessibilityLabel("油量 " + fuel)
            }
            if !condensed {
                HStack(spacing: 3) {
                    if !small || width >= 144 { icon("plug", size: small ? 10 : 12) }
                    Text(power ?? item.charging ?? "状态未知").font(.system(size: small ? 10 : detailLabel))
                }
                .foregroundStyle(charging || item.chargeStatus == "done" ? accent : muted)
            }
        }
    }

    private var summary: some View {
        HStack(spacing: small ? 2 : 6) {
            VStack(alignment: .leading, spacing: layout.tight ? 0 : 2) {
                if !condensed {
                    Text(summaryCaption).font(.system(size: small ? 10 : detailLabel)).foregroundStyle(muted)
                }
                if WidgetSnapshot.missing(item.range) {
                    Text("暂无续航").font(.system(size: small ? 11 : 14)).foregroundStyle(muted)
                } else {
                    distance(item.range ?? "—")
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
            if !systemStyled, let art, !small, width - 2 * layout.contentSide >= 232 {
                carImage(art).frame(width: bodyWidth * 0.27 * upperScale)
            }
            chargeReading.frame(width: bodyWidth * (small ? 0.43 : width < 260 ? 0.34 : 0.29), alignment: .trailing)
        }
        .lineLimit(1).minimumScaleFactor(0.65)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var doorStatus: String {
        item.locked == "锁状态未知" ? "—" : item.locked ?? "—"
    }

    private func column(_ keys: [WidgetField]) -> some View {
        VStack(spacing: chipGap) {
            ForEach(keys, id: \.self) { key in
                switch key {
                case .tires: tireReadings
                case .doors: metric("车门", value: doorStatus)
                case .temperature: metric("车温", value: item.inside ?? "—", unit: "℃")
                case .mileage: metric("里程", value: item.odometer ?? "—", unit: "km")
                }
            }
        }
    }

    private var details: some View {
        let keys = fields
        // Without the map, keep the selected reading order down the left
        // column and then the right. Four tyre readings take up a column.
        let split = keys.first == .tires ? 1 : keys.last == .tires ? keys.count - 1 : (keys.count + 1) / 2
        return HStack(spacing: bodyWidth * 0.035) {
            if item.canLocate == true {
                column(keys).frame(width: bodyWidth * 0.5 + 7).padding(.leading, -7)
                location.frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if keys.count > 1 {
                column(Array(keys.prefix(split))).padding(.leading, -7)
                column(Array(keys.dropFirst(split))).padding(.trailing, -7)
            } else {
                column(keys).frame(maxWidth: 220)
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func inlineReading(_ field: WidgetField, width: CGFloat) -> some View {
        let alert = field == .tires && item.tireAlert == true
        let label: String, value: String, unit: String
        switch field {
        case .tires:
            label = "胎压"
            let lowest = item.tireBars?.compactMap { Double($0) }.filter { $0.isFinite && $0 >= 0 }.min()
            value = alert ? "异常" : lowest.map { String(format: "%.2f", $0) } ?? "—"
            unit = alert ? "" : "bar"
        case .doors:
            label = "车门"
            value = doorStatus
            unit = ""
        case .temperature:
            label = "车温"
            value = (item.inside ?? "—").replacingOccurrences(of: ".0℃", with: "℃")
            unit = ""
        case .mileage:
            label = "里程"
            let distance = (item.odometer ?? "—").replacingOccurrences(of: " km", with: "")
            value = width < 79 ? distance.replacingOccurrences(of: ",", with: "") : distance
            unit = "km"
        }
        let size = max(8, min(small ? 10 : 12, inlineHeight * 0.65, width / 6.3))
        let warning = color("sentry")
        return HStack(spacing: 2) {
            if width >= 56 || alert {
                Text(label).font(.system(size: max(8, size * 0.84))).foregroundStyle(alert ? warning : muted)
            }
            Text(value).font(.system(size: size, weight: .semibold)).monospacedDigit().foregroundStyle(alert ? warning : ink)
            if !unit.isEmpty && (width >= 79 || width < 56) {
                Text(unit).font(.system(size: size * 0.85)).foregroundStyle(muted)
            }
        }
        .lineLimit(1).minimumScaleFactor(0.7).padding(.horizontal, 2)
        .frame(maxWidth: .infinity).frame(height: inlineHeight)
        .background(background, in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel((field == .tires && !alert ? "最低胎压" : label) + " " + value + " " + unit)
    }

    private func inlineRow(_ keys: [WidgetField]) -> some View {
        let count = CGFloat(max(1, keys.count))
        let width = (bodyWidth + 10 - 3 * (count - 1)) / count
        return HStack(spacing: 3) {
            ForEach(keys, id: \.self) { field in inlineReading(field, width: width) }
        }
        .padding(.horizontal, -5).padding(.top, 2)
    }

    private var vehicle: some View {
        VStack(spacing: 0) {
            // Zoom inside the overview, independent of the tappable action row.
            GeometryReader { area in
                VStack(spacing: 0) {
                    header.frame(height: compact ? 14 : 16)
                    if large && (item.canLocate == true || !fields.isEmpty) {
                        summary.frame(height: summaryHeight)
                        details.padding(.top, compact ? 2 : 4)
                    } else {
                        summary
                        if inlineRows == 2 {
                            inlineRow(Array(fields.prefix(2)))
                            inlineRow(Array(fields.dropFirst(2)))
                        } else if inlineRows == 1 {
                            inlineRow(fields)
                        }
                    }
                }
                .frame(width: area.size.width / upperScale, height: area.size.height / upperScale)
                .scaleEffect(upperScale, anchor: .topLeading)
            }
            .padding(.horizontal, layout.contentSide)
            .padding(.top, layout.top)
            .padding(.bottom, bottom)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background {
                if !systemStyled && large && item.canLocate == true { mapBackground(mapImage) }
            }
            .clipped()
            actions.padding(.horizontal, layout.side).layoutPriority(1)
        }
    }

    // Render both bands in one WidgetKit layer so a theme change applies to both.
    @ViewBuilder private var backdrop: some View {
        if !systemStyled && item.vehicleName?.isEmpty == false {
            VStack(spacing: 0) {
                color("overview")
                background.frame(height: barHeight)
            }
        } else {
            background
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
        if preview {
            // WidgetKit provides the container shape only inside a real widget.
            content.background { backdrop }
                .clipShape(RoundedRectangle(cornerRadius: min(large ? 29 : 26, height * 0.2), style: .continuous))
        } else {
            let widget = content.clipShape(ContainerRelativeShape())
                .widgetURL(URL(string: "com.leapmore.app://widget/action?action=open"))
            if #available(iOS 17.0, iOSApplicationExtension 17.0, *) {
                widget.containerBackground(for: .widget) { backdrop.clipShape(ContainerRelativeShape()) }
            } else { widget.background { backdrop.clipShape(ContainerRelativeShape()) } }
        }
    }
}

// WidgetCenter reports families but not dimensions. The timeline provider
// records only the last real logical size for each family, never preview data.
enum WidgetBounds {
    private static func key(_ family: WidgetSummaryStore.Size) -> String {
        "widget-display-size-" + family.rawValue
    }

    static func remember(_ size: CGSize, for family: WidgetSummaryStore.Size) {
        guard let defaults = LeapWidgetStorage.defaults, valid(size), measured(family) != size else { return }
        defaults.set([Double(size.width), Double(size.height)], forKey: key(family))
    }

    static func measured(_ family: WidgetSummaryStore.Size) -> CGSize? {
        guard let values = LeapWidgetStorage.defaults?.array(forKey: key(family)) as? [Double], values.count == 2 else { return nil }
        let size = CGSize(width: values[0], height: values[1])
        return valid(size) ? size : nil
    }

    static func valid(_ size: CGSize) -> Bool {
        (90...650).contains(size.width) && (90...650).contains(size.height)
    }
}

import SwiftUI
import WidgetKit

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
        if !context.isPreview { WidgetBounds.remember(context.displaySize, for: size) }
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

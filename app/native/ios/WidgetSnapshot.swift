import Foundation

struct WidgetTuning: Decodable {
    let upperScale: Double
    let upperRatio: Double
    let buttonScale: Double
    var fields: [String]? = nil
}

enum WidgetField: String, CaseIterable {
    case tires, doors, temperature, mileage
}

struct WidgetSnapshot: Decodable {
    var vehicleName: String? = nil
    var cacheIdentity: String? = nil
    var vehicleArt: String? = nil
    var upperScale: Double? = nil
    var layouts: [String: WidgetTuning]? = nil
    var reportTime: String? = nil
    var tireBars: [String]? = nil
    var tireAlert: Bool? = nil
    var soc: String? = nil
    var range: String? = nil
    var rangeLabel: String? = nil
    var electricRange: String? = nil
    var fuelRange: String? = nil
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
    var canLocate: Bool? = nil
    var mapImage: String? = nil
    var mapSource: String? = nil
    var mapAutoScheme: String? = nil
    var canLock: Bool? = nil
    var canControl: Bool? = nil
    var canTrunk: Bool? = nil
    var canFind: Bool? = nil
    var directTarget: String? = nil
    var directActions: [String: String]? = nil
    var directFeedback: String? = nil

    func usesDarkPalette(systemDark: Bool) -> Bool {
        switch colorScheme {
        case "dark": return true
        case "light": return false
        default: return systemDark
        }
    }

    func mapNeedsBlending(dark: Bool) -> Bool {
        mapAutoScheme == (dark ? "light" : "dark")
    }

    func visibleFields(size: String) -> [WidgetField] {
        let selected = layouts?[size]?.fields?.compactMap(WidgetField.init(rawValue:))
            ?? (size == "large" ? WidgetField.allCases : [])
        var seen: Set<WidgetField> = []
        return selected.filter { field in
            if field == .mileage && odometer?.isEmpty != false { return false }
            if field == .tires && tireBars?.count != 4 { return false }
            return seen.insert(field).inserted
        }
    }
}

enum WidgetReadIssue: String {
    case unavailable, empty, unreadable, partial

    var notice: String {
        switch self {
        case .unavailable: return "无法访问共享存储，解锁后打开 App 检查同步"
        case .empty: return "打开应用同步车况"
        case .unreadable, .partial: return "请在应用内重新同步"
        }
    }
}

// Display-only fallback. The original timestamp travels with each field, so
// retries, new locations and control feedback never prolong its lifetime.
struct WidgetEnergyCache: Codable {
    struct Field: Codable {
        let text: String
        let at: Date
        func valid(at date: Date) -> Bool { (0...900).contains(date.timeIntervalSince(at)) }
    }
    var range: Field?
    var soc: Field?

    init?(previous: WidgetSummaryStore.Record?, replacing next: WidgetSnapshot, now: Date) {
        guard let previous, let id = next.cacheIdentity, !id.isEmpty,
              let old = try? JSONDecoder().decode(WidgetSnapshot.self, from: previous.data),
              old.cacheIdentity == id else { return nil }
        func retained(_ incoming: String?, _ last: String?, _ cached: Field?) -> Field? {
            guard WidgetSnapshot.missing(incoming) else { return nil }
            let field = last.flatMap { WidgetSnapshot.missing($0) ? nil : Field(text: $0, at: previous.at) } ?? cached
            return field?.valid(at: now) == true ? field : nil
        }
        if old.rangeLabel == next.rangeLabel || next.rangeLabel == "剩余续航" {
            range = retained(next.range, old.range, previous.cache?.range)
        }
        soc = retained(next.soc, old.soc, previous.cache?.soc)
        if range == nil && soc == nil { return nil }
    }
}

extension WidgetSnapshot {
    static func missing(_ text: String?) -> Bool {
        guard let text else { return true }
        return text.isEmpty || text.hasPrefix("—")
    }
}

struct WidgetReading {
    let value: WidgetSnapshot
    let at: Date?
    let data: Data?
    let issue: WidgetReadIssue?
    var cache: WidgetEnergyCache?

    func display(at date: Date) -> WidgetSnapshot {
        var shown = value
        if let range = cache?.range, range.valid(at: date), WidgetSnapshot.missing(shown.range) {
            shown.range = range.text
        }
        if let soc = cache?.soc, soc.valid(at: date), WidgetSnapshot.missing(shown.soc) {
            shown.soc = soc.text
        }
        return shown
    }

    static func missing(_ issue: WidgetReadIssue) -> Self {
        Self(value: WidgetSnapshot(), at: nil, data: nil, issue: issue)
    }

    static func decode(_ data: Data, at: Date?, allowActions: Bool = true) -> Self {
        if allowActions, let value = try? JSONDecoder().decode(WidgetSnapshot.self, from: data),
           let name = value.vehicleName, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return Self(value: value, at: at, data: data, issue: nil)
        }
        // Older builds can have a different type in an optional field. Keep only
        // display strings. A partial payload must not be usable as a command.
        guard let fields = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let name = fields["vehicleName"] as? String, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return .missing(.unreadable)
        }
        let safe = WidgetSnapshot(vehicleName: name, soc: fields["soc"] as? String, range: fields["range"] as? String,
                                  rangeLabel: fields["rangeLabel"] as? String, fuel: fields["fuel"] as? String,
                                  state: "缓存车况", charging: fields["charging"] as? String, power: fields["power"] as? String,
                                  inside: fields["inside"] as? String, locked: fields["locked"] as? String,
                                  odometer: fields["odometer"] as? String)
        return Self(value: safe, at: nil, data: nil, issue: .partial)
    }

    func isFresh(at date: Date) -> Bool {
        guard let at, issue == nil else { return false }
        return (0...900).contains(date.timeIntervalSince(at))
    }
}

/// The app owns the primary file. The extension may only publish a result for
/// that exact version. Writing a late action result can never resurrect a car.
struct WidgetSummaryStore {
    struct Record: Codable {
        let at: Date
        let data: Data
        var cache: WidgetEnergyCache?
    }

    let container: URL
    let defaults: UserDefaults
    private var file: URL { container.appendingPathComponent("LeapMoreVehicle-v1.plist") }
    private let feedbackKey = "widget-result-v2"
    private let readKey = "widget-timeline-read-at"

    private func primary() throws -> Record? {
        do {
            let bytes = try Data(contentsOf: file)
            return try PropertyListDecoder().decode(Record.self, from: bytes)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            // Previous releases used two defaults keys. Migrate only on a new
            // app publication. Never fall back on a locked or corrupt file.
            guard let data = defaults.data(forKey: "vehicle-summary") else { return nil }
            return Record(at: defaults.object(forKey: "vehicle-summary-at") as? Date ?? .distantPast, data: data)
        }
    }

    func read() -> WidgetReading {
        do {
            guard let record = try primary() else { return .missing(.empty) }
            var original = WidgetReading.decode(record.data, at: record.at)
            if original.issue == nil { original.cache = record.cache }
            guard original.issue == nil, let result = defaults.data(forKey: feedbackKey),
                  let feedback = try? PropertyListDecoder().decode(Record.self, from: result),
                  feedback.at == record.at else { return original }
            let updated = WidgetReading.decode(feedback.data, at: feedback.at)
            guard updated.issue == nil, updated.value.directTarget == original.value.directTarget,
                  updated.value.vehicleName == original.value.vehicleName else {
                return WidgetReading.decode(record.data, at: record.at, allowActions: false)
            }
            // Feedback can arrive after the user resizes the card. It owns
            // command state, while the primary snapshot owns presentation.
            var shown = updated.value
            shown.upperScale = original.value.upperScale
            shown.layouts = original.value.layouts
            shown.colorScheme = original.value.colorScheme
            shown.mapImage = original.value.mapImage
            shown.mapSource = original.value.mapSource
            shown.mapAutoScheme = original.value.mapAutoScheme
            return WidgetReading(value: shown, at: updated.at, data: updated.data, issue: nil, cache: original.cache)
        } catch { return .missing(.unreadable) }
    }

    // Compare the entire payload, including reportPeriod and identity fields
    // that the display-only WidgetSnapshot decoder intentionally ignores.
    private func sameReport(_ previous: Data, _ incoming: Data) -> Bool {
        guard var old = try? JSONSerialization.jsonObject(with: previous) as? [String: Any],
              var new = try? JSONSerialization.jsonObject(with: incoming) as? [String: Any] else { return false }
        for key in ["upperScale", "layouts", "colorScheme", "mapImage", "mapSource", "mapAutoScheme"] {
            old.removeValue(forKey: key)
            new.removeValue(forKey: key)
        }
        return (old as NSDictionary).isEqual(to: new)
    }

    @discardableResult
    func publish(_ data: Data, at now: Date = .now) throws -> Date {
        let incoming = WidgetReading.decode(data, at: now)
        guard incoming.issue == nil else { throw CocoaError(.fileWriteInapplicableStringEncoding) }
        // Reloading the app or retrying a failed reload is not a new reading.
        let previous = try? primary()
        if let previous, previous.data == data, previous.at <= now,
           FileManager.default.fileExists(atPath: file.path) { return previous.at }
        let record: Record
        let appearanceOnly: Bool
        if let previous, sameReport(previous.data, data) {
            // A visual edit must never extend the 15-minute authorization
            // window or roll the last confirmed control state back.
            record = Record(at: previous.at, data: data, cache: previous.cache)
            appearanceOnly = true
        } else {
            record = Record(at: now, data: data, cache: WidgetEnergyCache(previous: previous, replacing: incoming.value, now: now))
            appearanceOnly = false
        }
        let encoded = try PropertyListEncoder().encode(record)
        try encoded.write(to: file, options: .atomic)
        var url = file
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
        removeLegacy()
        if !appearanceOnly { defaults.removeObject(forKey: feedbackKey) }
        return record.at
    }

    func saveFeedback(_ data: Data, at: Date) {
        guard let current = try? primary(), current.at == at,
              WidgetReading.decode(data, at: at).issue == nil,
              let encoded = try? PropertyListEncoder().encode(Record(at: at, data: data)) else { return }
        defaults.set(encoded, forKey: feedbackKey)
    }

    // Size-specific acknowledgements let the app distinguish one delayed
    // timeline from an installation where no widget can read the container.
    enum Size: String, CaseIterable { case small, medium, large }
    func markRead(_ reading: WidgetReading, size: Size? = nil) {
        if let size, reading.issue == nil, let at = reading.at, !wasRead(at, size: size) {
            defaults.set(at, forKey: readKey + "-" + size.rawValue)
        }
        if reading.issue == nil, let at = reading.at, !wasRead(at) {
            defaults.set(at, forKey: readKey)
        }
    }

    func wasRead(_ at: Date, size: Size? = nil) -> Bool {
        let key = size.map { readKey + "-" + $0.rawValue } ?? readKey
        return defaults.object(forKey: key) as? Date == at
    }

    private func removeLegacy() {
        for key in ["vehicle-summary", "vehicle-summary-at", "widget-result", "widget-result-at"] {
            defaults.removeObject(forKey: key)
        }
    }

    func clear() throws {
        removeLegacy()
        defaults.removeObject(forKey: feedbackKey)
        defaults.removeObject(forKey: readKey)
        for size in Size.allCases { defaults.removeObject(forKey: readKey + "-" + size.rawValue) }
        do { try FileManager.default.removeItem(at: file) }
        catch let error as CocoaError where error.code == .fileNoSuchFile { }
    }
}

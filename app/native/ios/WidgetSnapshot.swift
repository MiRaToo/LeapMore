import Foundation

struct WidgetSnapshot: Decodable {
    var vehicleName: String? = nil
    var vehicleArt: String? = nil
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
    var canLock: Bool? = nil
    var canControl: Bool? = nil
    var canTrunk: Bool? = nil
    var canFind: Bool? = nil
    var directTarget: String? = nil
    var directActions: [String: String]? = nil
    var directFeedback: String? = nil
}

enum WidgetReadIssue: String {
    case unavailable, empty, unreadable, partial

    var notice: String {
        switch self {
        case .unavailable: return "请检查小组件共享权限"
        case .empty: return "打开应用同步车况"
        case .unreadable, .partial: return "请在应用内重新同步"
        }
    }
}

struct WidgetReading {
    let value: WidgetSnapshot
    let at: Date?
    let data: Data?
    let issue: WidgetReadIssue?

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
            let original = WidgetReading.decode(record.data, at: record.at)
            guard original.issue == nil, let result = defaults.data(forKey: feedbackKey),
                  let feedback = try? PropertyListDecoder().decode(Record.self, from: result),
                  feedback.at == record.at else { return original }
            let updated = WidgetReading.decode(feedback.data, at: feedback.at)
            guard updated.issue == nil, updated.value.directTarget == original.value.directTarget,
                  updated.value.vehicleName == original.value.vehicleName else {
                return WidgetReading.decode(record.data, at: record.at, allowActions: false)
            }
            return updated
        } catch { return .missing(.unreadable) }
    }

    @discardableResult
    func publish(_ data: Data, at now: Date = .now) throws -> Date {
        guard WidgetReading.decode(data, at: now).issue == nil else { throw CocoaError(.fileWriteInapplicableStringEncoding) }
        // Reloading the app or retrying a failed reload is not a new reading.
        let previous = try? primary()
        if let previous, previous.data == data, previous.at <= now,
           FileManager.default.fileExists(atPath: file.path) { return previous.at }
        let record = Record(at: now, data: data)
        let encoded = try PropertyListEncoder().encode(record)
        try encoded.write(to: file, options: .atomic)
        var url = file
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
        removeLegacy()
        defaults.removeObject(forKey: feedbackKey)
        return record.at
    }

    func saveFeedback(_ data: Data, at: Date) {
        guard let current = try? primary(), current.at == at,
              WidgetReading.decode(data, at: at).issue == nil,
              let encoded = try? PropertyListEncoder().encode(Record(at: at, data: data)) else { return }
        defaults.set(encoded, forKey: feedbackKey)
    }

    func markRead(_ reading: WidgetReading) {
        if reading.issue == nil, let at = reading.at, !wasRead(at) {
            defaults.set(at, forKey: readKey)
        }
    }

    func wasRead(_ at: Date) -> Bool { defaults.object(forKey: readKey) as? Date == at }

    private func removeLegacy() {
        for key in ["vehicle-summary", "vehicle-summary-at", "widget-result", "widget-result-at"] {
            defaults.removeObject(forKey: key)
        }
    }

    func clear() throws {
        removeLegacy()
        defaults.removeObject(forKey: feedbackKey)
        defaults.removeObject(forKey: readKey)
        do { try FileManager.default.removeItem(at: file) }
        catch let error as CocoaError where error.code == .fileNoSuchFile { }
    }
}

import CryptoKit
import Foundation

// The connection manager owns one link at a time on the main queue. Keep automatic
// retries separate so they can't overwrite a user's last manual selection.
final class VehicleKeyTrace {
    private static let key = "vehicleKeyDiagnostics.v1"
    private let scope: Data
    private let defaults: UserDefaults
    private let started = ProcessInfo.processInfo.systemUptime
    private let at = Int64(Date().timeIntervalSince1970 * 1000)
    private let automatic: Bool
    private let history: [[String: Any]]
    private var events: [[String: Any]] = []

    private static func scope(_ account: String, _ vin: String) -> Data {
        Data(SHA256.hash(data: Data((account + ":" + vin).utf8)))
    }

    static func runs(account: String, vin: String, defaults: UserDefaults = .standard) -> [[String: Any]] {
        guard let saved = defaults.dictionary(forKey: key),
              saved["scope"] as? Data == scope(account, vin) else { return [] }
        return saved["runs"] as? [[String: Any]] ?? []
    }

    static func clear(defaults: UserDefaults = .standard) { defaults.removeObject(forKey: key) }

    init(account: String, vin: String, automatic: Bool, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        self.automatic = automatic
        scope = Self.scope(account, vin)
        let runs = Self.runs(account: account, vin: vin, defaults: defaults)
        // Keep three attempts of each kind, including the one being started.
        var remaining = 2
        history = runs.filter { run in
            if run["automatic"] as? Bool != automatic { return true }
            remaining -= 1
            return remaining >= 0
        }
    }

    // Only compile-time labels and numbers. Never record peripheral identifiers,
    // advertisements, raw errors, credentials or the contents of a frame.
    func note(_ label: StaticString, value: Int? = nil, error: Error? = nil) {
        var event: [String: Any] = [
            "step": String(describing: label),
            "ms": Int((ProcessInfo.processInfo.systemUptime - started) * 1000)
        ]
        if let value { event["value"] = value }
        if let error { event["code"] = (error as NSError).code }
        if events.count >= 32 { events.remove(at: 16) }
        events.append(event)
        let run: [String: Any] = ["at": at, "automatic": automatic, "events": events]
        defaults.set(["scope": scope, "runs": [run] + history], forKey: Self.key)
    }
}

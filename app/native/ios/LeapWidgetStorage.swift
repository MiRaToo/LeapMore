import Foundation

enum LeapWidgetStorage {
    private static func resolveGroup() -> String? {
        let original = "group.com.leapmore.app"
        var candidates = [original]
        // SideStore appends the signing team's ID to both the app ID and the App Group.
        // Read the containing app's ID in the extension too. Re-signers may rename the extension independently.
        let bundle = Bundle.main.bundleURL
        let app = bundle.pathExtension == "appex" ? Bundle(url: bundle.deletingLastPathComponent().deletingLastPathComponent()) : Bundle.main
        if let id = app?.bundleIdentifier, "group." + id != original {
            candidates.append("group." + id)
        }
        guard let group = candidates.first(where: {
            FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) != nil
        }) else { return nil }
        return group
    }
    // Protected data and the shared container can be unavailable on first
    // access. Never turn a transient failure into a process-long nil.
    private static let initialGroup = resolveGroup()
    static var group: String? { initialGroup ?? resolveGroup() }
    static var defaults: UserDefaults? { group.flatMap(UserDefaults.init(suiteName:)) }
    static var summaries: WidgetSummaryStore? {
        guard let group, let defaults = UserDefaults(suiteName: group),
              let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
        return WidgetSummaryStore(container: url, defaults: defaults)
    }
}

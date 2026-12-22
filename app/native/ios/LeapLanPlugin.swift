import Capacitor
import Foundation

/// Forward only encrypted packets. Never share HA cookies, HTTP credentials,
/// redirects or cached replies with the general-purpose HTTP client.
@objc(LeapLanPlugin)
final class LeapLanPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapLanPlugin"
    let jsName = "LeapLan"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "post", returnType: CAPPluginReturnPromise)]

    @objc func post(_ call: CAPPluginCall) {
        let timeout = call.getInt("timeoutMs") ?? 30_000
        guard (1...120_000).contains(timeout),
              let base = call.getString("base"), BackendTransport.isLANBase(base),
              let body = call.getString("body"), body.utf8.count <= 160 * 1024 else {
            call.reject("invalid_format")
            return
        }
        BackendTransport.lanPost(base, body: Data(body.utf8), timeout: Double(timeout) / 1000, limit: 17 * 1024 * 1024) { data in
            guard let data, let text = String(data: data, encoding: .utf8) else {
                call.reject("unavailable")
                return
            }
            call.resolve(["data": text])
        }
    }
}

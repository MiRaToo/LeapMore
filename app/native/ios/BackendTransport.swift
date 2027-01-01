import Foundation
import CryptoKit

/// Shared by the recorder and the App Intent extension. The worker never receives bearer tokens.
enum BackendTransport {
    private static let serverAuthHeader = "X-LeapMore-Authorization"
    private typealias Object = [String: Any]
    private static func studioOrigin(_ connection: Object?) -> Bool {
        guard let base = connection?["url"] as? String else { return false }
        return base.range(of: #"\Ahttps://studio-[a-z0-9](?:[a-z0-9-]{0,54}[a-z0-9])?\.api-inference\.modelscope\.net\z"#,
                          options: .regularExpression) != nil
    }
    struct Failure: LocalizedError {
        let code: String
        init(_ value: String = "unavailable") { code = value }
        var errorDescription: String? { code }
    }
    private static let keys: Set<String> = [
        "vehicleId", "updatedAt", "reportedAt", "recordingFallbackAt", "freshness", "soc",
        "rangeKm", "fuelPercent", "fuelRangeKm", "rangeReadings", "locked", "sentry",
        "trunkOpen", "windowOpen", "windowPercent", "sunshadeOpen", "sunshadePercent", "insideTempC",
        "outsideTempC", "tirePressureKpa", "charging", "climateOn", "climateTempC", "climateFan",
        "climateMode", "seatHeat", "seatVent", "foldedSeats", "seatLevels", "fridges",
        "steeringHeat", "mirrorHeat", "stationaryGear", "gear", "ready", "isDriving",
        "parked", "odometer", "speedKmh", "chargingPowerKw", "batteryMinTempC", "batteryHeating",
        "chargeType", "chargeStatusCode", "chargeConnectorLocked", "remainingChargeMinutes", "healthCharging", "latitude",
        "longitude", "receivedAt"
    ]
    private static let allowed: Set<String> = ["vehicles", "state", "control/submit", "control/status"]
    private static let errors: Set<String> = [
        "unauthorized", "upstream_auth", "forbidden", "history_only", "vehicle_unavailable", "stale_state", "pin_rejected", "pin_unset", "pin_locked",
        "rate_limited", "invalid_format", "unsupported", "delivery_unknown", "conflict", "expired",
        "bluetooth_address", "bluetooth_not_sent", "activation_invalid", "binding_mismatch"
    ]
    private static func json(_ raw: String?) -> Object? {
        guard let raw else { return nil }
        return try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? Object
    }
    private static func flag(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber else { return false }
        return CFGetTypeID(number) == CFBooleanGetTypeID() && number.boolValue
    }

    // Validate the original spelling before URL parsing can normalize a short,
    // octal, escaped or otherwise ambiguous IPv4 address.
    static func isLANBase(_ base: String) -> Bool {
        guard base.hasPrefix("http://"), base.utf8.count <= 266 else { return false }
        if base.hasPrefix("http://[") {
            guard let end = base.firstIndex(of: "]") else { return false }
            let suffix = base[base.index(after: end)...]
            if !suffix.isEmpty {
                guard suffix.first == ":", let port = UInt16(suffix.dropFirst()), port > 0,
                      String(port) == suffix.dropFirst() else { return false }
            }
            let literal = String(base[..<end].dropFirst(8))
            var address = in6_addr()
            guard literal.range(of: #"\A[0-9a-f:]{2,39}\z"#, options: .regularExpression) != nil,
                  inet_pton(AF_INET6, literal, &address) == 1 else { return false }
            return withUnsafeBytes(of: address) { bytes in
                bytes[0] != 0xff && bytes.contains { $0 != 0 } &&
                    !(bytes.prefix(10).allSatisfy { $0 == 0 } && bytes[10] == 255 && bytes[11] == 255)
            }
        }
        let parts = base.dropFirst(7).split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 1 || parts.count == 2 else { return false }
        if parts.count == 2 {
            guard let port = UInt16(parts[1]), port > 0, String(port) == parts[1] else { return false }
        }
        guard parts[0].utf8.count <= 253 else { return false }
        let octets = parts[0].split(separator: ".", omittingEmptySubsequences: false)
        if let initial = octets.last?.utf8.first, (97...122).contains(initial) {
            return octets.allSatisfy { label in
                label.range(of: #"\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z"#, options: .regularExpression) != nil
            }
        }
        guard octets.count == 4, octets.allSatisfy({ part in
            guard let value = UInt8(part) else { return false }
            return String(value) == part
        }) else { return false }
        guard let first = UInt8(octets[0]) else { return false }
        return (1...223).contains(first)
    }

    private struct LAN {
        let id: String
        let iv: String
        let key: SymmetricKey
        let body: Data

        static func validToken(_ token: String) -> Bool {
            token.range(of: #"\Almd1\.[a-f0-9]{32}\.[a-f0-9]{64}\z"#, options: .regularExpression) != nil
        }

        init(token: String, operation: String, params: Object) throws {
            guard Self.validToken(token) else { throw Failure() }
            id = String(token.dropFirst(5).prefix(32))
            var hex = token.suffix(64)
            var raw = Data()
            while !hex.isEmpty {
                guard let byte = UInt8(hex.prefix(2), radix: 16) else { throw Failure() }
                raw.append(byte)
                hex = hex.dropFirst(2)
            }
            key = SymmetricKey(data: raw)
            let plain: Object = ["ts": Int64(Date().timeIntervalSince1970 * 1000), "op": operation, "params": params]
            let box = try AES.GCM.seal(JSONSerialization.data(withJSONObject: plain), using: key,
                                       authenticating: Data(("LeapMore/lan/v1/request/" + id).utf8))
            iv = Data(box.nonce).base64EncodedString()
            body = try JSONSerialization.data(withJSONObject: ["id": id, "iv": iv,
                "data": (box.ciphertext + box.tag).base64EncodedString()], options: .withoutEscapingSlashes)
        }

        func open(_ packet: Object) throws -> Object {
            guard packet.count == 2, let ivText = packet["iv"] as? String, ivText != iv,
                  let nonce = Data(base64Encoded: ivText), nonce.count == 12, nonce.base64EncodedString() == ivText,
                  let text = packet["data"] as? String, let data = Data(base64Encoded: text),
                  data.count > 16, data.base64EncodedString() == text else { throw Failure() }
            let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: nonce),
                                            ciphertext: data.dropLast(16), tag: data.suffix(16))
            let aad = Data(("LeapMore/lan/v1/response/" + id + "/" + iv).utf8)
            let plain = try AES.GCM.open(box, using: key, authenticating: aad)
            guard let result = try JSONSerialization.jsonObject(with: plain) as? Object, result.count == 1,
                  result["result"] != nil || (result["error"] as? Object)?["code"] is String else { throw Failure() }
            return result
        }
    }

    // Shared by the App, recorder and intent extension. Failures before a
    // verified GCM reply are transport failures, never credential failures.
    private final class LANReply: NSObject, URLSessionDataDelegate, @unchecked Sendable {
        let limit: Int
        let finish: (Data?) -> Void
        private var payload = Data()
        private var accepted = false

        init(limit: Int, finish: @escaping (Data?) -> Void) {
            self.limit = limit
            self.finish = finish
        }
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
        func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
            accepted = (response as? HTTPURLResponse)?.statusCode == 200 && response.expectedContentLength <= Int64(limit)
            completionHandler(accepted ? .allow : .cancel)
        }
        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            guard accepted, payload.count + data.count <= limit else {
                accepted = false
                dataTask.cancel()
                return
            }
            payload.append(data)
        }
        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            finish(accepted && error == nil && !payload.isEmpty ? payload : nil)
        }
    }

    @discardableResult
    static func lanPost(_ base: String, body: Data, timeout: TimeInterval, limit: Int,
                        completion: @escaping (Data?) -> Void) -> URLSession? {
        guard isLANBase(base), let url = URL(string: base + "/api/leapmotor/lan/v1"),
              timeout > 0, timeout <= 120, body.count <= 160 * 1024,
              let packet = try? JSONSerialization.jsonObject(with: body) as? [String: String],
              packet.count == 3, let id = packet["id"], id.utf8.count == 32,
              id.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              let iv = packet["iv"], let nonce = Data(base64Encoded: iv), nonce.count == 12, nonce.base64EncodedString() == iv,
              let text = packet["data"], let cipher = Data(base64Encoded: text), cipher.count > 16,
              text == cipher.base64EncodedString(),
              let encoded = try? JSONSerialization.data(withJSONObject: packet, options: .withoutEscapingSlashes)
            else { completion(nil); return nil }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.httpBody = encoded
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForResource = timeout
        let session = URLSession(configuration: config, delegate: LANReply(limit: limit, finish: completion), delegateQueue: nil)
        session.dataTask(with: request).resume()
        session.finishTasksAndInvalidate()
        return session
    }

    private struct Target {
        let account: String
        let device: String?
        let vehicle: String
        let vin: String

        func car(_ rows: [Object]) throws -> Object {
            let selected = rows.filter { $0["id"] as? String == vehicle }
            guard selected.count == 1, let car = selected.first, car["vin"] as? String == vin else { throw Failure("vehicle_unavailable") }
            if let shared = car["shared"], CFGetTypeID(shared as CFTypeRef) != CFBooleanGetTypeID() { throw Failure("forbidden") }
            if let expiry = car["shareExpiresAt"], CFGetTypeID(expiry as CFTypeRef) != CFNumberGetTypeID() { throw Failure("forbidden") }
            if flag(car["shared"]) {
                guard let expiry = car["shareExpiresAt"] as? NSNumber, expiry.doubleValue.rounded() == expiry.doubleValue,
                      expiry.doubleValue <= 9_007_199_254_740_991,
                      expiry.doubleValue == 0 || expiry.doubleValue > Date().timeIntervalSince1970 * 1000 else { throw Failure("forbidden") }
            }
            return car
        }
        func session() throws -> Object {
            guard !vehicle.isEmpty, !vin.isEmpty else { throw Failure("unauthorized") }
            return try Self.pairedSession(account: account, device: device)
        }
        static func pairedSession(account: String, device: String?) throws -> Object {
            guard account.hasPrefix("backend:"),
                  let connection = json(DirectQuickVault.read("leapmore-backend")),
                  connection["accountScope"] as? String == account,
                  let deviceId = connection["deviceId"] as? String, !deviceId.isEmpty,
                  device == nil || device == deviceId,
                  let instance = connection["instanceId"] as? String,
                  account == "backend:" + instance.replacingOccurrences(of: ":", with: "%3A") + ":" +
                    deviceId.replacingOccurrences(of: ":", with: "%3A"),
                  let token = connection["token"] as? String, token.count >= 24,
                  let server = connection["url"] as? String,
                  ["server", "ha"].contains(connection["kind"] as? String ?? "") else { throw Failure("unauthorized") }
            if connection["kind"] as? String == "server" {
                guard connection["authHeader"] == nil || connection["authHeader"] as? String == serverAuthHeader,
                      token.range(of: #"\A[a-zA-Z0-9._~-]{24,512}\z"#, options: .regularExpression) != nil
                    else { throw Failure("unauthorized") }
            }
            if connection["studioToken"] != nil || studioOrigin(connection) {
                guard studioOrigin(connection), connection["kind"] as? String == "server", connection["lan"] == nil,
                      connection["authHeader"] as? String == serverAuthHeader, let access = connection["studioToken"] as? String,
                      access != token,
                      access.range(of: #"\Ams-[A-Za-z0-9._~-]{10,512}\z"#, options: .regularExpression) != nil
                    else { throw Failure("studio_auth") }
            }
            if flag(connection["lan"]) {
                guard connection["kind"] as? String == "ha", isLANBase(server), LAN.validToken(token)
                    else { throw Failure("unauthorized") }
            } else {
                guard connection["lan"] == nil, !["lmd1.", "lmi1."].contains(token.prefix(5).lowercased()),
                      let url = URLComponents(string: server), url.scheme == "https", url.host != nil,
                      url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
                      !server.contains("\\") else { throw Failure("unauthorized") }
            }
            return connection
        }
        func permission(_ grant: String) -> Bool {
            guard let connection = try? session(), let cars = connection["vehicles"] as? [Object],
                  let row = try? car(cars), let grants = row["grants"] as? Object else { return false }
            return flag(grants[grant])
        }
    }

    // For a local, read-only presence check. Never grant a command or export
    // the VIN through the plugin. An unrelated or stale pairing cannot look up a key.
    static func diagnosticVehicleVIN(account: String, vehicle: String) -> String? {
        guard !vehicle.isEmpty, let connection = try? Target.pairedSession(account: account, device: nil),
              let rows = connection["vehicles"] as? [Object],
              let row = rows.first(where: { $0["id"] as? String == vehicle }),
              let vin = row["vin"] as? String, vin.range(of: #"^[A-HJ-NPR-Z0-9]{17}$"#, options: .regularExpression) != nil,
              rows.filter({ ($0["vin"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() == vin }).count == 1,
              let car = try? Target(account: account, device: nil, vehicle: vehicle, vin: vin).car(rows),
              let access = car["backendAccess"] as? Object, let records = access["historyOnly"] as? NSNumber,
              CFGetTypeID(records) == CFBooleanGetTypeID(), !records.boolValue,
              let shared = car["shared"] as? NSNumber, CFGetTypeID(shared) == CFBooleanGetTypeID(),
              let owner = car["boundOwner"] as? NSNumber, CFGetTypeID(owner) == CFBooleanGetTypeID(),
              owner.boolValue != shared.boolValue else { return nil }
        return vin
    }

    static func authorized(account: String, device: String?, vehicle: String, vin: String) -> Bool {
        Target(account: account, device: device, vehicle: vehicle, vin: vin).permission("mileage")
    }
    static func locationAllowed(account: String, device: String?, vehicle: String, vin: String) -> Bool {
        Target(account: account, device: device, vehicle: vehicle, vin: vin).permission("location")
    }
    static func controlAllowed(account: String, vehicle: String, vin: String) -> Bool {
        Target(account: account, device: nil, vehicle: vehicle, vin: vin).permission("control")
    }

    private final class Reply: @unchecked Sendable { var data: Data?; var status = 0 }
    private static func post(_ url: URL, _ body: Data, bearer: String?, deadline: TimeInterval,
                             connection: Object? = nil, maximum: TimeInterval = 12) throws -> Object {
        let serverHeader = connection?["kind"] as? String == "server" && connection?["authHeader"] as? String == serverAuthHeader
        let studio = serverHeader && studioOrigin(connection)
        let seconds = min(maximum, deadline - ProcessInfo.processInfo.systemUptime)
        guard seconds > 0, !Thread.isMainThread else { throw Failure() }
        var request = URLRequest(url: url, timeoutInterval: seconds)
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let bearer {
            request.setValue("Bearer " + bearer, forHTTPHeaderField: serverHeader ? serverAuthHeader : "Authorization")
            if studio, let access = connection?["studioToken"] as? String {
                request.setValue("Bearer " + access, forHTTPHeaderField: "Authorization")
            }
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        } else { request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type") }
        let config = URLSessionConfiguration.ephemeral
        if serverHeader {
            request.httpShouldHandleCookies = false
            config.httpCookieStorage = nil
            config.urlCredentialStorage = nil
        }
        config.httpShouldSetCookies = false
        config.urlCache = nil
        let session = URLSession(configuration: config, delegate: QuickTransport(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let done = DispatchSemaphore(value: 0), reply = Reply()
        session.dataTask(with: request) { data, response, _ in
            defer { done.signal() }
            reply.status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if let data, data.count <= 2_000_000 { reply.data = data }
        }.resume()
        guard done.wait(timeout: .now() + seconds) == .success else { throw Failure() }
        let response = reply.data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? Object }
        if (300..<400).contains(reply.status) { throw Failure() }
        if studio {
            let code = (response?["error"] as? Object)?["code"] as? String ?? ""
            if [401, 403].contains(reply.status), !["unauthorized", "forbidden", "history_only"].contains(code) {
                throw Failure("studio_auth")
            }
            if (200..<300).contains(reply.status) {
                guard let response else { throw Failure("invalid_response") }
                if response["error"] != nil {
                    guard !code.isEmpty, response["result"] == nil else { throw Failure("invalid_response") }
                } else if response["result"] == nil || response["result"] is NSNull {
                    throw Failure("invalid_response")
                }
            }
        }
        try checkError(response)
        guard (200..<300).contains(reply.status), let response else {
            throw Failure(reply.status == 401 ? "unauthorized" : "unavailable")
        }
        return response
    }

    private static func checkError(_ response: Object?) throws {
        if let error = response?["error"] as? Object, let code = error["code"] as? String {
            if code == "delivery_unknown", error["reason"] as? String == "bluetooth_signature" {
                throw Failure("bluetooth_signature")
            }
            throw Failure(errors.contains(code) ? code : "unavailable")
        }
    }

    private static func haAccess(_ server: String, deadline: TimeInterval) throws -> String {
        guard let original = DirectQuickVault.read("ha-credential"), var auth = json(original),
              auth["origin"] as? String == server, let access = auth["access"] as? String,
              !access.isEmpty else { throw Failure("unauthorized") }
        guard let expires = auth["expiresAt"] as? NSNumber,
              expires.doubleValue < Date().timeIntervalSince1970 * 1000 + 15000 else { return access }
        guard let refresh = auth["refresh"] as? String, let client = auth["client"] as? String,
              let url = URL(string: server + "/auth/token") else { throw Failure("unauthorized") }
        let safe = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        guard let token = refresh.addingPercentEncoding(withAllowedCharacters: safe),
              let id = client.addingPercentEncoding(withAllowedCharacters: safe) else { throw Failure("unauthorized") }
        let data = Data(("grant_type=refresh_token&refresh_token=" + token + "&client_id=" + id).utf8)
        let reply = try post(url, data, bearer: nil, deadline: deadline)
        guard let value = reply["access_token"] as? String, !value.isEmpty,
              let ttl = reply["expires_in"] as? NSNumber, ttl.doubleValue > 0 else { throw Failure("unauthorized") }
        auth["access"] = value
        auth["expiresAt"] = (Date().timeIntervalSince1970 + ttl.doubleValue) * 1000
        if let newer = reply["refresh_token"] as? String { auth["refresh"] = newer }
        guard DirectQuickVault.replaceSession(original, DirectQuickRuntime.json(auth), key: "ha-credential")
            else { throw Failure("unauthorized") }
        return value
    }

    static func phoneSession(account: String) throws -> [String: Any] {
        try Target.pairedSession(account: account, device: nil)
    }

    enum PhoneOperation {
        case status
        case renew(request: String, grant: String)
        case complete([String: Any])
    }

    // Fixed native-only routes. In particular, an automatic request can only
    // continue a prior grant. The quick-action allowlist remains unchanged.
    static func phone(_ operation: PhoneOperation, scope: String, vehicle: String, vin: String) throws -> [String: Any] {
        let target = Target(account: scope, device: nil, vehicle: vehicle, vin: vin)
        guard target.permission("control"), !Thread.isMainThread else { throw Failure("forbidden") }
        let route: String
        var body: Object = ["vehicle_ref": vehicle]
        switch operation {
        case .status: route = "bluetooth/status"
        case .renew(let request, let grant):
            route = "bluetooth/authorize"
            body["purpose"] = "continue"
            body["request_id"] = request
            body["grant_id"] = grant
        case .complete(let proof):
            route = "bluetooth/complete"
            body = proof
        }
        if route != "bluetooth/complete", let rows = try target.session()["vehicles"] as? [Object],
           let access = try target.car(rows)["backendAccess"] as? Object, access["keyValidity"] as? String == "vehicle-v1" {
            body["validity"] = "vehicle-v1"
        }
        let deadline = ProcessInfo.processInfo.systemUptime + (route == "bluetooth/complete" ? 39 : 12)
        guard let result = try send(target, route, body, deadline: deadline, phone: true) as? Object,
              target.permission("control") else { throw Failure("forbidden") }
        return result
    }

    private static func send(_ target: Target, _ operation: String, _ params: Object, deadline: TimeInterval,
                             phone: Bool = false) throws -> Any {
        let maximum: TimeInterval = phone && operation == "bluetooth/complete" ? 39 : 12
        guard phone ? ["bluetooth/status", "bluetooth/authorize", "bluetooth/complete"].contains(operation) : allowed.contains(operation),
              operation == "vehicles" ? params.isEmpty : params["vehicle_ref"] as? String == target.vehicle,
              operation != "control/submit" || params["vin"] as? String == target.vin else { throw Failure("forbidden") }
        let connection = try target.session()
        let ha = connection["kind"] as? String == "ha"
        guard let server = connection["url"] as? String, let token = connection["token"] as? String
            else { throw Failure("unauthorized") }
        if flag(connection["lan"]) {
            guard !Thread.isMainThread, let lan = try? LAN(token: token, operation: operation, params: params),
                  try target.session()["token"] as? String == token else { throw Failure() }
            let seconds = min(maximum, deadline - ProcessInfo.processInfo.systemUptime)
            guard seconds > 0 else { throw Failure() }
            let done = DispatchSemaphore(value: 0), reply = Reply()
            let session = lanPost(server, body: lan.body, timeout: seconds, limit: 2_000_000) { data in
                reply.data = data
                done.signal()
            }
            guard done.wait(timeout: .now() + seconds) == .success else {
                session?.invalidateAndCancel()
                throw Failure()
            }
            guard let data = reply.data, let packet = try? JSONSerialization.jsonObject(with: data) as? Object,
                  let response = try? lan.open(packet), try target.session()["token"] as? String == token else { throw Failure() }
            try checkError(response)
            guard let result = response["result"] else { throw Failure() }
            return result
        }
        guard let url = URL(string: server + (ha ? "/api/leapmotor/app/v1/" : "/api/v1/") + operation)
            else { throw Failure("unauthorized") }
        let access: String
        do { access = ha ? try haAccess(server, deadline: deadline) : token }
        catch let error as Failure where error.code == "unauthorized" { throw Failure("ha_auth") }
        let body: Object = ha ? ["device_token": token, "params": params] : params
        let current = try target.session()
        guard current["token"] as? String == token else { throw Failure("unauthorized") }
        guard current["url"] as? String == server, current["kind"] as? String == connection["kind"] as? String,
              current["authHeader"] as? String == connection["authHeader"] as? String,
              current["studioToken"] as? String == connection["studioToken"] as? String else { throw Failure() }
        let response = try post(url, JSONSerialization.data(withJSONObject: body), bearer: access, deadline: deadline,
                                connection: connection, maximum: maximum)
        guard try target.session()["token"] as? String == token, let result = response["result"] else { throw Failure() }
        return result
    }

    static func state(account: String, device: String?, vehicle: String, vin: String, refresh: Bool, view: UUID? = nil) throws -> [String: Any] {
        let target = Target(account: account, device: device, vehicle: vehicle, vin: vin)
        let deadline = ProcessInfo.processInfo.systemUptime + 26
        guard target.permission("mileage") else { throw Failure("forbidden") }
        guard let rows = try send(target, "vehicles", [:], deadline: deadline) as? [Object],
              let grants = try target.car(rows)["grants"] as? Object, flag(grants["mileage"]) else { throw Failure("forbidden") }
        var params: Object = ["vehicle_ref": vehicle, "refresh": refresh]
        if let view { params["view_id"] = view.uuidString.lowercased() }
        guard var state = try send(target, "state", params, deadline: deadline) as? Object,
              state["vehicleId"] as? String == vehicle, target.permission("mileage") else { throw Failure("vehicle_unavailable") }
        guard flag(state["mileageAllowed"]) else { throw Failure("forbidden") }
        let location = flag(state["locationAllowed"]) && flag(grants["location"]) && target.permission("location")
        let control = flag(state["controlAllowed"]) && flag(grants["control"]) && target.permission("control")
        state = state.filter { keys.contains($0.key) }
        state["controlAllowed"] = control
        if !location { state.removeValue(forKey: "latitude"); state.removeValue(forKey: "longitude") }
        state["locationAllowed"] = location
        state["mileageAllowed"] = true
        return state
    }

    // Typed projections also drop unknown fields inside nested data. A control
    // shortcut needs neither the other vehicles nor location and mileage readings.
    private struct QuickCar: Codable {
        struct Grants: Codable { let control, location, mileage: Bool }
        struct Limits: Codable {
            struct Range: Codable { let min, max: Double }
            let temperature, fan: Range?
        }
        let id, vin, model: String
        let year: Int
        let shared, boundOwner: Bool?
        let shareExpiresAt: Int64?
        let carType, abilitySource: String?
        let commandRights: [String]
        let abilities, cabinEvidence: [String]?
        let seatLayout: Int?
        let hvac: Limits?
        let grants: Grants
    }
    private struct QuickState: Codable {
        struct Levels: Codable {
            struct Seat: Codable { let heat, vent: Double? }
            let driver, copilot, rearLeft, rearRight, thirdLeft, thirdRight: Seat?
        }
        let vehicleId, freshness, charging: String
        let reportedAt, recordingFallbackAt, receivedAt: Int64?
        let updatedAt: Int64
        let mileageAllowed, locationAllowed, controlAllowed: Bool
        let tirePressureKpa: [Double?]
        let climateOn, isDriving, stationaryGear, locked, trunkOpen, steeringHeat, mirrorHeat: Bool?
        let speedKmh, climateTempC, climateFan, seatHeat, seatVent: Double?
        let climateMode: String?
        let seatLevels: Levels?
    }
    private static func project<T: Codable>(_ data: Object, as type: T.Type) throws -> Object {
        let value = try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: data))
        guard let result = try JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? Object else { throw Failure() }
        return result
    }
    static func quickResult(operation: String, value: Any, vehicle: String, vin: String, requestID: String?) throws -> Any {
        func state(_ raw: Any?) throws -> Object {
            guard let data = raw as? Object, data["vehicleId"] as? String == vehicle,
                  data["vin"] == nil || data["vin"] as? String == vin else { throw Failure("vehicle_unavailable") }
            var row = try project(data, as: QuickState.self)
            row["mileageAllowed"] = false
            row["locationAllowed"] = false
            return row
        }
        switch operation {
        case "vehicles":
            guard let rows = value as? [Object] else { throw Failure() }
            let target = Target(account: "", device: nil, vehicle: vehicle, vin: vin)
            let selected = try target.car(rows)
            guard let grants = selected["grants"] as? Object, flag(grants["control"]) else { throw Failure("forbidden") }
            var row = try project(selected, as: QuickCar.self)
            row["nickname"] = ""
            row["source"] = "live"
            return [row]
        case "state":
            return try state(value)
        case "control/submit":
            guard let row = value as? Object, let requestID, row["msgId"] as? String == requestID,
                  row["vehicleId"] as? String == vehicle, row["vin"] as? String == vin,
                  let command = row["commandId"] as? NSNumber, CFGetTypeID(command) == CFNumberGetTypeID(),
                  let sent = row["sentAt"] as? NSNumber, CFGetTypeID(sent) == CFNumberGetTypeID() else { throw Failure() }
            return ["msgId": requestID, "vehicleId": vehicle, "vin": vin, "sentAt": sent, "commandId": command,
                    "before": try state(row["before"])] as Object
        case "control/status":
            guard let status = value as? String, ["confirmed", "failed", "pending"].contains(status) else { throw Failure() }
            return status
        default: throw Failure("forbidden")
        }
    }

    static func quick(target rawTarget: String, raw: String, deadline: TimeInterval) -> String {
        do {
            guard let ids = try JSONSerialization.jsonObject(with: Data(rawTarget.utf8)) as? [String], (3...4).contains(ids.count),
                  ids[0].hasPrefix("backend:"),
                  let payload = json(raw), let operation = payload["operation"] as? String,
                  let params = payload["params"] as? Object else { throw Failure("forbidden") }
            let target = Target(account: ids[0], device: nil, vehicle: ids[1], vin: ids[2])
            guard target.permission("control") else { throw Failure("forbidden") }
            let result = try send(target, operation, params, deadline: deadline)
            guard target.permission("control") else { throw Failure("forbidden") }
            let filtered = try quickResult(operation: operation, value: result, vehicle: target.vehicle,
                                           vin: target.vin, requestID: params["request_id"] as? String)
            return DirectQuickRuntime.json(["result": filtered])
        } catch let error as Failure { return DirectQuickRuntime.json(["error": ["code": error.code]]) }
        catch { return "" }
    }
}

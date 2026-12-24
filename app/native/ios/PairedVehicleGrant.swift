import Foundation
import CryptoKit
import Security

// The V1 identifier is shared with existing HA and standalone installations.
// The authenticator is the public key registered by THIS app installation.
enum PhoneApproval {
    typealias Object = [String: Any]
    enum Failure: Error { case mismatch, unavailable }
    static let version = "paired-android-v1"
    // Same wire marker as app_phone_keys.py. A finite vehicle share still wins.
    static let noExpiry: Int64 = 253_402_300_799_000
    static func withinGrant(_ until: Int64, _ pair: Pair) -> Bool {
        until > 0 && until <= noExpiry && (pair.shareUntil == 0 || until <= pair.shareUntil)
    }
    static var now: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
    static var uuid: String { UUID().uuidString.lowercased() }

    static func require(_ valid: Bool) throws {
        guard valid else { throw Failure.mismatch }
    }

    static func validID(_ value: String) -> Bool {
        value.range(of: #"\A[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\z"#, options: .regularExpression) != nil
    }

    static func number(_ value: Any?) throws -> Int64 {
        guard let n = value as? NSNumber, CFGetTypeID(n) == CFNumberGetTypeID(),
              ["i","s","q","l","I","S","Q","L"].contains(String(cString: n.objCType)),
              n.int64Value >= 0, n.int64Value <= 9_007_199_254_740_991 else { throw Failure.mismatch }
        return n.int64Value
    }

    static func bool(_ value: Any?) throws -> Bool {
        guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { throw Failure.mismatch }
        return n.boolValue
    }

    static func hash(_ value: Data) -> String {
        SHA256.hash(data: value).map { String(format: "%02x", $0) }.joined()
    }
    static func digest(_ fields: [String]) -> String { hash(Data(fields.joined(separator: "\n").utf8)) }

    struct Pair: Equatable {
        let scope, ref, vin, binding: String
        let shared, modernCar, canDiscover: Bool
        let shareUntil: Int64

        // Match the direct client's diagnosticFamily fallback. A family only
        // selects first-use BLE settings, never whether a vehicle can pair.
        static func modernCalibration(_ car: Object) -> Bool {
            for field in ["carType", "model"] {
                guard let name = car[field] as? String,
                      let range = name.range(of: #"(?<![A-Z0-9])(?:[ABCDT][0-9]{2}|S01|LAFA5(?:ULTRA)?)(?![A-Z0-9])"#,
                                             options: [.caseInsensitive, .regularExpression]) else { continue }
                return ["C10", "C16"].contains(name[range].uppercased())
            }
            return false
        }

        init(_ session: Object, scope: String, ref: String?, vin: String, at now: Int64) throws {
            guard let instance = session["instanceId"] as? String, let device = session["deviceId"] as? String,
                  scope.range(of: #"\Abackend:[^:]+:[^:]+\z"#, options: .regularExpression) != nil,
                  scope == session["accountScope"] as? String,
                  scope == "backend:" + instance.replacingOccurrences(of: ":", with: "%3A") + ":" + device.replacingOccurrences(of: ":", with: "%3A"),
                  vin.range(of: #"\A[A-HJ-NPR-Z0-9]{17}\z"#, options: .regularExpression) != nil,
                  let kind = session["kind"] as? String, ["ha", "server"].contains(kind),
                  let token = session["token"] as? String,
                  token.range(of: #"\A[a-zA-Z0-9._~-]{24,512}\z"#, options: .regularExpression) != nil,
                  let url = session["url"] as? String, !url.isEmpty, let cars = session["vehicles"] as? [Object],
                  Set(cars.compactMap { $0["id"] as? String }).count == cars.count,
                  Set(cars.compactMap { $0["vin"] as? String }).count == cars.count,
                  let car = cars.first(where: { $0["vin"] as? String == vin }),
                  let id = car["id"] as? String, !id.isEmpty, ref == nil || id == ref,
                  let access = car["backendAccess"] as? Object,
                  try bool((car["grants"] as? Object)?["control"]), try bool(access["bluetoothStatus"]),
                  try !bool(access["historyOnly"]), (car["commandRights"] as? [String])?.contains("110") == true
            else { throw Failure.mismatch }
            modernCar = Self.modernCalibration(car)
            canDiscover = access["keyDiscovery"] as? String == "corebluetooth-v1"
            shared = try bool(car["shared"])
            shareUntil = try number(car["shareExpiresAt"])
            try require(shared != (try bool(car["boundOwner"])) && (shareUntil == 0 || shareUntil > now))
            let lan = try session["lan"].map(bool) ?? false
            binding = digest([scope, kind, String(lan), url, token])
            self.scope = scope
            self.ref = id
            self.vin = vin
        }

        func matches(_ key: VehicleKeyEnrollment) -> Bool {
            key.identity.vin == vin &&
            key.identity.shareExpiresAt == (shared ? Double(shareUntil) : nil)
        }
        // The discovery hint is additive on upgrade. A new hint must not pause an
        // existing key. Keep exact matching during enrollment and on any downgrade.
        func keepsExistingKey(_ next: Pair) -> Bool {
            scope == next.scope && ref == next.ref && vin == next.vin && binding == next.binding &&
            shared == next.shared && shareUntil == next.shareUntil && modernCar == next.modernCar &&
            (!canDiscover || next.canDiscover)
        }
        // Retain v1 wire labels across models and upgrades.
        func owner(_ registration: String, _ account: String) throws -> String {
            try require(account.range(of: #"\A[a-zA-Z0-9_-]{1,80}\z"#, options: .regularExpression) != nil)
            return digest(["LeapMore/C10/account", registration, vin, account])
        }
        func previous(_ receipt: String, _ registration: String, _ account: String) throws -> String {
            digest(["LeapMore/C10/previous", receipt, try owner(registration, account), vin,
                    shared ? "shared" : "owner", String(shareUntil)])
        }
    }

    struct Request: Equatable {
        let pair: Pair
        let operation, purpose, request: String
        let started: Int64

        func validate(_ time: Int64) throws {
            try require(validID(operation) && validID(request) && operation != request &&
                        ["enroll", "continue"].contains(purpose) && time >= started && time < started + 60_000)
        }

        func checkOriginal(_ old: VehicleKeyEnrollment?, installation: String, at time: Int64) throws {
            try validate(time)
            if purpose == "enroll" { try require(old == nil); return }
            guard let old, old.paused == true, pair.matches(old), old.pending != true || old.approval != nil,
                  old.approval == nil || old.approval?.installation == installation,
                  old.identity.device.range(of: #"\A[A-Za-z0-9_-]{1,128}\z"#, options: .regularExpression) != nil
            else { throw Failure.mismatch }
        }

        func renewal(_ response: Object, lease: PairedVehicleLease, at time: Int64) throws -> (String, Int64) {
            try validate(time)
            let limit = try number(response["valid_until"]), expires = try number(response["expires_at"])
            guard purpose == "continue", lease.active(pair, phone: lease.installation, at: time),
                  response.count == 6, response["purpose"] as? String == purpose,
                  response["request_id"] as? String == request, response["grant_id"] as? String == lease.grantId,
                  let receipt = response["receipt_id"] as? String, validID(receipt), receipt != request,
                  receipt != lease.grantId, expires > time, expires <= min(started + 60_000, limit),
                  limit > lease.validUntil, withinGrant(limit, pair) else { throw Failure.mismatch }
            return (receipt, limit)
        }

        func enrollment(_ reply: Object, receipt: String, grant: String, limit: Int64, signer: PairedVehicleSigner,
                        original: VehicleKeyEnrollment?, mode: VehicleKeyMode, zone: VehicleKeyZone,
                        at time: Int64) throws -> VehicleKeyEnrollment {
            try checkOriginal(original, installation: signer.installation, at: time)
            let issued = reply["activation"] as? Object
            guard let account = original?.identity.account ?? issued?["account"] as? String else { throw Failure.mismatch }
            let lease = try accept(reply, receipt: receipt, grant: grant, limit: limit, registration: signer.registration,
                                   installation: signer.installation, account: account, at: time)
            if let old = original {
                // Continue the local key. Never replace its identity, material or actual peripheral.
                return VehicleKeyEnrollment(identity: old.identity, material: old.material, modernCar: old.modernCar,
                    peripheral: old.peripheral, minor: old.minor, mode: mode, pending: true,
                    zone: zone, appliedZone: old.appliedZone, paused: false, approval: lease, versioned: old.versioned,
                    acceptedMinor: old.acceptedMinor)
            }
            guard let issued, issued["installation"] as? String == signer.installation,
                  let type = VehicleKeyType(rawValue: Int(try number(issued["keyType"]))),
                  let publicKey = issued["ecdhPublicKey"] as? String, let card = issued["passwordCard"] as? String,
                  let template = issued["plainText"] as? String, let signature = issued["signResult"] as? String,
                  [publicKey, card, template, signature].allSatisfy({ !$0.isEmpty }) else { throw Failure.mismatch }
            let address = issued["address"] as? String
            if let address {
                guard issued["discovery"] == nil,
                      address.range(of: #"\A(?:[0-9A-F]{2}:){5}[0-9A-F]{2}\z"#, options: .regularExpression) != nil,
                      !["00:00:00:00:00:00", "FF:FF:FF:FF:FF:FF"].contains(address) else { throw Failure.mismatch }
            } else {
                // Standard CoreBluetooth discovery still requires the same authenticated
                // vehicle response and settings acknowledgement as direct enrollment.
                guard issued["address"] == nil, pair.canDiscover, issued["discovery"] as? String == "corebluetooth-v1"
                    else { throw Failure.mismatch }
            }
            let identity = BluetoothKeyIdentity(account: account, device: signer.installation, vin: pair.vin,
                                                 shareExpiresAt: pair.shared ? Double(pair.shareUntil) : nil)
            let material = VehicleKeyMaterial(keyType: type, publicKey: publicKey, passwordCard: card,
                template: template, signature: signature, address: address,
                protocolMinor: issued["protocolMinor"] as? Int, calibration: issued["calibration"] as? String)
            return VehicleKeyEnrollment(identity: identity, material: material, modernCar: pair.modernCar,
                peripheral: nil, minor: material.cloudMinor ?? 9,
                mode: mode, pending: true, zone: zone, appliedZone: .standard, paused: false, approval: lease)
        }

        func accept(_ reply: Object, receipt: String, grant: String, limit: Int64, registration: String,
                    installation: String, account: String, at time: Int64) throws -> PairedVehicleLease {
            try validate(time)
            let expires = try number(reply["expires_at"]), until = try number(reply["valid_until"])
            let lease = PairedVehicleLease(scope: pair.scope, ref: pair.ref, binding: pair.binding, installation: installation,
                                          grantId: grant, issuedAt: started, validUntil: until)
            guard validID(receipt), receipt != request, receipt != grant, request != grant,
                  reply["request_id"] as? String == request, reply["grant_id"] as? String == grant,
                  reply["receipt_id"] as? String == receipt, reply["purpose"] as? String == purpose,
                  reply["vin"] as? String == pair.vin, reply["vehicle_ref"] as? String == pair.ref,
                  try bool(reply["shared"]) == pair.shared, try number(reply["share_until"]) == pair.shareUntil,
                  try pair.owner(registration, account) == reply["account_tag"] as? String,
                  (purpose == "enroll") == (reply["activation"] != nil), expires > time,
                  expires <= min(started + 60_000, until), until == limit, lease.active(pair, phone: installation, at: time)
            else { throw Failure.mismatch }
            return lease
        }
    }
}

extension PairedVehicleLease {
    func isCurrent(at time: Int64) -> Bool {
        PhoneApproval.validID(grantId) && issuedAt > 0 && issuedAt <= time + 30_000 &&
        time < validUntil && validUntil <= PhoneApproval.noExpiry
    }
    func active(_ pair: PhoneApproval.Pair, phone: String, at time: Int64) -> Bool {
        pair.scope == scope && pair.ref == ref && pair.binding == binding && installation == phone &&
        isCurrent(at: time) && PhoneApproval.withinGrant(validUntil, pair)
    }
    func allowed(by response: PhoneApproval.Object) -> Bool {
        response["delegation"] as? String == PhoneApproval.version && response["door_access"] as? String == "allowed" &&
        response["continuation"] as? String == "available" && response["grant_id"] as? String == grantId &&
        ((try? PhoneApproval.number(response["valid_until"])) ?? 0) >= validUntil
    }
    func due(_ response: PhoneApproval.Object, at time: Int64) -> Bool {
        guard isCurrent(at: time), time >= issuedAt, allowed(by: response),
              let next = try? PhoneApproval.number(response["valid_until"]) else { return false }
        return next > validUntil && (next == PhoneApproval.noExpiry || validUntil - time <= 6 * 60 * 60 * 1000)
    }
}

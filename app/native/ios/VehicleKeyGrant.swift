import Foundation

// The local vehicle identity remains separate from the pairing shown to the UI.
struct BluetoothKeyIdentity: Codable, Equatable {
    let account: String
    let device: String
    let vin: String
    // Existing owner enrollments omit this field. Only an authorized shared key has a deadline (0 = unlimited).
    let shareExpiresAt: Double?

    struct Session: Decodable {
        struct Account: Decodable { let userId: String }
        struct Vehicle: Decodable {
            let vin: String
            let boundOwner: Bool?
            let shared: Bool?
            let commandRights: [String]?
            let shareExpiresAt: Double?
        }
        let deviceId: String
        let account: Account
        let vehicles: [Vehicle]
        let instanceId: String?
        let accountScope: String?
    }

    static func vehicle(_ account: String, _ device: String, _ vin: String, sessionData: Data) -> Session.Vehicle? {
        guard let session = try? JSONDecoder().decode(Session.self, from: sessionData),
              session.instanceId == nil, session.accountScope == nil,
              session.deviceId == device, session.account.userId == account else { return nil }
        let matches = session.vehicles.filter { $0.vin == vin }
        return matches.count == 1 ? matches.first : nil
    }

    func isCurrent(at now: Double) -> Bool {
        guard let expiry = shareExpiresAt else { return true }
        return expiry == 0 || (expiry > now && expiry <= 9_007_199_254_740_991 && expiry.rounded() == expiry)
    }

    func authorized(by vehicle: Session.Vehicle?, at now: Double) -> Bool {
        guard isCurrent(at: now), let vehicle, vehicle.vin == vin else { return false }
        guard let shareExpiresAt else { return vehicle.boundOwner == true && vehicle.shared != true }
        return vehicle.shared == true && vehicle.boundOwner == false && vehicle.commandRights?.contains("110") == true
            && vehicle.shareExpiresAt == shareExpiresAt
    }
}

// This projection never decodes key material, settings or account identifiers.
struct PausedKeyMetadata: Decodable {
    private struct Identity: Decodable {
        let vin: String
        let shareExpiresAt: Double?
    }
    private let identity: Identity
    private let paused: Bool?
    private let pending: Bool?

    func status(for vin: String, at now: Double) -> String {
        guard identity.vin == vin else { return "none" }
        guard paused == true else { return "unknown" }
        if let expiry = identity.shareExpiresAt, expiry != 0 {
            guard expiry.rounded() == expiry, expiry <= 9_007_199_254_740_991, expiry > now else { return "unknown" }
        }
        return pending == true ? "pending" : "paused"
    }
}

enum VehicleKeyType: Int, Codable {
    case ecc = 0, sm = 1
}

struct VehicleKeyMaterial: Codable, Equatable {
    // Keychain records saved before SM support contained only P-256 keys.
    let keyType: VehicleKeyType?
    let publicKey: String
    let passwordCard: String
    let template: String
    let signature: String
    var address: String?
    // Optional metadata belongs to this certificate, never to a global vehicle profile.
    var protocolMinor: Int?
    var calibration: String?

    var cloudMinor: Int? { protocolMinor == 8 || protocolMinor == 9 ? protocolMinor : nil }
}

struct VehicleKeyMode: Codable, Equatable {
    let autoUnlock: Bool
    let autoLock: Bool
    var automatic: Bool { autoUnlock || autoLock }
}

enum VehicleKeyZone: String, Codable {
    case standard = "default"
    case near
    case far

    func distance(modernCar: Bool) -> UInt8 {
        switch self {
        case .standard: return modernCar ? 4 : 8
        case .near: return 4
        case .far: return 7
        }
    }
}

// No backend credential or device private key belongs in the enrollment.
struct PairedVehicleLease: Codable, Equatable {
    let scope, ref, binding, installation, grantId: String
    let issuedAt, validUntil: Int64
}

struct VehicleKeyEnrollment: Codable, Equatable {
    let identity: BluetoothKeyIdentity
    let material: VehicleKeyMaterial
    let modernCar: Bool
    let peripheral: UUID?
    let minor: Int
    let mode: VehicleKeyMode
    // Existing enrollments already received a vehicle acknowledgement.
    let pending: Bool?
    var zone: VehicleKeyZone?
    var appliedZone: VehicleKeyZone?
    // Missing on existing direct enrollments. Never resume a paused key from
    // an account update or unpair event. Only a new authorized enrollment resets it.
    var paused: Bool?
    var approval: PairedVehicleLease?
    // An authenticated radio link and an acknowledged passive setting are
    // independent. Older records with a confirmed binding omit this flag.
    var configurationPending: Bool?
    // In the same device-only Keychain record as the certificate. Never projected to JS.
    var reconnectTicket: String?
    var versioned: Bool?

    // A migrated binding already proved its old wire format. A pending first
    // enrollment has no such evidence, even if an older app guessed minor 8.
    var usesVersionedProfile: Bool {
        versioned ?? (material.cloudMinor != nil || (pending == true && peripheral == nil))
    }

    func negotiatedMinor(advertised: Int?) -> Int {
        material.cloudMinor ?? advertised ?? (pending == true && peripheral == nil ? 9 : minor)
    }

    func ticket(for peripheral: UUID, identity: BluetoothKeyIdentity, approval: PairedVehicleLease?) -> String? {
        guard usesVersionedProfile, minor >= 9, canReconnect, pending != true, self.peripheral == peripheral,
              self.identity == identity, self.approval == approval else { return nil }
        return reconnectTicket
    }

    var visibleAccount: String { approval?.scope ?? identity.account }
    var canReconnect: Bool {
        paused != true && configurationPending != true && (pending == true || peripheral != nil)
    }
    var preferredZone: VehicleKeyZone { zone ?? .standard }
    var confirmedZone: VehicleKeyZone { appliedZone ?? .standard }

    func authenticated(peripheral: UUID, minor: Int, mode: VehicleKeyMode,
                       zone: VehicleKeyZone, confirmed: Bool, ticket: String? = nil) -> Self {
        Self(identity: identity, material: material, modernCar: modernCar,
             peripheral: peripheral, minor: minor, mode: mode, pending: false,
             zone: preferredZone, appliedZone: confirmed ? zone : appliedZone,
             paused: paused, approval: approval, configurationPending: confirmed ? nil : true,
             reconnectTicket: confirmed && usesVersionedProfile && minor >= 9 ? ticket : nil,
             versioned: usesVersionedProfile ? true : nil)
    }

    // A failed write leaves the live key paused. Retry only against the same
    // stored enrollment, never re-creating a removed key or replacing another.
    func persistPause(read: () throws -> Self?, save: (Self) throws -> Void) -> Bool {
        guard paused == true else { return false }
        do {
            guard var previous = try read() else { return false }
            if previous == self { return true }
            previous.paused = true
            guard previous == self else { return false }
            try save(self)
            return true
        } catch { return false }
    }

    var status: [String: Any] {
        var result: [String: Any] = ["vin": identity.vin, "accountId": visibleAccount, "enabled": paused != true, "paused": paused == true,
         "pending": paused != true && pending == true, "firstDiscovery": paused != true && peripheral == nil,
         "zone": preferredZone.rawValue, "zonePending": paused != true && preferredZone != confirmedZone,
         "configurationPending": paused != true && configurationPending == true,
         "autoUnlock": mode.autoUnlock, "autoLock": mode.autoLock]
        if let approval, paused != true {
            result["grantId"] = approval.grantId
            result["validUntil"] = approval.validUntil
        } else if approval != nil && pending == true { result["resumePending"] = true }
        return result
    }
}

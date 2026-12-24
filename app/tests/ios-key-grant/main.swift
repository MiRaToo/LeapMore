import Foundation

// Pure grant and migration tests. No Keychain, radios, login, or real key material.
let now = 1_800_000_000_000.0
let driver = BluetoothKeyIdentity(account: "driver", device: "phone", vin: "fixture", shareExpiresAt: now + 1)
let owner = BluetoothKeyIdentity(account: "driver", device: "phone", vin: "fixture", shareExpiresAt: nil)
let car: [String: Any] = ["vin": "fixture", "boundOwner": false, "shared": true,
                          "commandRights": ["110"], "shareExpiresAt": now + 1]
let session: [String: Any] = ["deviceId": "phone", "account": ["userId": "driver"], "vehicles": [car]]

func permitted(_ identity: BluetoothKeyIdentity = driver, carChanges: [String: Any] = [:],
               changes: [String: Any] = [:], at time: Double = now) -> Bool {
    var record = session
    record["vehicles"] = [car.merging(carChanges) { _, replacement in replacement }]
    record.merge(changes) { _, replacement in replacement }
    let data = try! JSONSerialization.data(withJSONObject: record)
    let target = BluetoothKeyIdentity.vehicle(identity.account, identity.device, identity.vin, sessionData: data)
    return identity.authorized(by: target, at: time)
}
precondition(permitted())
precondition(!permitted(owner))
precondition(permitted(owner, carChanges: ["boundOwner": true, "shared": false]))
precondition(!permitted(changes: ["deviceId": "other"]))
precondition(!permitted(changes: ["account": ["userId": "other"]]))
precondition(!permitted(changes: ["vehicles": []]))
precondition(!permitted(changes: ["vehicles": [car, car]]))
precondition(!permitted(carChanges: ["vin": "other"]))
precondition(!permitted(carChanges: ["commandRights": ["170"]]))
precondition(!permitted(carChanges: ["shareExpiresAt": 0]))
precondition(!permitted(carChanges: ["shareExpiresAt": now + 2]))
precondition(!permitted(carChanges: ["shareExpiresAt": NSNull()]))
precondition(!permitted(at: now + 1))
for kind in ["ha", "server"] {
    precondition(!permitted(changes: ["kind": kind, "instanceId": "instance", "accountScope": "backend:instance:phone"]))
}
for expiry in [now + 0.5, -1.0, 1e20] {
    let malformed = BluetoothKeyIdentity(account: "driver", device: "phone", vin: "fixture", shareExpiresAt: expiry)
    precondition(!permitted(malformed, carChanges: ["shareExpiresAt": expiry]))
}

let material = VehicleKeyMaterial(keyType: nil, publicKey: "", passwordCard: "private-placeholder", template: "", signature: "")
for unlock in [false, true] {
    for lock in [false, true] {
        for zone in [VehicleKeyZone.standard, .near, .far] {
            let mode = VehicleKeyMode(autoUnlock: unlock, autoLock: lock)
            for pending in [false, true] {
                var key = VehicleKeyEnrollment(identity: driver, material: material, modernCar: true,
                    peripheral: pending ? nil : UUID(), minor: 9, mode: mode, pending: pending, zone: zone)
                let legacy = try JSONEncoder().encode(key)
                precondition(!String(decoding: legacy, as: UTF8.self).contains("paused"))
                key = try JSONDecoder().decode(VehicleKeyEnrollment.self, from: legacy)
                precondition(key.canReconnect == (pending || mode.automatic))
                precondition(key.needsLocationWake == (unlock || lock))
                let beforePause = key
                key.paused = true
                enum SimulatedError: Error { case unavailable }
                precondition(!key.persistPause(read: { beforePause }, save: { _ in throw SimulatedError.unavailable }))
                precondition(!key.canReconnect)
                precondition(!key.needsLocationWake)
                precondition(!key.persistPause(read: { throw SimulatedError.unavailable }, save: { _ in fatalError() }))
                precondition(!key.persistPause(read: { nil }, save: { _ in fatalError() }))
                var replaced = beforePause
                replaced.zone = zone == .near ? .far : .near
                precondition(!key.persistPause(read: { replaced }, save: { _ in fatalError() }))
                var retried: VehicleKeyEnrollment?
                precondition(key.persistPause(read: { beforePause }, save: { retried = $0 }))
                precondition(retried == key)
                precondition(key.persistPause(read: { retried }, save: { _ in fatalError() }))
                let updated = try JSONEncoder().encode(key)
                let saved = try JSONDecoder().decode(VehicleKeyEnrollment.self, from: updated)
                let snapshot = try JSONDecoder().decode(PausedKeyMetadata.self, from: updated)
                precondition(snapshot.status(for: "fixture", at: now) == (pending ? "pending" : "paused"))
                precondition(snapshot.status(for: "different", at: now) == "none")
                precondition(snapshot.status(for: "fixture", at: now + 1) == "unknown")
                let unpaused = try JSONDecoder().decode(PausedKeyMetadata.self, from: legacy)
                precondition(unpaused.status(for: "fixture", at: now) == "unknown")
                precondition(!saved.canReconnect && saved.identity == driver && saved.mode == mode && saved.preferredZone == zone)
                precondition(saved.status["paused"] as? Bool == true)
                for name in ["enabled", "pending", "zonePending", "firstDiscovery"] {
                    precondition(saved.status[name] as? Bool == false)
                }
                precondition(!String(describing: saved.status).contains("private-placeholder"))
            }
        }
    }
}
print("iOS direct identity, shared grant and 24 enrollment migration cases passed")

let lease = PairedVehicleLease(scope: "paired", ref: "vehicle", binding: "binding", installation: "local",
                              grantId: "grant", issuedAt: 1000, validUntil: 2000)
for approval: PairedVehicleLease? in [nil, lease] {
    let enabled = VehicleKeyMode(autoUnlock: true, autoLock: true)
    let initial = VehicleKeyEnrollment(identity: driver, material: material, modernCar: true, peripheral: nil,
        minor: 8, mode: enabled, pending: true, zone: .near, appliedZone: .standard, approval: approval)
    let bound = UUID()
    precondition(initial.negotiatedMinor(advertised: nil) == 9)
    precondition(initial.negotiatedMinor(advertised: 8) == 8)
    let waiting = initial.authenticated(peripheral: bound, minor: 9, mode: enabled, zone: .near, confirmed: false)
    let replayed = try JSONDecoder().decode(VehicleKeyEnrollment.self, from: JSONEncoder().encode(waiting))
    precondition(replayed == waiting && waiting.pending == false && waiting.configurationPending == true)
    precondition(waiting.peripheral == bound && waiting.material == material && waiting.approval == approval)
    precondition(!waiting.canReconnect && waiting.status["configurationPending"] as? Bool == true)
    precondition(!waiting.needsLocationWake)
    precondition(waiting.status["firstDiscovery"] as? Bool == false && waiting.confirmedZone == .standard)
    let confirmed = waiting.authenticated(peripheral: bound, minor: 9, mode: enabled, zone: .near, confirmed: true)
    precondition(confirmed.canReconnect && confirmed.confirmedZone == .near && confirmed.approval == approval)
    precondition(confirmed.status["configurationPending"] as? Bool == false)
    let legacy = VehicleKeyEnrollment(identity: driver, material: material, modernCar: false, peripheral: bound,
                                      minor: 8, mode: enabled, pending: nil, approval: approval)
    precondition(legacy.negotiatedMinor(advertised: nil) == 8)
    let migrated = legacy.authenticated(peripheral: bound, minor: 8, mode: enabled, zone: .standard,
                                         confirmed: true, ticket: "01020304")
    precondition(migrated.versioned == true && migrated.reconnectTicket == nil && migrated.approval == approval)
    var cloud = material
    cloud.protocolMinor = 8
    cloud.calibration = "60;1.50;05;20"
    let issued = VehicleKeyEnrollment(identity: driver, material: cloud, modernCar: true, peripheral: nil,
                                      minor: 9, mode: enabled, pending: true, approval: approval)
    precondition(issued.negotiatedMinor(advertised: 9) == 8)
    let corrected = issued.authenticated(peripheral: bound, minor: 9, mode: enabled, zone: .near,
                                         confirmed: true, switchedVersion: true)
    let restored = try JSONDecoder().decode(VehicleKeyEnrollment.self, from: JSONEncoder().encode(corrected))
    precondition(restored.negotiatedMinor(advertised: 8) == 9 && restored.approval == approval)
    precondition(restored.material == issued.material && restored.identity == issued.identity)
    var boundKey = confirmed.authenticated(peripheral: bound, minor: 9, mode: enabled, zone: .near,
                                           confirmed: true, ticket: "01020304")
    boundKey = try JSONDecoder().decode(VehicleKeyEnrollment.self, from: JSONEncoder().encode(boundKey))
    precondition(boundKey.versioned == true && boundKey.negotiatedMinor(advertised: nil) == 9)
    precondition(boundKey.ticket(for: bound, identity: driver, approval: approval) == "01020304")
    precondition(!String(describing: boundKey.status).contains("01020304"))
    precondition(boundKey.ticket(for: UUID(), identity: driver, approval: approval) == nil)
    precondition(boundKey.ticket(for: bound, identity: owner, approval: approval) == nil)
    precondition(boundKey.ticket(for: bound, identity: driver, approval: approval == nil ? lease : nil) == nil)
    boundKey.paused = true
    precondition(boundKey.ticket(for: bound, identity: driver, approval: approval) == nil)
    var paused = waiting
    paused.paused = true
    precondition(!paused.canReconnect && paused.status["configurationPending"] as? Bool == false)
}
print("iOS direct and delegated authentication survive missing settings confirmation without enabling passive actions")

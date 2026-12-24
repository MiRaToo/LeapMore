// Compiled for a disposable macOS process only. No device keychain, BLE or cloud.
import Foundation
import Security

enum PhoneFixture {
    static var signing: PairedVehicleSigner!
    static var pending: PhoneApproval.Request!
    static var saved: PairedVehicleLease?

    static func handle(_ input: Object) throws -> Object {
        let method = input["phone"] as! String
        if method == "simulateLostRecord" {
            precondition(saved != nil)
            saved = nil
            return ["empty": true]
        }
        if method == "registration" {
            let config: Object = [kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits as String: 256]
            signing = try PairedVehicleSigner(SecKeyCreateRandomKey(config as CFDictionary, nil)!)
            return ["publicKey": signing.registration]
        }
        var args = input["options"] as! Object
        let connection = input["connection"] as! Object
        let car = (connection["vehicles"] as! [Object])[0], scope = connection["accountScope"] as! String
        let vin = car["vin"] as! String, id = car["id"] as! String
        precondition(vin.range(of: #"\ATEST[0-9]{13}\z"#, options: .regularExpression) != nil)
        let lan = connection["lan"] as? Bool == true
        precondition(connection["url"] as? String == (lan ? "http://192.168.8.25:8123" : "https://studio.invalid"))
        DirectQuickVault.stored = DirectQuickRuntime.json(connection)
        FixtureProtocol.mockHTTPS = lan ? nil : "https://studio.invalid"
        let now = PhoneApproval.now
        func parsePair(_ data: Object) throws -> PhoneApproval.Pair {
            try PhoneApproval.Pair(data, scope: scope, ref: id, vin: vin, at: now)
        }
        let pair = try parsePair(BackendTransport.phoneSession(account: scope))
        precondition((try? parsePair(connection)) == pair)
        var changed = connection
        changed["token"] = "different-simulated-device-token"
        precondition((try? parsePair(changed)) != pair)
        let replacement = try parsePair(changed)
        var oldVehicle = car, access = car["backendAccess"] as! Object
        access.removeValue(forKey: "keyDiscovery")
        oldVehicle["backendAccess"] = access
        var oldSession = connection
        oldSession["vehicles"] = [oldVehicle]
        let previousPair = try parsePair(oldSession)
        precondition(previousPair != pair && previousPair.keepsExistingKey(pair))
        precondition(!pair.keepsExistingKey(previousPair) && !previousPair.keepsExistingKey(replacement))
        for family in ["C01", "C10", "C11", "C16", "T03", "B10", "A10", "S01", "future", ""] {
            changed = connection
            changed["vehicles"] = [car.merging(["carType": family, "model": family]) { _, new in new }]
            let candidate = try parsePair(changed)
            precondition(candidate.modernCar == ["C10", "C16"].contains(family))
        }
        for mutation: Object in [["grants": ["control": 1]], ["commandRights": []],
                                 ["backendAccess": ["historyOnly": true,"bluetoothStatus": true]],
                                 ["shareExpiresAt": now - 1], ["shareExpiresAt": false]] {
            changed = connection
            changed["vehicles"] = [car.merging(mutation) { _, new in new }]
            precondition((try? parsePair(changed)) == nil)
        }
        changed["vehicles"] = [car, car]
        precondition((try? parsePair(changed)) == nil)
        func call(_ op: BackendTransport.PhoneOperation) throws -> Object {
            try BackendTransport.phone(op, scope: scope, vehicle: id, vin: vin)
        }
        if method == "review" {
            let lease = saved!
            let status = try call(.status)
            precondition(lease.allowed(by: status) && !lease.due(status, at: now))
            if pair.shareUntil == 0 {
                precondition(lease.validUntil == PhoneApproval.noExpiry)
                precondition(lease.active(pair, phone: signing.installation, at: now + 30 * 86_400_000))
            }
            var denied = status
            denied["continuation"] = "unsupported"
            precondition(!lease.allowed(by: denied))
            let due = PairedVehicleLease(scope: scope, ref: id, binding: pair.binding, installation: signing.installation,
                grantId: lease.grantId, issuedAt: now - 18 * 3600_000, validUntil: now + 3600_000)
            precondition(due.due(status, at: now) && !due.due(status, at: due.validUntil))
            pending = PhoneApproval.Request(pair: pair, operation: PhoneApproval.uuid, purpose: "continue",
                                             request: PhoneApproval.uuid, started: now)
            let response = try call(.renew(request: pending.request, grant: lease.grantId))
            let (receipt, limit) = try pending.renewal(response, lease: due, at: PhoneApproval.now)
            args = ["receiptId": receipt, "grantId": lease.grantId, "validUntil": limit,
                    "purpose": "continue", "requestId": pending.request, "sessionId": pending.operation]
        } else {
            precondition(args["scope"] as? String == scope && args["vehicleId"] as? String == id && args["vin"] as? String == vin)
            if method == "beginAuthorization" {
                pending = PhoneApproval.Request(pair: pair, operation: args["sessionId"] as! String, purpose: args["purpose"] as! String,
                                                request: PhoneApproval.uuid, started: now)
                try pending.validate(now)
                precondition((try? pending.validate(now + 60_000)) == nil)
                return ["sessionId": pending.operation, "purpose": pending.purpose, "requestId": pending.request]
            }
            precondition(method == "finishAuthorization")
        }
        let request = pending!
        precondition(request.pair == pair && args["purpose"] as? String == request.purpose &&
                     args["sessionId"] as? String == request.operation && args["requestId"] as? String == request.request)
        let receipt = args["receiptId"] as! String, grant = args["grantId"] as! String
        let limit = try PhoneApproval.number(args["validUntil"])
        let first = request.purpose == "enroll", account = "simulation"
        let previous = first ? "-" : try pair.previous(receipt, signing.registration, account)
        let envelope = try PairedVehicleEnvelope()
        let proof = try envelope.proof(request, receipt: receipt, grant: grant, previous: previous, signer: signing)
        let sealed = try call(.complete(proof))
        let data = try envelope.open(sealed)
        precondition((try? envelope.open(sealed)) == nil)
        if first { precondition((data["activation"] as? Object)?["fixture"] as? String == "not-a-vehicle-key") }
        else { precondition(data["activation"] == nil) }
        func accept(_ user: String, _ payload: Object) throws -> PairedVehicleLease {
            try request.accept(payload, receipt: receipt, grant: grant, limit: limit, registration: signing.registration,
                               installation: signing.installation, account: user, at: PhoneApproval.now)
        }
        let lease = try accept(account, data)
        precondition(lease.active(pair, phone: signing.installation, at: now))
        precondition(!lease.active(pair, phone: signing.installation, at: limit) && !lease.active(pair, phone: "other", at: now))
        precondition((try? accept("another", data)) == nil)
        var wrong = data
        wrong["vin"] = "TEST0000000000002"
        precondition((try? accept(account, wrong)) == nil)
        let settings = VehicleKeyMode(autoUnlock: false, autoLock: false)
        let original = VehicleKeyEnrollment(identity: BluetoothKeyIdentity(account: account, device: "synthetic",
            vin: vin, shareExpiresAt: pair.shared ? Double(pair.shareUntil) : nil),
            material: VehicleKeyMaterial(keyType: .ecc, publicKey: "inert", passwordCard: "inert", template: "inert", signature: "inert"),
            modernCar: !pair.modernCar, peripheral: UUID(), minor: pair.modernCar ? 8 : 9, mode: settings, pending: false,
            zone: .near, appliedZone: .near, paused: true, approval: saved)
        func enrollment(_ payload: Object, _ previous: VehicleKeyEnrollment?) throws -> VehicleKeyEnrollment {
            try request.enrollment(payload, receipt: receipt, grant: grant, limit: limit, signer: signing,
                original: previous, mode: settings, zone: .far, at: PhoneApproval.now)
        }
        if first {
            // The mock server deliberately issues no usable vehicle credential.
            precondition((try? enrollment(data, nil)) == nil && (try? enrollment(data, original)) == nil)
            var simulated = data
            simulated["activation"] = ["account": account, "installation": signing.installation, "keyType": 0,
                "address": "02:11:22:33:44:55", "ecdhPublicKey": "inert", "passwordCard": "inert",
                "plainText": "inert", "signResult": "inert"] as Object
            let initial = try enrollment(simulated, nil)
            var hint = simulated["activation"] as! Object
            hint.removeValue(forKey: "address")
            simulated["activation"] = hint
            precondition((try? enrollment(simulated, nil)) == nil)
            hint["discovery"] = "corebluetooth-v1"
            simulated["activation"] = hint
            let addressless = try enrollment(simulated, nil)
            precondition(addressless.material.address == nil && addressless.pending == true && addressless.peripheral == nil)
            for bad in ["00:00:00:00:00:00", "FF:FF:FF:FF:FF:FF", "invalid", "02:11:22:33:44:55"] {
                hint["address"] = bad
                simulated["activation"] = hint
                precondition((try? enrollment(simulated, nil)) == nil)
            }
            // A new iOS installation cannot infer 1.8 from a missing advertisement.
            // A real 1.8 hint still wins and continuing a working key keeps its saved profile.
            precondition(initial.modernCar == pair.modernCar && initial.minor == 9)
            precondition(initial.negotiatedMinor(advertised: 8) == 8)
            hint.removeValue(forKey: "address")
            hint["protocolMinor"] = 8
            hint["calibration"] = "56;2.00;08;16"
            simulated["activation"] = hint
            let older = try enrollment(simulated, nil)
            precondition(older.minor == 8 && older.negotiatedMinor(advertised: 9) == 8)
            precondition(older.approval == lease && older.material.calibration == "56;2.00;08;16")
            precondition(older.status["calibration"] == nil && older.status["reconnectTicket"] == nil)
            precondition(initial.pending == true && initial.peripheral == nil && initial.visibleAccount == scope)
            precondition(initial.status["accountId"] as? String == scope && initial.approval == lease)
        } else {
            let next = try enrollment(data, original)
            precondition(next.modernCar == original.modernCar && next.minor == original.minor)
            precondition(next.material == original.material && next.identity == original.identity &&
                         next.peripheral == original.peripheral && next.appliedZone == .near && next.zone == .far)
            precondition(next.pending == true && next.paused == false && next.approval == lease)
            precondition((try? enrollment(data, nil)) == nil && (try? enrollment(data, next)) == nil)
            var paused = next
            paused.paused = true
            precondition(paused.status["resumePending"] as? Bool == true && !paused.canReconnect)
            precondition((try? enrollment(data, paused)) != nil)
        }
        saved = try JSONDecoder().decode(PairedVehicleLease.self, from: JSONEncoder().encode(lease))
        precondition(saved == lease)
        pending = nil
        return ["grantId": grant, "validUntil": limit, "renewed": !first]
    }
}

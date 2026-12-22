import Foundation
import Security

// Runs all network and enrollment work on one worker, never on the BLE delegate queue.
enum PairedVehicleDevice {
    typealias Approval = PhoneApproval
    static let worker = DispatchQueue(label: "com.leapmore.app.phone-approvals", qos: .userInitiated)

    static func pair(_ scope: String, _ vehicle: String?, _ vin: String) throws -> Approval.Pair {
        guard SecItemCopyMatching(DirectQuickVault.appQuery("leapmotor-session") as CFDictionary, nil) == errSecItemNotFound
        else { throw Approval.Failure.mismatch }
        return try Approval.Pair(BackendTransport.phoneSession(account: scope), scope: scope, ref: vehicle,
                                 vin: vin, at: Approval.now)
    }

    static func valid(_ key: VehicleKeyEnrollment) -> Bool {
        guard let lease = key.approval, key.paused != true,
              let pair = try? pair(lease.scope, lease.ref, key.identity.vin), pair.matches(key),
              let signer = try? PairedVehicleSigner.current() else { return false }
        return lease.active(pair, phone: signer.installation, at: Approval.now)
    }

    // A metadata refresh does not suspend a matching phone or abort an operation.
    static func matches(_ pair: Approval.Pair, next: String?, existingKey: Bool = false) -> Bool {
        guard let next, let value = try? JSONSerialization.jsonObject(with: Data(next.utf8)) as? Approval.Object,
              let candidate = try? Approval.Pair(value, scope: pair.scope, ref: pair.ref, vin: pair.vin, at: Approval.now)
        else { return false }
        return existingKey ? pair.keepsExistingKey(candidate) : candidate == pair
    }

    private static func redeem(_ request: Approval.Request, receipt: String, grant: String, signer: PairedVehicleSigner,
                               original: VehicleKeyEnrollment?, cancelled: () -> Bool) throws -> Approval.Object {
        let current = request.pair
        let previous = try original.map { try current.previous(receipt, signer.registration, $0.identity.account) } ?? "-"
        let delivery = try PairedVehicleEnvelope()
        let proof = try delivery.proof(request, receipt: receipt, grant: grant, previous: previous, signer: signer)
        try request.validate(Approval.now)
        guard !cancelled(), try pair(current.scope, current.ref, current.vin) == current else { throw Approval.Failure.mismatch }
        let reply = try BackendTransport.phone(.complete(proof), scope: current.scope, vehicle: current.ref, vin: current.vin)
        guard !cancelled(), try pair(current.scope, current.ref, current.vin) == current else { throw Approval.Failure.mismatch }
        return try delivery.open(reply)
    }

    struct Delivery {
        let key: VehicleKeyEnrollment
        let expires: Int64
    }

    static func finish(_ request: Approval.Request, receipt: String, grant: String, limit: Int64,
                       original: VehicleKeyEnrollment?, mode: VehicleKeyMode, zone: VehicleKeyZone,
                       cancelled: () -> Bool) throws -> Delivery {
        let signer = try PairedVehicleSigner.current()
        try request.checkOriginal(original, installation: signer.installation, at: Approval.now)
        if let original { _ = try original.material.certificate() }
        let reply = try redeem(request, receipt: receipt, grant: grant, signer: signer, original: original, cancelled: cancelled)
        let key = try request.enrollment(reply, receipt: receipt, grant: grant, limit: limit, signer: signer,
                                         original: original, mode: mode, zone: zone, at: Approval.now)
        _ = try key.material.certificate()
        return Delivery(key: key, expires: try Approval.number(reply["expires_at"]))
    }

    enum Review { case unchanged, revoked, renewed(PairedVehicleLease) }

    static func review(_ old: VehicleKeyEnrollment, cancelled: () -> Bool) -> Review {
        guard !cancelled(), let lease = old.approval, !Thread.isMainThread else { return .unchanged }
        do {
            let profile = try pair(lease.scope, lease.ref, old.identity.vin)
            let signer = try PairedVehicleSigner.current()
            guard profile.matches(old), lease.active(profile, phone: signer.installation, at: Approval.now) else { return .revoked }
            let status = try BackendTransport.phone(.status, scope: lease.scope, vehicle: lease.ref, vin: profile.vin)
            guard lease.allowed(by: status) else { return .revoked }
            guard lease.due(status, at: Approval.now), !cancelled(),
                  try pair(lease.scope, lease.ref, profile.vin) == profile else { return .unchanged }
            let pending = Approval.Request(pair: profile, operation: Approval.uuid, purpose: "continue",
                                           request: Approval.uuid, started: Approval.now)
            let response = try BackendTransport.phone(.renew(request: pending.request, grant: lease.grantId),
                                                       scope: lease.scope, vehicle: lease.ref, vin: profile.vin)
            let (receipt, limit) = try pending.renewal(response, lease: lease, at: Approval.now)
            try Approval.require(limit <= (try Approval.number(status["valid_until"])))
            let reply = try redeem(pending, receipt: receipt, grant: lease.grantId, signer: signer, original: old, cancelled: cancelled)
            let now = Approval.now
            try Approval.require(lease.active(profile, phone: signer.installation, at: now))
            return .renewed(try pending.accept(reply, receipt: receipt, grant: lease.grantId, limit: limit,
                                               registration: signer.registration, installation: signer.installation,
                                               account: old.identity.account, at: now))
        } catch let error as BackendTransport.Failure {
            return ["unauthorized", "upstream_auth", "forbidden", "vehicle_unavailable", "unsupported",
                    "ha_auth", "binding_mismatch", "history_only"].contains(error.code) ? .revoked : .unchanged
        } catch {
            // Offline and transient Keychain failures cannot silently extend a lease.
            return .unchanged
        }
    }
}

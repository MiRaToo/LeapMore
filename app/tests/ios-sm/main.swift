import CryptoKit
import CoreBluetooth
import Foundation

// Synthetic VehicleKeySmTest.certificate(true/false), never a vehicle credential.
let sm = "MIHeMIHLoAMCAQICAQEwCgYIKoEcz1UBg3UwHDEaMBgGA1UEAwwRU3ludGhldGljIFZlaGljbGUwHhcNMjMxMTE0MjIxMzIwWhcNMzMwNTE4MDMzMzIwWjAcMRowGAYDVQQDDBFTeW50aGV0aWMgVmVoaWNsZTBZMBMGByqGSM49AgEGCCqBHM9VAYItA0IABN3wklVUCcGd/b6Gp1wTmQaoAZgzd0TueM0n44TZ/K8VhH0Y/7OOhwZc1rbpwS0pIgN5N3B9akmiIjuUllflK8EwCgYIKoEcz1UBg3UDAgAB"
let other = "MIHeMIHLoAMCAQICAQEwCgYIKoEcz1UBg3UwHDEaMBgGA1UEAwwRU3ludGhldGljIFZlaGljbGUwHhcNMjMxMTE0MjIxMzIwWhcNMzMwNTE4MDMzMzIwWjAcMRowGAYDVQQDDBFTeW50aGV0aWMgVmVoaWNsZTBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABN3wklVUCcGd/b6Gp1wTmQaoAZgzd0TueM0n44TZ/K8VhH0Y/7OOhwZc1rbpwS0pIgN5N3B9akmiIjuUllflK8EwCgYIKoEcz1UBg3UDAgAB"
let card = (0..<16).map { String(format: "%05d", $0) }.joined()
let discovery = VehicleKeyDiscovery(vin: "TEST0000000000000", address: "12:34:56:78:9A:BC")
precondition(discovery.matches(name: "EV-123456789abc", manufacturer: nil, service: nil))
precondition(discovery.matches(name: nil, manufacturer: nil, service: Data("12:34:56:78:9a:bc".utf8)))
precondition(discovery.matches(name: nil, manufacturer: Data([1, 2, 0xbc, 0x9a, 0x78, 0x56, 0x34, 0x12]), service: nil))
precondition(discovery.matches(name: nil, manufacturer: nil, service: Data("TEST0000000000000".utf8)))
precondition(!discovery.matches(name: "EV-789abc", manufacturer: nil, service: nil))
precondition(!discovery.matches(name: "EV-123456789abd", manufacturer: nil, service: Data([1, 2, 3])))
precondition(!discovery.matches(name: "车辆蓝牙", manufacturer: nil, service: nil))
for value in ["0109", "00000109", "00000109-0000-1000-8000-00805F9B34FB"] {
    precondition(VehicleKeyDiscovery.protocolMinor(CBUUID(string: value).uuidString) == 9)
}
precondition(VehicleKeyDiscovery.protocolMinor("0108") == 8)
precondition(VehicleKeyDiscovery.protocolMinor("FFFE") == nil)
precondition(VehicleKeyDiscovery.protocolMinor("00000109-0000-1000-8000-00805F9B34FC") == nil)
let both = VehicleKeyMode(autoUnlock: true, autoLock: true)
precondition(VehicleKeyProtocol.configurationBody(both, modernCar: true, minor: 8, seconds: 77).count == 16)
precondition(VehicleKeyProtocol.configurationBody(both, modernCar: false, minor: 9, seconds: 77).count == 18)

func checkDiagnostics() throws {
    let suite = UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let account = "fixture-account", vin = "TEST0000000000000"
    for automatic in [false, false, false, false, true, true, true, true] {
        let trace = VehicleKeyTrace(account: account, vin: vin, automatic: automatic, defaults: defaults)
        trace.note("已向系统发起蓝牙连接")
        trace.note("无法连接车辆蓝牙。", error: NSError(domain: "private-domain", code: 7,
            userInfo: [NSLocalizedDescriptionKey: "private-device"]))
    }
    let runs = VehicleKeyTrace.runs(account: account, vin: vin, defaults: defaults)
    precondition(runs.count == 6 && runs.filter { $0["automatic"] as? Bool == true }.count == 3)
    precondition(VehicleKeyTrace.runs(account: "other", vin: vin, defaults: defaults).isEmpty)
    precondition(VehicleKeyTrace.runs(account: account, vin: "other", defaults: defaults).isEmpty)
    let report = String(decoding: try JSONSerialization.data(withJSONObject: runs), as: UTF8.self)
    precondition(report.contains("\"code\":7") && !report.contains("private") && !report.contains(account) && !report.contains(vin))
    VehicleKeyTrace.clear(defaults: defaults)
    precondition(VehicleKeyTrace.runs(account: account, vin: vin, defaults: defaults).isEmpty)
}
try checkDiagnostics()
func material(_ publicKey: String, _ type: VehicleKeyType? = .sm) -> VehicleKeyMaterial {
    VehicleKeyMaterial(keyType: type, publicKey: publicKey, passwordCard: card,
                       template: "a;driver;phone;b;c;d", signature: "AQID")
}
func restored(_ material: VehicleKeyMaterial) throws -> VehicleKeyMaterial {
    try JSONDecoder().decode(VehicleKeyMaterial.self, from: JSONEncoder().encode(material))
}

let old = try restored(material(P256.KeyAgreement.PrivateKey().publicKey.x963Representation.base64EncodedString(), nil))
let ecc = try old.certificate()
_ = try VehicleKeyProtocol(vin: "TEST0000000000000", certificate: ecc)
precondition(VehicleKeyType(rawValue: 2) == nil)
precondition((try? material(other).certificate()) == nil)
precondition((try? material("AQID").certificate()) == nil)
precondition((try? material(sm, .ecc).certificate()) == nil)
precondition((try? material(old.publicKey).certificate()) == nil)

for pem in [false, true] {
    let saved = try restored(material(pem ? "-----BEGIN CERTIFICATE-----\n\(sm)\n-----END CERTIFICATE-----" : sm))
    precondition(saved.keyType == .sm)
    let certificate = try saved.certificate()
    let phone = try VehicleKeyProtocol(vin: "TEST0000000000000", certificate: certificate)
    let frame = try phone.authenticate(certificate, account: "driver", device: "phone", modernCar: true, seconds: 77)
    let mode = VehicleKeyMode(autoUnlock: false, autoLock: false)
    let config = try phone.configuration(mode, modernCar: true, minor: 9, zone: .far, seconds: 78)
    let peer = Process()
    peer.executableURL = URL(fileURLWithPath: "/usr/bin/java")
    peer.arguments = ["-cp", CommandLine.arguments[1], "Peer", frame.base64EncodedString(), config.base64EncodedString()]
    let pipe = Pipe()
    peer.standardOutput = pipe
    try peer.run()
    let reply = pipe.fileHandleForReading.readDataToEndOfFile()
    peer.waitUntilExit()
    precondition(peer.terminationStatus == 0)
    var decoder = VehicleKeyFrameDecoder()
    var frames = try decoder.append(reply.prefix(3))
    precondition(frames.isEmpty)
    frames += try decoder.append(reply.dropFirst(3))
    let responses = try frames.map { frame -> String in
        guard case .encrypted(let payload) = frame else { fatalError("Unexpected vehicle reply") }
        return try phone.response(payload)
    }
    precondition(responses.count == 2 && responses[0] == "0;fixture;")
    precondition(VehicleKeyProtocol.acceptsConfiguration(responses[1]))
    precondition(!VehicleKeyProtocol.acceptsConfiguration("2;3;1"))
    precondition((try? phone.response(Data("AQID".utf8))) == nil)
}
print("iOS key diagnostics, protocol versions, certificates, fragmented authentication and configuration replies passed")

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

for valid in ["2;3;0", "2;3;00", "2;0;3", "2;00;3", "2;00;3;"] {
    precondition(VehicleKeyProtocol.acceptsConfiguration(valid))
}
for extra in ["0;2;2.0", "0;2;2.0.0;extra", "0;2;2.0.0;;"] {
    precondition(VehicleKeyReply.parse(extra) == .authenticated(locked: true))
}
precondition(VehicleKeyReply.parse("0;9;2.0.0") == .authenticated(locked: nil))
precondition(VehicleKeyProtocol.acceptsConfiguration("2;3;0;9"))
for invalid in ["0;", "0;;",
                "0;2\n", "0;2\r\n", "0;2\0", "1;A", "1;XX", "1;AB;CD", "1;" + String(repeating:"F", count:1026),
                "2;00;4", "2;3;", "2;3;00\0", "2; 0;3"] {
    precondition(VehicleKeyReply.parse(invalid) == .unknown)
}
for rejected in ["2;3;1", "2;17;3"] {
    precondition(VehicleKeyReply.parse(rejected) == .configuration(accepted: false))
}
precondition(VehicleKeyReply.parse("0;1;2.0.0;") == .authenticated(locked: false))
precondition(VehicleKeyReply.parse("0;2") == .authenticated(locked: true))
// Real area notification followed by a reject and a passive lock event. Neither
// an area event nor a passive lock event may confirm a manual lock request.
var radio = VehicleKeyFrameDecoder()
let area = Data([0xaa, 0xac, 2, 0, 0, 3, 2, 0, 0, 0, 7, 1])
var events = try radio.append(area.prefix(6))
precondition(events.isEmpty)
events += try radio.append(area.suffix(6) + [0xaa, 0xac, 2, 0, 0, 1, 2, 0, 0, 0, 7, 17,
                                              0xaa, 0xac, 2, 0, 0, 2, 3, 0, 0, 0, 7, 0, 2])
guard events.count == 3, case .area = events[0], case .rejected(17) = events[1],
      case .lockEvent(.lock, active: false) = events[2] else { fatalError("Unexpected event") }

let splitFrame = Data([0xaa, 0xab, 2, 0, 0, 0, 1, 2])
for boundary in 1..<splitFrame.count {
    var stream = VehicleKeyFrameDecoder()
    let firstPart = try stream.append(splitFrame.prefix(boundary))
    precondition(firstPart.isEmpty)
    stream.sendingLastChunk()
    let rest = try stream.append(splitFrame.dropFirst(boundary) + splitFrame)
    guard rest.count == 2, case .encrypted(_, current: false) = rest[0],
          case .encrypted(_, current: true) = rest[1] else { fatalError("Incorrect ACK boundary") }
}

for code: UInt8 in [3, 4, 7, 9, 17] {
    var attempt = VehicleKeyAuthentication()
    attempt.usingTicket = true
    precondition(attempt.rejected(code) && attempt.retry == .full && !attempt.usingTicket)
    precondition(!attempt.rejected(code))
    attempt.resume()
    precondition(!attempt.rejected(3) && !attempt.rejected(4) && !attempt.rejected(7))
    precondition(attempt.rejected(17) && attempt.retry == .busy)
    precondition(attempt.retry?.delay == 1.2 && attempt.retry?.nextMinor(9) == 9)
    attempt.resume()
    precondition(attempt.rejected(17) && attempt.retry == .delayedAlternate)
    precondition(attempt.retry?.delay == 0.8 && attempt.retry?.nextMinor(9) == 8)
    attempt.resume()
    precondition(!attempt.rejected(17))
    precondition(attempt.rejected(9) && attempt.retry == .alternate)
    precondition(attempt.retry?.delay == 0 && attempt.retry?.nextMinor(8) == 9)
    attempt.resume()
    precondition(!attempt.rejected(9) && !attempt.rejected(17))
}
for invalid in [nil, "", "0;1.00;04;21", "50;999.99;4;21", "50;1.00;255;1", "3;1.0;4;8",
                "50;1.00;7;10", "3;1.00;4;8;0", "1;1.00;04;256"] {
    precondition(VehicleKeyCalibration(invalid, modernCar:true, zone:.standard).text == "69;1.00;04;21")
}
precondition(VehicleKeyCalibration("60;1.50;05;08", modernCar:false, zone:.near).text == "56;2.00;04;16")
precondition(VehicleKeyCalibration("60;1.50;05;20", modernCar:true, zone:.near).text == "60;1.50;04;20")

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
let oldPhone = try VehicleKeyProtocol(vin: "TEST0000000000000", certificate: ecc)
let resume = try oldPhone.reconnect(ticket: "00112233", account: "driver", mode: both, modernCar: true,
    zone: .standard, calibration: nil, button: true, seconds: 79)
precondition(resume.suffix(16) == Data(SHA256.hash(data: resume.dropLast(16)).prefix(16)))
precondition((try? oldPhone.reconnect(ticket: "012", account: "driver", mode: both, modernCar: true,
    zone: .standard, calibration: nil, button: true, seconds: 79)) == nil)
precondition(VehicleKeyType(rawValue: 2) == nil)
precondition((try? material(other).certificate()) == nil)
precondition((try? material("AQID").certificate()) == nil)
precondition((try? material(sm, .ecc).certificate()) == nil)
precondition((try? material(old.publicKey).certificate()) == nil)

for minor: Int? in [nil, 8, 9] {
    var fixture = material(minor == nil ? sm : "-----BEGIN CERTIFICATE-----\n\(sm)\n-----END CERTIFICATE-----")
    if let minor {
        fixture = VehicleKeyMaterial(keyType: fixture.keyType, publicKey: fixture.publicKey,
            passwordCard: card, template: "a;owner;original;b;c;d;tail", signature: fixture.signature,
            protocolMinor: minor, calibration: "72;2.05;05;20")
    }
    let saved = try restored(fixture)
    precondition(saved.keyType == .sm)
    let certificate = try saved.certificate()
    let phone = try VehicleKeyProtocol(vin: "TEST0000000000000", certificate: certificate)
    let frame = try phone.authenticate(certificate, account: "driver", device: "phone", modernCar: true,
        profileMinor: saved.cloudMinor, calibration: saved.calibration, seconds: 77)
    let mode = VehicleKeyMode(autoUnlock: false, autoLock: false)
    let config = try phone.configuration(mode, modernCar: true, minor: saved.cloudMinor ?? 9, zone: .far,
        calibration: saved.calibration, button: saved.cloudMinor == 9, seconds: 78)
    let fast = try phone.reconnect(ticket: "01020304", account: "driver", mode: mode, modernCar: true, zone: .standard,
        calibration: nil, button: false, seconds: 79)
    let peer = Process()
    peer.executableURL = URL(fileURLWithPath: "/usr/bin/java")
    peer.arguments = ["-cp", CommandLine.arguments[1], "Peer", frame.base64EncodedString(), config.base64EncodedString(),
                      fast.base64EncodedString(), minor.map(String.init) ?? "legacy"]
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
        guard case .encrypted(let payload, current: true) = frame else { fatalError("Unexpected vehicle reply") }
        return try phone.response(payload)
    }
    precondition(responses.map(VehicleKeyReply.parse) == [.authenticated(locked: nil), .configuration(accepted: true),
        .authenticated(locked: true), .ticket("01020304"), .configuration(accepted: true)])
    precondition(VehicleKeyProtocol.acceptsConfiguration(responses[1]))
    precondition(!VehicleKeyProtocol.acceptsConfiguration("2;3;1"))
    precondition((try? phone.response(Data("AQID".utf8))) == nil)
}
print("iOS key diagnostics, protocol versions, certificates, fragmented authentication and configuration replies passed")

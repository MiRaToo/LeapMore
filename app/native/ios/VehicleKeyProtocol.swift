import CommonCrypto
import CryptoKit
import Foundation
import Security
import VehicleSM

enum VehicleKeyError: Error {
    case invalidCertificate, invalidFrame, encryption
}

extension VehicleKeyMaterial {
    func certificate() throws -> VehicleKeyCertificate {
        try VehicleKeyCertificate(publicKey: publicKey, passwordCard: passwordCard, template: template,
                                  signature: signature, keyType: keyType ?? .ecc)
    }
}

// Discovery only narrows candidates. Trust and persist the system UUID only
// after the encrypted vehicle response and configuration acknowledgement.
struct VehicleKeyDiscovery {
    private let vin: Data
    private let address: Data?

    // CoreBluetooth preserves short service UUIDs as well as the Bluetooth base form.
    static func protocolMinor(_ uuid: String) -> Int? {
        let value = uuid.uppercased()
        guard value.range(of: #"^(?:01[0-9A-F]{2}|000001[0-9A-F]{2}(?:-0000-1000-8000-00805F9B34FB)?)$"#,
                          options: .regularExpression) != nil else { return nil }
        return Int(value.prefix(8).suffix(2), radix: 16)
    }

    init(vin: String, address: String?) {
        self.vin = Data(vin.utf8)
        let parts = address?.split(separator: ":", omittingEmptySubsequences: false) ?? []
        let bytes = parts.compactMap { $0.count == 2 ? UInt8($0, radix: 16) : nil }
        self.address = parts.count == 6 && bytes.count == 6 && !bytes.allSatisfy({ $0 == 0 }) &&
            !bytes.allSatisfy({ $0 == 255 }) ? Data(bytes) : nil
    }

    func matches(name: String?, manufacturer: Data?, service: Data?) -> Bool {
        let payloads = [manufacturer.map { Data($0.dropFirst(2)) }, service].compactMap { $0 }
        let tokens = (name ?? "").uppercased().split { !$0.isLetter && !$0.isNumber }
        if vin.count == 17 && (tokens.contains { Data($0.utf8) == vin } ||
            payloads.contains { $0.range(of: vin) != nil }) { return true }
        guard let address else { return false }
        let bytes = address.map { String(format: "%02X", $0) }
        let hex = bytes.joined()
        let canonical = bytes.joined(separator: ":")
        if tokens.contains(where: { $0 == hex }) || name?.uppercased() == canonical { return true }
        let reversed = Data(address.reversed())
        return payloads.contains { data in
            if data.range(of: address) != nil || data.range(of: reversed) != nil { return true }
            let text = String(decoding: data, as: UTF8.self).uppercased()
            return text.contains(canonical) || text.split(whereSeparator: { !$0.isHexDigit }).contains { $0 == hex }
        }
    }
}

struct VehicleKeyCertificate {
    enum Peer {
        case ecc(P256.KeyAgreement.PublicKey)
        case sm(LMVehiclePoint)
    }
    let peer: Peer
    let passwordCard: Data
    let fields: [Substring]
    let proof: Data

    init(publicKey: String, passwordCard: String, template: String, signature: String, keyType: VehicleKeyType = .ecc) throws {
        guard (80...4096).contains(passwordCard.utf8.count), passwordCard.utf8.allSatisfy({ (32...126).contains($0) }),
              template.utf8.count <= 4096, signature.utf8.count <= 4096,
              let proof = Data(base64Encoded: signature), !proof.isEmpty else { throw VehicleKeyError.invalidCertificate }
        let fields = template.split(separator: ";", omittingEmptySubsequences: false)
        guard fields.count >= 6 else { throw VehicleKeyError.invalidCertificate }
        switch keyType {
        case .ecc:
            guard publicKey.utf8.count <= 128, let point = Data(base64Encoded: publicKey),
                  point.count == 65, point.first == 4 else { throw VehicleKeyError.invalidCertificate }
            peer = .ecc(try P256.KeyAgreement.PublicKey(x963Representation: point))
        case .sm:
            guard publicKey.utf8.count <= 65_536 else { throw VehicleKeyError.invalidCertificate }
            var body = publicKey.trimmingCharacters(in: .whitespacesAndNewlines)
            let begin = "-----BEGIN CERTIFICATE-----", end = "-----END CERTIFICATE-----"
            if body.hasPrefix(begin), body.hasSuffix(end) {
                body = String(body.dropFirst(begin.count).dropLast(end.count))
            }
            var point = LMVehiclePoint()
            guard let der = Data(base64Encoded: body.filter { !$0.isWhitespace }), !der.isEmpty,
                  der.withUnsafeBytes({ lm_sm_peer($0.bindMemory(to: UInt8.self).baseAddress, der.count, &point) })
            else { throw VehicleKeyError.invalidCertificate }
            peer = .sm(point)
        }
        self.passwordCard = Data(passwordCard.utf8)
        self.fields = fields
        self.proof = proof
    }
}

enum VehicleLockAction: UInt8 {
    case unlock = 1
    case lock = 2

    init(locked: Bool) { self = locked ? .lock : .unlock }
    var locked: Bool { self == .lock }
}

// Authentication and quick reconnect can use a vehicle-specific calibration.
// The separate settings write uses the model preset for the selected zone.
struct VehicleKeyCalibration {
    let reference: UInt8
    let scale: UInt16
    let unlock: UInt8
    let lock: UInt8

    init(_ cloud: String?, modernCar: Bool, zone: VehicleKeyZone) {
        let fallback = zone.distance(modernCar: modernCar)
        if let cloud, cloud.utf8.count <= 18,
           cloud.range(of: #"\A[0-9]{1,3};[0-9]{1,3}\.[0-9]{2};[0-9]{1,3};[0-9]{1,3}\z"#, options: .regularExpression) != nil {
            let values = cloud.split(separator: ";")
            if let base = UInt8(values[0]), base > 0,
               let factor = UInt16(values[1].filter { $0 != "." }), factor > 0,
               let near = UInt8(values[2]), near > 0,
               let far = UInt8(values[3]), Int(far) >= Int(near) + 4,
               zone == .standard || Int(far) >= Int(fallback) + 4 {
                reference = base
                scale = factor
                unlock = zone == .standard ? near : fallback
                lock = far
                return
            }
        }
        reference = modernCar ? 69 : 56
        scale = modernCar ? 100 : 200
        unlock = fallback
        lock = modernCar ? 21 : 16
    }

    var text: String {
        String(format: "%u;%u.%02u;%02u;%u", UInt32(reference), UInt32(scale / 100), UInt32(scale % 100),
               UInt32(unlock), UInt32(lock))
    }
    var bytes: [UInt8] { [reference, UInt8(truncatingIfNeeded: scale), UInt8(scale >> 8), unlock, lock] }
}

// Interpretation is phase-gated by the connection manager. A notification
// carrying a ticket, lock or area is never evidence of authentication.
enum VehicleKeyReply: Equatable {
    case authenticated(locked: Bool?)
    case ticket(String)
    case configuration(accepted: Bool)
    case unknown

    static func parse(_ text: String) -> Self {
        guard text.utf8.count <= 1027, text.utf8.allSatisfy({ $0 >= 32 && $0 != 127 }) else { return .unknown }
        var parts = text.split(separator: ";", omittingEmptySubsequences: false)
        if parts.last == "" { parts.removeLast() }
        guard parts.count >= 2, !parts[1].isEmpty else { return .unknown }
        switch parts[0] {
        case "0":
            // The vehicle may append firmware-specific fields. Only the status
            // field describes the lock, and unknown values must stay unknown.
            return .authenticated(locked: parts[1] == "2" ? true : parts[1] == "1" ? false : nil)
        case "1" where parts.count == 2:
            let token = String(parts[1])
            return validTicket(token) ? .ticket(token) : .unknown
        case "2" where parts.count >= 3:
            // Some vehicles put the result before the command, others after.
            guard parts[1] == "3" || parts[2] == "3" else { return .unknown }
            let result = parts[1] == "3" ? parts[2] : parts[1]
            guard (1...3).contains(result.utf8.count), result.utf8.allSatisfy({ (48...57).contains($0) }) else { return .unknown }
            return .configuration(accepted: result == "0" || result == "00")
        default: return .unknown
        }
    }

    static func validTicket(_ token: String) -> Bool {
        (2...1024).contains(token.utf8.count) && token.utf8.count.isMultiple(of: 2)
            && token.utf8.allSatisfy { (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0) }
    }
}

struct VehicleKeyAuthentication {
    enum Retry {
        case full, busy, alternate, delayedAlternate
        var delay: TimeInterval {
            switch self {
            case .full, .alternate: return 0
            case .busy: return 1.2
            case .delayedAlternate: return 0.8
            }
        }
        func nextMinor(_ minor: Int) -> Int {
            switch self {
            case .alternate, .delayedAlternate: return minor >= 9 ? 8 : 9
            case .full, .busy: return minor
            }
        }
    }
    var usingTicket = false
    private(set) var retry: Retry?
    private var busyRetries = 0
    private var retriedParameters = false

    mutating func rejected(_ code: UInt8) -> Bool {
        guard retry == nil else { return false }
        if usingTicket {
            usingTicket = false
            retry = .full
        } else if code == 17 && busyRetries < 2 {
            busyRetries += 1
            retry = busyRetries == 1 ? .busy : .delayedAlternate
        } else if code == 9 && !retriedParameters {
            retriedParameters = true
            retry = .alternate
        } else { return false }
        return true
    }

    mutating func resume() { retry = nil }
}

final class VehicleKeyProtocol {
    private let keyType: VehicleKeyType
    private let sessionID: UInt32
    private let publicKey: Data
    private var key: Data
    private var iv: Data

    init(vin: String, certificate: VehicleKeyCertificate) throws {
        var identity: UInt32 = 0
        guard SecRandomCopyBytes(kSecRandomDefault, MemoryLayout<UInt32>.size, &identity) == errSecSuccess else {
            throw VehicleKeyError.encryption
        }
        var selector = Self.littleEndian(identity)
        selector.append(contentsOf: vin.utf8.reversed())
        var digest: [UInt8]
        switch certificate.peer {
        case .ecc(let peer):
            keyType = .ecc
            let privateKey = P256.KeyAgreement.PrivateKey()
            let secret = try privateKey.sharedSecretFromKeyAgreement(with: peer)
            publicKey = privateKey.publicKey.x963Representation
            let offset = Int(Array(SHA256.hash(data: selector))[0] >> 4) * 5
            var hash = SHA256()
            hash.update(data: certificate.passwordCard[offset..<offset + 5])
            secret.withUnsafeBytes { hash.update(bufferPointer: $0) }
            digest = Array(hash.finalize())
        case .sm(var peer):
            keyType = .sm
            var local = [UInt8](repeating: 0, count: 65)
            var shared = [UInt8](repeating: 0, count: 32)
            defer { shared.resetBytes(in: shared.indices) }
            guard lm_sm_exchange(&peer, &local, &shared) else { throw VehicleKeyError.encryption }
            publicKey = Data(local)
            digest = [UInt8](repeating: 0, count: 32)
            lm_sm_digest(Array(selector), selector.count, &digest)
            let offset = Int(digest[0] >> 4) * 5
            var input = Array(certificate.passwordCard[offset..<offset + 5]) + shared
            defer { input.resetBytes(in: input.indices) }
            lm_sm_digest(input, input.count, &digest)
        }
        defer { digest.resetBytes(in: digest.indices) }
        sessionID = identity
        key = Self.hex(digest.prefix(8))
        iv = Self.hex(digest.suffix(8))
    }

    deinit {
        key.resetBytes(in: key.indices)
        iv.resetBytes(in: iv.indices)
    }

    func authenticate(_ certificate: VehicleKeyCertificate, account: String, device: String, modernCar: Bool,
                      mode: VehicleKeyMode? = nil, zone: VehicleKeyZone = .standard,
                      profileMinor: Int? = nil, calibration: String? = nil, seconds: UInt64) throws -> Data {
        guard !account.isEmpty, !device.isEmpty, !account.contains(";"), !device.contains(";") else {
            throw VehicleKeyError.invalidCertificate
        }
        // Old installations have neither hint. Preserve their exact wire format.
        var fields = profileMinor == nil ? Array(certificate.fields.prefix(6)) : certificate.fields
        fields[1] = account[...]
        fields[2] = device[...]
        let settings = VehicleKeyCalibration(calibration, modernCar: modernCar, zone: zone)
        let lock = mode?.autoLock == true ? 1 : 0
        let unlock = mode?.autoUnlock == true ? 1 : 0
        let flags = profileMinor == 8 ? "\(unlock);\(lock)" : "1;\(lock);\(unlock);\(profileMinor == 9 ? 1 : 0)"
        let text = Data("\(seconds);\(fields.joined(separator: ";"));\(settings.text);\(flags);".utf8)
        var plaintext = Self.littleEndian(UInt32(text.count))
        defer { plaintext.resetBytes(in: plaintext.indices) }
        plaintext.append(text)
        plaintext.append(certificate.proof)
        let ciphertext = try crypt(plaintext, operation: CCOperation(kCCEncrypt)).base64EncodedData()
        let length = 4 + publicKey.count + ciphertext.count + 2
        guard let size = UInt16(exactly: length) else { throw VehicleKeyError.invalidCertificate }
        var frame = Data([0xaa, 0xae])
        frame.append(Self.littleEndian(size))
        frame.append(Self.littleEndian(sessionID))
        frame.append(publicKey)
        frame.append(ciphertext)
        frame.append(contentsOf: [1, 9])
        return frame
    }

    func command(_ action: VehicleLockAction, seconds: UInt64) throws -> Data {
        var body = Self.littleEndian(seconds)
        body.append(action.rawValue)
        return try businessFrame(body)
    }

    // A ticket changes only the initial request. The response still uses the
    // new session and must pass the same authentication and configuration gates.
    func reconnect(ticket: String, account: String, mode: VehicleKeyMode?, modernCar: Bool, zone: VehicleKeyZone,
                   calibration: String?, button: Bool, seconds: UInt64) throws -> Data {
        guard VehicleKeyReply.validTicket(ticket), !account.isEmpty, !account.contains(";"),
              let count = UInt16(exactly: account.utf8.count) else { throw VehicleKeyError.invalidCertificate }
        var body = Self.littleEndian(seconds)
        defer { body.resetBytes(in: body.indices) }
        var remainder = ticket[...]
        while !remainder.isEmpty {
            guard let byte = UInt8(remainder.prefix(2), radix: 16) else { throw VehicleKeyError.invalidCertificate }
            body.append(byte)
            remainder = remainder.dropFirst(2)
        }
        body.append(contentsOf: VehicleKeyCalibration(calibration, modernCar: modernCar, zone: zone).bytes)
        body.append(contentsOf: [1, mode?.autoLock == true ? 1 : 0, mode?.autoUnlock == true ? 1 : 0, button ? 1 : 0])
        body.append(Self.littleEndian(count))
        body.append(contentsOf: account.utf8)
        let payload = try crypt(body, operation: CCOperation(kCCEncrypt)).base64EncodedData()
        guard let length = UInt16(exactly: 4 + publicKey.count + payload.count + 2 + 16) else {
            throw VehicleKeyError.invalidCertificate
        }
        var frame = Data([0xaa, 0xee])
        frame.append(Self.littleEndian(length))
        frame.append(Self.littleEndian(sessionID))
        frame.append(publicKey)
        frame.append(payload)
        frame.append(contentsOf: [1, 9])
        var digest = [UInt8](repeating: 0, count: 32)
        switch keyType {
        case .sm: lm_sm_digest(Array(frame), frame.count, &digest)
        case .ecc: digest = Array(SHA256.hash(data: frame))
        }
        frame.append(contentsOf: digest.prefix(16))
        return frame
    }

    func configuration(_ mode: VehicleKeyMode, modernCar: Bool, minor: Int, zone: VehicleKeyZone = .standard,
                       calibration: String? = nil, button: Bool = false, seconds: UInt64) throws -> Data {
        try businessFrame(Self.configurationBody(mode, modernCar: modernCar, minor: minor, zone: zone,
                                                 calibration: calibration, button: button, seconds: seconds))
    }

    static func configurationBody(_ mode: VehicleKeyMode, modernCar: Bool, minor: Int,
                                  zone: VehicleKeyZone = .standard, calibration: String? = nil,
                                  button: Bool = false, seconds: UInt64) -> Data {
        var body = littleEndian(seconds)
        body.append(3)
        body.append(contentsOf: VehicleKeyCalibration(calibration, modernCar: modernCar, zone: zone).bytes)
        let unlock: UInt8 = mode.autoUnlock ? 1 : 0
        let lock: UInt8 = mode.autoLock ? 1 : 0
        body.append(contentsOf: minor < 9 ? [unlock, lock] : [mode.automatic || button ? 1 : 0, lock, unlock, button ? 1 : 0])
        return body
    }

    static func acceptsConfiguration(_ response: String) -> Bool {
        VehicleKeyReply.parse(response) == .configuration(accepted: true)
    }

    private func businessFrame(_ body: Data) throws -> Data {
        var plaintext = Data([Self.crc(body)])
        defer { plaintext.resetBytes(in: plaintext.indices) }
        plaintext.append(body)
        let ciphertext = try crypt(plaintext, operation: CCOperation(kCCEncrypt)).base64EncodedData()
        var frame = Data([0xaa, 0xab])
        frame.append(Self.littleEndian(UInt32(ciphertext.count)))
        frame.append(ciphertext)
        return frame
    }

    func response(_ payload: Data) throws -> String {
        guard let encrypted = Data(base64Encoded: payload) else { throw VehicleKeyError.invalidFrame }
        var plain = try crypt(encrypted, operation: CCOperation(kCCDecrypt))
        defer { plain.resetBytes(in: plain.indices) }
        guard let text = String(data: plain, encoding: .utf8) else { throw VehicleKeyError.invalidFrame }
        return text
    }

    private func crypt(_ data: Data, operation: CCOperation) throws -> Data {
        var output = Data(count: data.count + kCCBlockSizeAES128)
        let capacity = output.count
        var written = 0
        let status = output.withUnsafeMutableBytes { destination in
            data.withUnsafeBytes { source in
                key.withUnsafeBytes { keyBytes in
                    iv.withUnsafeBytes { ivBytes in
                        if keyType == .sm {
                            return lm_sm_crypt(operation == CCOperation(kCCEncrypt), keyBytes.baseAddress,
                                ivBytes.baseAddress, source.baseAddress, data.count, destination.baseAddress,
                                capacity, &written) ? Int32(kCCSuccess) : Int32(kCCDecodeError)
                        }
                        return CCCrypt(operation, CCAlgorithm(kCCAlgorithmAES), CCOptions(kCCOptionPKCS7Padding),
                                keyBytes.baseAddress, key.count, ivBytes.baseAddress, source.baseAddress, data.count,
                                destination.baseAddress, capacity, &written)
                    }
                }
            }
        }
        guard status == kCCSuccess else { throw VehicleKeyError.encryption }
        output.count = written
        return output
    }

    private static func hex(_ bytes: ArraySlice<UInt8>) -> Data {
        let digits = Array("0123456789abcdef".utf8)
        return Data(bytes.flatMap { [digits[Int($0 >> 4)], digits[Int($0 & 15)]] })
    }

    private static func littleEndian<T: FixedWidthInteger>(_ value: T) -> Data {
        withUnsafeBytes(of: value.littleEndian) { Data($0) }
    }

    private static func crc(_ data: Data) -> UInt8 {
        var result: UInt8 = 0
        for byte in data {
            result ^= byte
            for _ in 0..<8 {
                let carry = result & 0x80
                result = (result << 1) ^ (carry == 0 ? 0 : 0x07)
            }
        }
        return result
    }
}

enum VehicleKeyFrame {
    case encrypted(Data, current: Bool)
    case rejected(UInt8)
    case area
    case lockEvent(VehicleLockAction, active: Bool)
}

struct VehicleKeyFrameDecoder {
    private static let maximumFrame = 65_539
    private var buffer: [UInt8] = []
    private var priorBytes = 0

    // A split notification may start before the request and finish after it.
    // Keep it decodable (it might be a new ticket), but not as an ACK.
    mutating func sendingLastChunk() { priorBytes = buffer.count }

    mutating func append(_ bytes: Data) throws -> [VehicleKeyFrame] {
        guard bytes.count <= 512, buffer.count + bytes.count <= Self.maximumFrame + 512 else { throw VehicleKeyError.invalidFrame }
        buffer.append(contentsOf: bytes)
        var frames: [VehicleKeyFrame] = []
        var start = 0
        while buffer.count - start >= 2 {
            let type = buffer[start + 1]
            guard buffer[start] == 0xaa, type == 0xab || type == 0xac else {
                start += 1
                continue
            }
            let header = type == 0xab ? 6 : 10
            guard buffer.count - start >= header else { break }
            let lengthStart = start + header - 4
            let size = (0..<4).reduce(0) { $0 | (Int(buffer[lengthStart + $1]) << ($1 * 8)) }
            guard (1...Self.maximumFrame - header).contains(size) else {
                start += 1
                continue
            }
            let end = start + header + size
            guard buffer.count >= end else { break }
            let payload = start + header
            let current = start >= priorBytes
            if type == 0xab {
                frames.append(.encrypted(Data(buffer[payload..<end]), current: current))
            } else if buffer[start + 5] == 1, current {
                frames.append(.rejected(buffer[end - 1]))
            } else if buffer[start + 5] == 3, size >= 2 {
                frames.append(.area)
            } else if buffer[start + 5] == 2, size >= 3, let action = VehicleLockAction(rawValue: buffer[payload + 2]) {
                frames.append(.lockEvent(action, active: current && buffer[payload + 1] == 1))
            }
            start = end
        }
        if start > 0 {
            buffer.removeFirst(start)
            priorBytes = max(0, priorBytes - start)
        }
        return frames
    }
}

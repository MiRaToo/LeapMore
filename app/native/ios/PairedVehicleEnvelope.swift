import Foundation
import CryptoKit
import Security

/// The installation signer never enters Capacitor, an App Group or a backup.
/// On device it lives in the Secure Enclave. Simulators use their own Keychain.
struct PairedVehicleSigner {
    let registration, installation: String
    fileprivate let key: SecKey

    init(_ key: SecKey) throws {
        guard let publicKey = SecKeyCopyPublicKey(key), let raw = SecKeyCopyExternalRepresentation(publicKey, nil) as Data?
        else { throw PhoneApproval.Failure.unavailable }
        let encoded = try P256.Signing.PublicKey(x963Representation: raw).derRepresentation
        self.key = key
        registration = encoded.base64EncodedString()
        installation = String(PhoneApproval.hash(encoded).prefix(32))
    }

    #if os(iOS)
    private static let protection = NSLock()
    static func current(create: Bool = false) throws -> Self {
        protection.lock()
        defer { protection.unlock() }
        let name = "com.leapmore.app.paired.approval.v1"
        let store = UserDefaults.standard
        let saved = store.string(forKey: name)
        guard create || saved != nil else { throw PhoneApproval.Failure.unavailable }
        let id = saved ?? PhoneApproval.uuid
        let tag = Data((name + "." + id).utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey, kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeyClass as String: kSecAttrKeyClassPrivate, kSecAttrApplicationTag as String: tag,
            kSecReturnRef as String: true, kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecSuccess, let item, CFGetTypeID(item) == SecKeyGetTypeID() {
            return try Self(item as! SecKey)
        }
        guard create, status == errSecItemNotFound else { throw PhoneApproval.Failure.unavailable }
        var attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits as String: 256
        ]
        var options: [String: Any] = [kSecAttrIsPermanent as String: true, kSecAttrApplicationTag as String: tag]
        #if targetEnvironment(simulator)
        options[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        #else
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
                                                         .privateKeyUsage, nil) else { throw PhoneApproval.Failure.unavailable }
        attributes[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave
        options[kSecAttrAccessControl as String] = access
        #endif
        attributes[kSecPrivateKeyAttrs as String] = options
        guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, nil) else { throw PhoneApproval.Failure.unavailable }
        store.set(id, forKey: name)
        return try Self(key)
    }
    #endif
}

// One local recipient per operation. Only the compact, authenticated response
// defined by app_phone_keys is accepted, and only once. Never log its contents.
final class PairedVehicleEnvelope {
    private var key: SecKey?
    private let recipient: String
    init() throws {
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeRSA, kSecAttrKeySizeInBits as String: 2048
        ]
        guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, nil),
              let publicKey = SecKeyCopyPublicKey(key),
              let encoded = SecKeyCopyExternalRepresentation(publicKey, nil) as Data?
        else { throw PhoneApproval.Failure.unavailable }
        self.key = key
        // The server accepts the standard PKCS#1 DER public key returned by Security.
        recipient = encoded.base64EncodedString()
    }

    func proof(_ pending: PhoneApproval.Request, receipt: String, grant: String,
               previous: String, signer: PairedVehicleSigner) throws -> PhoneApproval.Object {
        try PhoneApproval.require(PhoneApproval.validID(receipt) && PhoneApproval.validID(grant) &&
                                  receipt != pending.request && grant != receipt && grant != pending.request)
        let fields = ["LeapMore/C10/1", pending.purpose, pending.request, grant, receipt, previous, recipient]
        let message = Data(fields.joined(separator: "\n").utf8)
        guard let signature = SecKeyCreateSignature(signer.key, .ecdsaSignatureMessageX962SHA256,
                                                   message as CFData, nil) as Data? else { throw PhoneApproval.Failure.unavailable }
        return ["vehicle_ref": pending.pair.ref, "purpose": pending.purpose, "request_id": pending.request,
                "grant_id": grant, "receipt_id": receipt, "previous": previous, "recipient": recipient,
                "signature": signature.base64EncodedString()]
    }

    private static func decode(_ element: Substring) throws -> Data {
        let value = element.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        guard !value.isEmpty, !element.contains("+"), !element.contains("/"), !value.contains("=") else {
            throw PhoneApproval.Failure.mismatch
        }
        let padded = value + String(repeating: "=", count: (4 - value.utf8.count % 4) % 4)
        guard let data = Data(base64Encoded: padded), data.base64EncodedString() == padded else { throw PhoneApproval.Failure.mismatch }
        return data
    }

    func open(_ response: PhoneApproval.Object) throws -> PhoneApproval.Object {
        guard let key else { throw PhoneApproval.Failure.mismatch }
        self.key = nil
        guard response.count == 1, let sealed = response["sealed"] as? String, sealed.utf8.count <= 48 * 1024
        else { throw PhoneApproval.Failure.mismatch }
        let parts = sealed.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 5, try Self.decode(parts[0]) == Data(#"{"alg":"RSA-OAEP-256","enc":"A256GCM"}"#.utf8)
        else { throw PhoneApproval.Failure.mismatch }
        let wrapped = try Self.decode(parts[1]), iv = try Self.decode(parts[2])
        let data = try Self.decode(parts[3]), tag = try Self.decode(parts[4])
        guard wrapped.count == SecKeyGetBlockSize(key), iv.count == 12, tag.count == 16, data.count <= 32768,
              var secret = SecKeyCreateDecryptedData(key, .rsaEncryptionOAEPSHA256, wrapped as CFData, nil) as Data?,
              secret.count == 32 else { throw PhoneApproval.Failure.mismatch }
        defer { secret.resetBytes(in: 0..<secret.count) }
        let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: iv), ciphertext: data, tag: tag)
        var plain = try AES.GCM.open(box, using: SymmetricKey(data: secret), authenticating: Data(parts[0].utf8))
        defer { plain.resetBytes(in: 0..<plain.count) }
        guard let result = try JSONSerialization.jsonObject(with: plain) as? PhoneApproval.Object else { throw PhoneApproval.Failure.mismatch }
        return result
    }
}

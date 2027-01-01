import Capacitor
@preconcurrency import CoreBluetooth
import CoreLocation
import Foundation
import Security
import UIKit

@objc(VehicleBluetoothPlugin)
final class VehicleBluetoothPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "VehicleBluetoothPlugin"
    let jsName = "VehicleBluetooth"
    let pluginMethods: [CAPPluginMethod] = ["getSession", "getKeyDiagnostics", "enrollKey", "connectKey", "selectKeyDevice", "disconnectKey", "setLock", "getPassiveKey", "setKeyZone", "disableKey"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    @MainActor static func bootstrap() { IOSVehicleKeyConnection.shared.resume() }

    // No CBCentralManager or account login is needed to inspect saved metadata.
    @MainActor static func pausedKeyStatus(scope: String, vehicle: String) -> String {
        guard !BluetoothKeyIdentity.hasDirectSession,
              let vin = BackendTransport.diagnosticVehicleVIN(account: scope, vehicle: vehicle) else { return "unknown" }
        return VehicleKeyEnrollment.pausedStatus(for: vin)
    }

    @MainActor static func pauseForBackend(next: String?) -> Bool { IOSVehicleKeyConnection.shared.changingBackend(next) }
    @MainActor static func accountChanged() { IOSVehicleKeyConnection.shared.checkAuthorization() }
    @MainActor static func accountSignedOut() {
        IOSVehicleKeyConnection.shared.accountSignedOut()
        VehicleKeyTrace.clear()
    }

    @MainActor private var connection: IOSVehicleKeyConnection {
        let connection = IOSVehicleKeyConnection.shared
        connection.observer = self
        return connection
    }

    fileprivate func publish(_ event: String, _ data: [String: Any]) { notifyListeners(event, data: data) }

    @objc func getPassiveKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.getPassiveKey(call) }
    }

    @objc func setKeyZone(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.setKeyZone(call) }
    }

    @objc func disableKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.disableKey(call) }
    }

    @objc func getSession(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.getSession(call) }
    }

    @objc func getKeyDiagnostics(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard !BluetoothKeyIdentity.hasBackend, let account = call.getString("accountId"), let vin = call.getString("vin") else {
                call.reject("未选择车辆。")
                return
            }
            call.resolve(["runs": VehicleKeyTrace.runs(account: account, vin: vin)])
        }
    }

    @objc func enrollKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.enroll(call) }
    }

    @objc func connectKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.connect(call) }
    }

    @objc func selectKeyDevice(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.select(call) }
    }

    @objc func disconnectKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.disconnect(call) }
    }

    @objc func setLock(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.setLock(call) }
    }
}

@objc(DelegatedVehicleBluetoothPlugin)
final class DelegatedVehicleBluetoothPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "DelegatedVehicleBluetoothPlugin"
    let jsName = "DelegatedVehicleBluetooth"
    let pluginMethods: [CAPPluginMethod] = ["registration", "beginAuthorization", "finishAuthorization", "cancelAuthorization",
        "suspendAuthorization", "getPassiveKey", "getSession", "connectKey", "selectKeyDevice", "disconnectKey",
        "setLock", "setKeyZone", "disableKey", "getKeyDiagnostics"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    fileprivate func publish(_ event: String, _ data: [String: Any]) { notifyListeners(event, data: data) }
    @MainActor private var connection: IOSVehicleKeyConnection {
        let manager = IOSVehicleKeyConnection.shared
        manager.pairedObserver = self
        return manager
    }

    @objc func registration(_ call: CAPPluginCall) {
        PairedVehicleDevice.worker.async {
            do {
                let registration = try PairedVehicleSigner.current(create: true).registration
                call.resolve(["publicKey": registration])
            } catch { call.reject("请解锁手机后重新配对。", "phone_binding_required") }
        }
    }
    @objc func beginAuthorization(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.beginAuthorization(call) }
    }
    @objc func finishAuthorization(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.finishAuthorization(call) }
    }
    @objc func cancelAuthorization(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.cancelAuthorization(call) }
    }
    @objc func suspendAuthorization(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.suspendAuthorization(call) }
    }
    @objc func getKeyDiagnostics(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let scope = call.getString("accountId"), let vin = call.getString("vin"),
                  (try? PairedVehicleDevice.pair(scope, nil, vin)) != nil else { call.reject("无法核对配对车辆。"); return }
            call.resolve(["runs": VehicleKeyTrace.runs(account: scope, vin: vin)])
        }
    }
    @objc func getPassiveKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.getPassiveKey(call, paired: true) }
    }
    @objc func getSession(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.getSession(call, paired: true) }
    }
    @objc func connectKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.connect(call, paired: true) }
    }
    @objc func selectKeyDevice(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.select(call, paired: true) }
    }
    @objc func disconnectKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.disconnect(call, paired: true) }
    }
    @objc func setLock(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.setLock(call, paired: true) }
    }
    @objc func setKeyZone(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.setKeyZone(call, paired: true) }
    }
    @objc func disableKey(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.connection.pauseKey(call) }
    }
}

private extension BluetoothKeyIdentity {
    init?(_ call: CAPPluginCall) {
        guard let account = call.getString("accountId"), account.range(of: #"^[a-zA-Z0-9_-]{1,80}$"#, options: .regularExpression) != nil,
              let device = call.getString("deviceId"), device.range(of: #"^[a-zA-Z0-9_-]{1,128}$"#, options: .regularExpression) != nil,
              let vin = call.getString("vin"), vin.range(of: #"^[A-HJ-NPR-Z0-9]{17}$"#, options: .regularExpression) != nil else { return nil }
        self.account = account
        self.device = device
        self.vin = vin
        if call.getBool("sharedKey") == true {
            guard let expiry = Self.vehicle(account, device, vin)?.shareExpiresAt else { return nil }
            shareExpiresAt = expiry
        } else {
            shareExpiresAt = nil
        }
    }

    func matches(_ call: CAPPluginCall) -> Bool {
        call.getString("accountId") == account && call.getString("vin") == vin
    }

    // Check the vault slot without reading the backend token. A service pairing
    // can suspend a direct key but can never authorize one.
    static var hasBackend: Bool {
        SecItemCopyMatching(DirectQuickVault.appQuery("leapmore-backend") as CFDictionary, nil) != errSecItemNotFound
    }

    static var hasDirectSession: Bool {
        SecItemCopyMatching(DirectQuickVault.appQuery("leapmotor-session") as CFDictionary, nil) == errSecSuccess
    }

    private static func vehicle(_ account: String, _ device: String, _ vin: String) -> Session.Vehicle? {
        guard !hasBackend else { return nil }
        var query = DirectQuickVault.appQuery("leapmotor-session")
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return vehicle(account, device, vin, sessionData: data)
    }

    var isCurrent: Bool { isCurrent(at: Date().timeIntervalSince1970 * 1000) }

    var isAuthorized: Bool {
        authorized(by: Self.vehicle(account, device, vin), at: Date().timeIntervalSince1970 * 1000)
    }
}

private extension VehicleKeyMaterial {
    init?(_ call: CAPPluginCall) {
        guard let raw = call.getInt("keyType"), let type = VehicleKeyType(rawValue: raw) else { return nil }
        self.init(keyType: type, publicKey: call.getString("ecdhPublicKey") ?? "",
                  passwordCard: call.getString("passwordCard") ?? "", template: call.getString("plainText") ?? "",
                  signature: call.getString("signResult") ?? "", address: call.getString("address"),
                  protocolMinor: call.getInt("protocolMinor"), calibration: call.getString("calibration"))
    }
}

private extension VehicleKeyEnrollment {
    func matches(_ call: CAPPluginCall, paired: Bool, writing: Bool = false) -> Bool {
        guard paired == (approval != nil), call.getString("accountId") == visibleAccount,
              call.getString("vin") == identity.vin else { return false }
        return !paired || !writing || call.getString("grantId") == approval?.grantId
    }

    private static let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.leapmore.app.passive-bluetooth-key", kSecAttrAccount as String: "enrollment"]

    static func load() -> Self? { try? read() }

    static func pausedStatus(for vin: String) -> String {
        var query = Self.query
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return "none" }
        guard status == errSecSuccess, let data = result as? Data,
              let metadata = try? JSONDecoder().decode(PausedKeyMetadata.self, from: data) else { return "unknown" }
        return metadata.status(for: vin, at: Date().timeIntervalSince1970 * 1000)
    }

    static func read() throws -> Self? {
        var query = Self.query
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw VehicleKeyError.invalidCertificate }
        return try JSONDecoder().decode(Self.self, from: data)
    }

    func save() throws {
        let update: [String: Any] = [kSecValueData as String: try JSONEncoder().encode(self),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let existing = SecItemUpdate(Self.query as CFDictionary, update as CFDictionary)
        let status = existing == errSecItemNotFound ?
            SecItemAdd(Self.query.merging(update) { _, new in new } as CFDictionary, nil) : existing
        guard status == errSecSuccess else { throw VehicleKeyError.invalidCertificate }
    }

    static func remove() -> Bool {
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}

// CoreBluetooth delivers both delegates on the main queue passed to CBCentralManager.
@MainActor
private final class IOSVehicleKeyConnection: NSObject, @preconcurrency CBCentralManagerDelegate, @preconcurrency CBPeripheralDelegate, @preconcurrency CLLocationManagerDelegate {
    static let shared = IOSVehicleKeyConnection()
    weak var observer: VehicleBluetoothPlugin?
    weak var pairedObserver: DelegatedVehicleBluetoothPlugin?

    private static let service = CBUUID(string: "FFFE")
    private static let data = CBUUID(string: "FFF2")

    private enum Phase: String {
        case starting, retrieving, scanning, choosing, connecting, discovering, subscribing, authenticating, configuring, ready
    }

    private struct Candidate {
        let peripheral: CBPeripheral
        let name: String
        let signal: Int
        let minor: Int?
    }

    private struct PendingAction {
        let call: CAPPluginCall
        let action: VehicleLockAction
        var confirmed = false
    }

    private final class Link {
        let identity: BluetoothKeyIdentity
        var approval: PairedVehicleLease?
        let id: String
        let modernCar: Bool
        let savedPeripheral: UUID?
        let restoring: Bool
        var manualSearch: Bool
        var usingSavedPeripheral = false
        var scanDeadline: TimeInterval = 0
        let discovery: VehicleKeyDiscovery?
        let material: VehicleKeyMaterial
        let mode: VehicleKeyMode
        var zone: VehicleKeyZone
        let crypto: VehicleKeyProtocol
        let trace: VehicleKeyTrace
        var certificate: VehicleKeyCertificate?
        var minor: Int
        let preferredMinor: Int?
        var profileMinor: Int { minor < 9 ? 8 : 9 }
        var switchedVersion = false
        var authenticationAttempt = 0
        var configurationConfirmed = false
        var configurationIssue: String?
        var phase = Phase.starting
        var connecting: CAPPluginCall?
        var pending: PendingAction?
        var candidates: [UUID: Candidate] = [:]
        var transport = VehicleKeyTransport()
        var peripheral: CBPeripheral?
        var characteristic: CBCharacteristic?
        var decoder = VehicleKeyFrameDecoder()
        var receivedNotification = false
        var locked: Bool?
        var authenticated = false
        var authentication = VehicleKeyAuthentication()
        var ticket: String?
        var retryScheduled = false
        var outgoing: Data?
        var offset = 0
        var lastCommand = -Double.infinity
        var requestSent: Bool { outgoing == nil || outgoing?.count == offset }

        init(identity: BluetoothKeyIdentity, id: String, material: VehicleKeyMaterial, mode: VehicleKeyMode,
             modernCar: Bool, previous: VehicleKeyEnrollment, call: CAPPluginCall?) throws {
            self.identity = identity
            self.approval = previous.approval
            self.id = id
            self.material = material
            self.mode = mode
            self.zone = previous.preferredZone
            self.modernCar = modernCar
            self.restoring = call == nil
            self.manualSearch = call?.getBool("rescan") == true
            self.savedPeripheral = previous.peripheral
            self.discovery = previous.peripheral == nil && previous.pending == true
                ? VehicleKeyDiscovery(vin: identity.vin, address: material.address) : nil
            self.preferredMinor = previous.acceptedMinor ?? material.cloudMinor
            self.minor = previous.negotiatedMinor(advertised: nil)
            let certificate = try material.certificate()
            self.certificate = certificate
            self.crypto = try VehicleKeyProtocol(vin: identity.vin, certificate: certificate)
            self.connecting = call
            self.trace = VehicleKeyTrace(account: previous.visibleAccount, vin: identity.vin, automatic: call == nil)
        }

        var background: Bool {
            phase == .ready ? configurationConfirmed : restoring
        }

        var readback: [String: Any] {
            ["vin": identity.vin, "accountId": approval?.scope ?? identity.account, "sessionId": id,
             "locked": locked.map { $0 as Any } ?? NSNull()]
        }

        var status: [String: Any] {
            var result = readback
            result["connected"] = true
            result["authenticated"] = true
            result["features"] = ["key"]
            var passive: [String: Any] = ["enabled": true, "paused": false, "pending": false,
                "configurationPending": !configurationConfirmed, "zone": zone.rawValue,
                "autoUnlock": mode.autoUnlock, "autoLock": mode.autoLock]
            if let configurationIssue { passive["configurationIssue"] = configurationIssue }
            if let approval {
                passive["grantId"] = approval.grantId
                passive["validUntil"] = approval.validUntil
            }
            result["passiveKey"] = passive
            return result
        }
    }

    private var central: CBCentralManager?
    private var link: Link? {
        didSet { link?.trace.note("开始连接蓝牙钥匙") }
    }
    private var enrollment = VehicleKeyEnrollment.load() {
        didSet { updateLocationWake() }
    }
    private var locationWake: CLLocationManager?
    private var monitoringLocation = false
    private var connectionIssue = false
    private var pauseWritePending = false
    private var timeout: DispatchWorkItem?
    private var deadlineID: UUID?
    private var shareExpiry: Timer?
    private var authorization: PhoneApproval.Request?
    private var finishing: Progress?
    private var review: Progress?
    private var reviewTimer: Timer?
    private var validated: PairedVehicleLease?
    private var reconnect: Task<Void, Never>?
    private var discardedPeripherals: [CBPeripheral] = []
    private var foreground: Bool { UIApplication.shared.applicationState == .active }

    private override init() {
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(backgrounded), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(resume), name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(checkAuthorization(_:)), name: UIApplication.significantTimeChangeNotification, object: nil)
    }

    private func notify(_ event: String, _ data: [String: Any]) {
        if event == "sessionChanged" || enrollment?.approval == nil { observer?.publish(event, data) }
        if event == "sessionChanged" || enrollment?.approval != nil { pairedObserver?.publish(event, data) }
    }

    private func advance(_ link: Link, to phase: Phase) {
        guard self.link === link else { return }
        link.phase = phase
        if link.connecting != nil {
            notify("keyProgress", ["sessionId": link.id, "stage": phase.rawValue])
        }
    }

    // Significant changes only give the Bluetooth central a chance to resume.
    // Coordinates are never inspected, retained or used to decide a lock action.
    private func updateLocationWake(request: Bool = false) {
        let eligible = enrollment.map { $0.needsLocationWake &&
            authorized($0.identity, restoring: true) } == true
        guard (eligible || request), CLLocationManager.significantLocationChangeMonitoringAvailable() else {
            if monitoringLocation { locationWake?.stopMonitoringSignificantLocationChanges() }
            monitoringLocation = false
            return
        }
        let manager = locationWake ?? CLLocationManager()
        if locationWake == nil {
            locationWake = manager
            manager.delegate = self
        }
        if request && foreground && manager.authorizationStatus == .notDetermined {
            manager.requestAlwaysAuthorization()
        }
        let shouldMonitor = eligible && manager.authorizationStatus == .authorizedAlways
        guard shouldMonitor != monitoringLocation else { return }
        monitoringLocation = shouldMonitor
        if shouldMonitor { manager.startMonitoringSignificantLocationChanges() }
        else { manager.stopMonitoringSignificantLocationChanges() }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        updateLocationWake()
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard monitoringLocation, manager.authorizationStatus == .authorizedAlways else { return }
        resume()
    }

    @objc func resume() {
        if enrollment == nil { enrollment = VehicleKeyEnrollment.load() }
        checkAuthorization()
        reviewIfNeeded()
        updateLocationWake()
        guard enrollment?.canReconnect == true else { return }
        prepareCentral()
        restoreConnection()
    }

    private func prepareCentral() {
        guard central == nil else { return }
        central = CBCentralManager(delegate: self, queue: .main, options: [
            CBCentralManagerOptionShowPowerAlertKey: false,
            CBCentralManagerOptionRestoreIdentifierKey: "com.leapmore.app.vehicle-key"
        ])
    }

    @objc private func backgrounded() {
        cancelPending()
        if link?.background == false { close("请保持 App 在前台完成车端设置。") }
    }

    func changingBackend(_ value: String?) -> Bool {
        if let authorization, !PairedVehicleDevice.matches(authorization.pair, next: value) { cancelPending() }
        do { if enrollment == nil { enrollment = try VehicleKeyEnrollment.read() } } catch { return false }
        guard let saved = enrollment, saved.paused != true else { return flushPause() }
        if let lease = saved.approval {
            if let pair = try? PairedVehicleDevice.pair(lease.scope, lease.ref, saved.identity.vin), pair.matches(saved),
               lease.binding == pair.binding, PairedVehicleDevice.matches(pair, next: value, existingKey: true) { return true }
        } else if value == nil { return true }
        return pauseForBackend()
    }

    @discardableResult private func flushPause() -> Bool {
        guard pauseWritePending else { return true }
        guard let enrollment,
              enrollment.persistPause(read: VehicleKeyEnrollment.read, save: { try $0.save() }) else { return false }
        pauseWritePending = false
        return true
    }

    @discardableResult private func pauseForBackend() -> Bool {
        cancelPending()
        stopReview()
        validated = nil
        guard var saved = enrollment, saved.paused != true else { return flushPause() }
        saved.paused = true
        enrollment = saved
        pauseWritePending = true
        reconnect?.cancel()
        close("本机蓝牙钥匙已暂停。", retry: false)
        watchShareExpiry()
        notify("sessionChanged", [:])
        return flushPause()
    }

    func accountSignedOut() {
        if enrollment?.approval != nil {
            if !BluetoothKeyIdentity.hasBackend { pauseForBackend() }
            return
        }
        if enrollment?.paused == true && BluetoothKeyIdentity.hasBackend { return }
        clearPassive()
    }

    private func authorized(_ identity: BluetoothKeyIdentity, restoring: Bool) -> Bool {
        guard let enrollment, enrollment.identity == identity, enrollment.paused != true, identity.isCurrent else { return false }
        if let lease = enrollment.approval {
            guard lease.isCurrent(at: PhoneApproval.now) else { return false }
            if !UIApplication.shared.isProtectedDataAvailable { return restoring && validated == lease }
            guard PairedVehicleDevice.valid(enrollment) else { return false }
            validated = lease
            return true
        }
        if restoring && !UIApplication.shared.isProtectedDataAvailable { return true }
        return identity.isAuthorized
    }

    @objc func checkAuthorization(_ sender: Any? = nil) {
        if let enrollment, enrollment.paused == true {
            flushPause()
            // A paused approval can only be resumed by an explicit continuation on this phone.
            if enrollment.approval == nil && (!enrollment.identity.isCurrent ||
                (UIApplication.shared.isProtectedDataAvailable && !BluetoothKeyIdentity.hasBackend &&
                 BluetoothKeyIdentity.hasDirectSession && !enrollment.identity.isAuthorized)) {
                clearPassive()
            } else { watchShareExpiry() }
            return
        }
        if let enrollment, !authorized(enrollment.identity, restoring: true) {
            if let lease = enrollment.approval {
                // A cold launch under a locked Keychain must wait until unlock.
                if !UIApplication.shared.isProtectedDataAvailable && validated == nil &&
                    lease.isCurrent(at: PhoneApproval.now) && enrollment.identity.isCurrent {
                    watchShareExpiry()
                    return
                }
                pauseForBackend()
            } else { clearPassive() }
            return
        }
        if let link, !authorized(link.identity, restoring: link.background) {
            close("蓝牙钥匙授权已失效。", retry: false)
        }
        watchShareExpiry()
    }

    private func watchShareExpiry() {
        shareExpiry?.invalidate()
        shareExpiry = nil
        if enrollment?.paused == true && enrollment?.approval != nil { return }
        let share = (link?.identity ?? enrollment?.identity)?.shareExpiresAt ?? 0
        let lease = Double(enrollment?.approval?.validUntil ?? 0)
        guard let expiry = [share, lease].filter({ $0 > 0 && $0 != Double(PhoneApproval.noExpiry) }).min() else { return }
        let timer = Timer(timeInterval: max(0, expiry / 1000 - Date().timeIntervalSince1970), target: self,
                          selector: #selector(checkAuthorization(_:)), userInfo: nil, repeats: false)
        shareExpiry = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    func getPassiveKey(_ call: CAPPluginCall, paired: Bool = false) {
        checkAuthorization()
        if paired {
            do {
                let scope = call.getString("accountId") ?? ""
                let pair = try PairedVehicleDevice.pair(scope, nil, call.getString("vin") ?? "")
                let stored = try VehicleKeyEnrollment.read()
                try PhoneApproval.require(enrollment == stored)
                guard let stored else { call.resolve(["enabled": false, "paused": false]); return }
                try PhoneApproval.require(pair.matches(stored))
                if stored.paused == true {
                    var status = stored.status
                    status["accountId"] = scope
                    status["running"] = false
                    call.resolve(status)
                    return
                }
                try PhoneApproval.require(stored.approval != nil && validated == stored.approval)
            } catch { call.reject("本机钥匙记录暂时无法确认。"); return }
        }
        guard let enrollment, enrollment.matches(call, paired: paired), enrollment.paused != true || enrollment.identity.isAuthorized
        else { call.resolve(["enabled": false]); return }
        var status = enrollment.status
        status["connectionIssue"] = connectionIssue
        status["running"] = enrollment.canReconnect && central?.state == .poweredOn
        call.resolve(status)
    }

    func pauseKey(_ call: CAPPluginCall) {
        if call.getBool("removeLocal") == true {
            guard foreground, authorization == nil, finishing == nil, let saved = enrollment,
                  saved.paused != true, saved.matches(call, paired: true, writing: true),
                  saved.approval == validated, (try? VehicleKeyEnrollment.read()) == saved,
                  VehicleKeyEnrollment.remove() else {
                call.reject("未能确认删除本机钥匙，请重新检查。")
                return
            }
            clearRuntime()
            call.resolve(["enabled": false, "paused": false, "removed": true])
            return
        }
        guard let enrollment, enrollment.matches(call, paired: true, writing: true), pauseForBackend()
        else { call.reject("未能暂停本机蓝牙钥匙。"); return }
        call.resolve(["enabled": false, "paused": true])
    }
    private func cancelPending() {
        finishing?.cancel()
        authorization = nil
        finishing = nil
    }

    func cancelAuthorization(_ call: CAPPluginCall) {
        if let authorization, authorization.operation == call.getString("sessionId") { cancelPending() }
        call.resolve()
    }

    func suspendAuthorization(_ call: CAPPluginCall) {
        if let enrollment, let lease = enrollment.approval, lease.scope == call.getString("scope"),
           lease.ref == call.getString("vehicleId"), lease.grantId == call.getString("grantId"),
           enrollment.identity.vin == call.getString("vin") { pauseForBackend() }
        call.resolve()
    }

    private func verify(_ request: PhoneApproval.Request, original: VehicleKeyEnrollment?) throws {
        let pair = request.pair
        guard foreground, link == nil, enrollment == original, try VehicleKeyEnrollment.read() == original,
              try PairedVehicleDevice.pair(pair.scope, pair.ref, pair.vin) == pair else { throw PhoneApproval.Failure.mismatch }
        try request.checkOriginal(original, installation: PairedVehicleSigner.current().installation, at: PhoneApproval.now)
    }

    func beginAuthorization(_ call: CAPPluginCall) {
        checkAuthorization()
        do {
            if let authorization, (try? authorization.validate(PhoneApproval.now)) == nil { cancelPending() }
            try PhoneApproval.require(authorization == nil)
            let pair = try PairedVehicleDevice.pair(call.getString("scope") ?? "", call.getString("vehicleId") ?? "",
                                                     call.getString("vin") ?? "")
            let pending = PhoneApproval.Request(pair: pair, operation: call.getString("sessionId") ?? "",
                purpose: call.getString("purpose") ?? "", request: PhoneApproval.uuid, started: PhoneApproval.now)
            try verify(pending, original: enrollment)
            authorization = pending
            call.resolve(["requestId": pending.request, "sessionId": pending.operation, "purpose": pending.purpose])
        } catch { call.reject("请核对原机钥匙和当前配对。", "binding_mismatch") }
    }

    func finishAuthorization(_ call: CAPPluginCall) {
        guard let pending = authorization, finishing == nil, pending.operation == call.getString("sessionId")
        else { call.reject("开通申请已失效。", "expired"); return }
        let old = enrollment
        do {
            try verify(pending, original: old)
            guard pending.request == call.getString("requestId"), pending.purpose == call.getString("purpose"),
                  pending.pair.scope == call.getString("scope"), pending.pair.ref == call.getString("vehicleId"),
                  pending.pair.vin == call.getString("vin"),
                  let receipt = call.getString("receiptId"), let grant = call.getString("grantId"),
                  let deadline = call.getDouble("validUntil"), let limit = Int64(exactly: deadline),
                  limit > PhoneApproval.now, PhoneApproval.withinGrant(limit, pending.pair),
                  let zone = call.getString("zone").flatMap(VehicleKeyZone.init(rawValue:)),
                  let unlock = call.getBool("autoUnlock"), let lock = call.getBool("autoLock")
            else { throw PhoneApproval.Failure.mismatch }
            let mode = VehicleKeyMode(autoUnlock: unlock, autoLock: lock)
            let progress = Progress(totalUnitCount: 1)
            finishing = progress
            // Keep the Capacitor call on the main actor, including rejection after cancellation.
            let accept: @MainActor @Sendable (PairedVehicleDevice.Delivery) -> Void = { delivery in
                self.saveAuthorization(delivery, pending: pending, progress: progress, original: old, call: call)
            }
            let reject: @MainActor @Sendable (String) -> Void = { code in
                if self.finishing === progress { self.cancelPending() }
                call.reject("本机未完成授权。", code)
            }
            PairedVehicleDevice.worker.async {
                do {
                    let delivery = try PairedVehicleDevice.finish(pending, receipt: receipt, grant: grant, limit: limit,
                        original: old, mode: mode, zone: zone, cancelled: { progress.isCancelled })
                    DispatchQueue.main.async { accept(delivery) }
                } catch {
                    let code = (error as? BackendTransport.Failure)?.code ?? (old == nil ? "activation_invalid" : "binding_mismatch")
                    DispatchQueue.main.async { reject(code) }
                }
            }
        } catch {
            cancelPending()
            call.reject("审批已失效，请重新检查。", "binding_mismatch")
        }
    }

    private func saveAuthorization(_ delivery: PairedVehicleDevice.Delivery, pending: PhoneApproval.Request,
                                   progress: Progress, original: VehicleKeyEnrollment?, call: CAPPluginCall) {
        do {
            guard authorization == pending, finishing === progress, !progress.isCancelled,
                  let lease = delivery.key.approval else { throw PhoneApproval.Failure.mismatch }
            try verify(pending, original: original)
            let key = delivery.key
            guard PairedVehicleDevice.valid(key), delivery.expires > PhoneApproval.now else { throw PhoneApproval.Failure.mismatch }
            try key.save()
            cancelPending()
            stopReview()
            reconnect?.cancel()
            enrollment = key
            connectionIssue = false
            pauseWritePending = false
            validated = lease
            watchShareExpiry()
            updateLocationWake(request: key.mode.automatic)
            // The first vehicle confirmation is still outstanding. No vehicle
            // credential, direct identity or backend secret enters the WebView.
            call.resolve(["scope": lease.scope, "vehicleId": lease.ref, "vin": pending.pair.vin,
                "sessionId": pending.operation, "purpose": pending.purpose, "enabled": true, "paused": false,
                "pending": true, "grantId": lease.grantId, "validUntil": lease.validUntil,
                "firstDiscovery": key.peripheral == nil, "autoUnlock": key.mode.autoUnlock, "autoLock": key.mode.autoLock,
                "zone": key.preferredZone.rawValue])
            notify("sessionChanged", [:])
            reviewIfNeeded()
            prepareCentral()
            restoreConnection()
        } catch {
            if finishing === progress { cancelPending() }
            call.reject("保存未完成，请保留本机记录并重新检查。", "key_save_unconfirmed")
        }
    }

    private func stopReview() {
        review?.cancel()
        review = nil
        reviewTimer?.invalidate()
        reviewTimer = nil
    }

    private func reviewIfNeeded() {
        guard review == nil, reviewTimer == nil, UIApplication.shared.isProtectedDataAvailable,
              let old = enrollment, old.paused != true, let lease = old.approval, validated == lease else { return }
        let progress = Progress(totalUnitCount: 1)
        review = progress
        PairedVehicleDevice.worker.async {
            let result = PairedVehicleDevice.review(old, cancelled: { progress.isCancelled })
            DispatchQueue.main.async {
                guard self.review === progress else { return }
                self.review = nil
                guard !progress.isCancelled, var current = self.enrollment, current.approval == lease,
                      current.paused != true else { return }
                if case .revoked = result {
                    self.pauseForBackend()
                    return
                }
                guard self.authorized(current.identity, restoring: true) else { self.checkAuthorization(); return }
                if case .renewed(let next) = result, next.validUntil > lease.validUntil, next.grantId == lease.grantId,
                   (try? VehicleKeyEnrollment.read()) == current {
                    // Preserve settings or a BLE confirmation received while the review ran.
                    current.approval = next
                    if PairedVehicleDevice.valid(current), (try? current.save()) != nil {
                        self.enrollment = current
                        if self.link?.approval == lease { self.link?.approval = next }
                        self.validated = next
                        self.watchShareExpiry()
                        self.notify("sessionChanged", [:])
                    }
                }
                self.reviewTimer = Timer.scheduledTimer(timeInterval: 300, target: self,
                    selector: #selector(self.reviewDue), userInfo: nil, repeats: false)
            }
        }
    }

    @objc private func reviewDue() {
        reviewTimer = nil
        reviewIfNeeded()
    }

    func setKeyZone(_ call: CAPPluginCall, paired: Bool = false) {
        checkAuthorization()
        guard let choice = call.getString("zone").flatMap(VehicleKeyZone.init(rawValue:)) else {
            call.reject("无效的感应区档位。")
            return
        }
        guard var saved = enrollment, saved.paused != true, saved.matches(call, paired: paired, writing: true) else {
            call.resolve(["enabled": false])
            return
        }
        if saved.preferredZone != choice {
            saved.zone = choice
            do { try saved.save(); enrollment = saved }
            catch { call.reject("无法保存感应区设置。"); return }
        }
        var status = saved.status
        status["running"] = saved.canReconnect && central?.state == .poweredOn
        call.resolve(status)
    }

    func disableKey(_ call: CAPPluginCall) {
        guard !BluetoothKeyIdentity.hasBackend else { call.reject("直连蓝牙钥匙已暂停。"); return }
        if let enrollment, enrollment.matches(call, paired: false), !clearPassive() {
            call.reject("无法从本机安全存储中移除蓝牙钥匙。")
            return
        }
        call.resolve(["enabled": false])
    }

    @discardableResult func clearPassive() -> Bool {
        if enrollment?.approval != nil { return pauseForBackend() }
        let removed = VehicleKeyEnrollment.remove()
        clearRuntime()
        return removed
    }

    private func clearRuntime() {
        cancelPending()
        stopReview()
        validated = nil
        enrollment = nil
        connectionIssue = false
        pauseWritePending = false
        shareExpiry?.invalidate()
        shareExpiry = nil
        reconnect?.cancel()
        close("本机蓝牙钥匙已停用。", retry: false)
        notify("sessionChanged", [:])
    }

    func getSession(_ call: CAPPluginCall, paired: Bool = false) {
        checkAuthorization()
        guard let link, link.phase == .ready, enrollment?.matches(call, paired: paired) == true, foreground else { call.resolve([:]); return }
        call.resolve(link.status)
    }

    func enroll(_ call: CAPPluginCall) {
        checkAuthorization()
        guard foreground, let id = call.getString("sessionId"), UUID(uuidString: id) != nil,
              let identity = BluetoothKeyIdentity(call), identity.isAuthorized else {
            call.reject("当前账号没有匹配的蓝牙钥匙授权。")
            return
        }
        guard enrollment?.approval == nil, enrollment == nil || enrollment?.identity == identity else {
            call.reject("请先关闭另一辆车在本机启用的蓝牙钥匙。")
            return
        }
        guard link?.connecting == nil else { call.reject("蓝牙钥匙设置正在进行。"); return }
        guard let material = VehicleKeyMaterial(call), (try? material.certificate()) != nil else {
            call.reject("蓝牙钥匙证书无效。")
            return
        }
        let modern = call.getBool("modernCar") == true
        guard let zone = VehicleKeyZone(rawValue: call.getString("zone") ?? "default") else {
            call.reject("无效的感应区档位。")
            return
        }
        let mode = VehicleKeyMode(autoUnlock: call.getBool("autoUnlock") == true, autoLock: call.getBool("autoLock") == true)
        let saved = VehicleKeyEnrollment(identity: identity, material: material, modernCar: modern,
            peripheral: enrollment?.peripheral, minor: material.cloudMinor ?? enrollment?.minor ?? 9,
            mode: mode, pending: true,
            zone: zone, appliedZone: enrollment?.appliedZone, versioned: enrollment?.versioned)
        do { try saved.save() }
        catch { call.reject("无法安全保存蓝牙钥匙。"); return }
        reconnect?.cancel()
        close("蓝牙钥匙已更新。", retry: false)
        enrollment = saved
        connectionIssue = false
        watchShareExpiry()
        updateLocationWake(request: mode.automatic)
        var status = saved.status
        status["running"] = saved.canReconnect && central?.state == .poweredOn
        call.resolve(status)
        notify("sessionChanged", [:])
        if saved.canReconnect {
            prepareCentral()
            restoreConnection()
        }
    }

    func connect(_ call: CAPPluginCall, paired: Bool = false) {
        checkAuthorization()
        guard foreground, let id = call.getString("sessionId"), UUID(uuidString: id) != nil,
              call.getBool("usePairedKey") == true, let previous = enrollment, previous.paused != true,
              previous.matches(call, paired: paired, writing: true), authorized(previous.identity, restoring: false) else {
            call.reject("当前账号没有匹配的蓝牙钥匙授权。")
            return
        }
        guard link?.connecting == nil else { call.reject("蓝牙钥匙设置正在进行。"); return }
        do {
            let mode = VehicleKeyMode(autoUnlock: call.getBool("autoUnlock") == true, autoLock: call.getBool("autoLock") == true)
            let requested = try Link(identity: previous.identity, id: id, material: previous.material, mode: mode,
                modernCar: previous.modernCar, previous: previous, call: call)
            guard link?.pending == nil else { call.reject("请等待上一条蓝牙指令结束。"); return }
            updateLocationWake(request: mode.automatic)
            // Keep an existing link or pending system connection only when
            // the same central owns it. Still perform fresh authentication.
            if !requested.manualSearch, let old = link, old.identity == previous.identity,
               old.approval == previous.approval, let target = old.peripheral,
               target.identifier == previous.peripheral, old.outgoing == nil,
               (old.phase == .ready && target.state == .connected ||
                old.phase == .connecting && target.state == .connecting) {
                requested.peripheral = target
            }
            reconnect?.cancel()
            close("蓝牙连接已切换。", retry: false, keeping: requested.peripheral)
            link = requested
            advance(requested, to: .starting)
            watchShareExpiry()
            prepareCentral()
            if let central, central.state != .unknown { centralManagerDidUpdateState(central) }
            if requested.phase == .starting && link === requested { after(30, "等待蓝牙权限超时。") }
        } catch {
            call.reject("蓝牙钥匙证书无效。")
            scheduleReconnect()
        }
    }

    func select(_ call: CAPPluginCall, paired: Bool = false) {
        checkAuthorization()
        guard let link, (link.approval != nil) == paired, link.phase == .choosing, call.getString("sessionId") == link.id,
              authorized(link.identity, restoring: false) else {
            call.reject("蓝牙设备列表已失效，请重新扫描。")
            return
        }
        guard let id = call.getString("candidateId").flatMap(UUID.init(uuidString:)),
              let candidate = link.candidates[id], foreground else {
            link.trace.note("选择无效或应用不在前台")
            call.reject("蓝牙设备列表已失效，请重新扫描。")
            return
        }
        link.trace.note("已收到设备选择")
        link.minor = link.preferredMinor ?? candidate.minor ?? link.minor
        guard connect(candidate.peripheral, link: link) else {
            call.reject("手机蓝牙暂不可用。")
            return
        }
        call.resolve()
    }

    func disconnect(_ call: CAPPluginCall, paired: Bool = false) {
        if let link, (link.approval != nil) == paired, !link.background, call.getString("sessionId") == link.id {
            close("蓝牙连接已关闭。", retry: false)
        }
        call.resolve()
    }

    func setLock(_ call: CAPPluginCall, paired: Bool = false) {
        checkAuthorization()
        guard let link, link.phase == .ready, enrollment?.matches(call, paired: paired, writing: true) == true,
              call.getString("sessionId") == link.id,
              let locked = call.getBool("locked"), foreground else { call.reject("蓝牙钥匙会话已失效。"); return }
        let now = ProcessInfo.processInfo.systemUptime
        guard link.pending == nil, now - link.lastCommand >= 1.5 else {
            call.reject("上一条蓝牙指令尚未结束，请稍后重试。")
            return
        }
        let action = VehicleLockAction(locked: locked)
        do {
            let frame = try link.crypto.command(action, seconds: seconds)
            link.pending = PendingAction(call: call, action: action)
            link.lastCommand = now
            after(6, "车辆未确认蓝牙操作。")
            beginWrite(frame, link: link)
        } catch { call.reject("蓝牙指令准备失败。") }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard central === self.central else { return }
        switch central.state {
        case .poweredOn:
            for peripheral in discardedPeripherals { central.cancelPeripheralConnection(peripheral) }
            discardedPeripherals.removeAll()
            if link == nil { restoreConnection() }
            if let link, link.phase == .starting {
                startDiscovery(link, central: central)
            }
        case .poweredOff: close("请先开启 iPhone 蓝牙。", retry: false)
        case .unauthorized: close("请在 iPhone 设置中允许 LeapMore 使用蓝牙。", retry: false)
        case .unsupported: close("此设备无法使用低功耗蓝牙。", retry: false)
        case .resetting:
            if link?.phase != .starting { close("蓝牙已重置。", retry: false) }
        case .unknown: break
        @unknown default: close("手机蓝牙暂不可用。", retry: false)
        }
        notify("sessionChanged", [:])
    }

    private func startDiscovery(_ link: Link, central: CBCentralManager) {
        if !link.manualSearch, let identifier = link.savedPeripheral {
            advance(link, to: .retrieving)
            // The service alone never identifies this vehicle. Only reuse the
            // exact identifier that previously passed vehicle authentication.
            let target = link.peripheral ??
                central.retrieveConnectedPeripherals(withServices: [Self.service]).first { $0.identifier == identifier } ??
                central.retrievePeripherals(withIdentifiers: [identifier]).first
            if let target, target.identifier == identifier {
                link.usingSavedPeripheral = true
                link.trace.note("尝试连接已记住的设备")
                connect(target, link: link, retained: link.peripheral === target)
                return
            }
        }
        scan(link, central: central)
    }

    private func scan(_ link: Link, central: CBCentralManager) {
        advance(link, to: .scanning)
        link.scanDeadline = ProcessInfo.processInfo.systemUptime + 10
        link.trace.note("开始扫描")
        central.scanForPeripherals(withServices: [Self.service])
        if !link.restoring {
            after(10, "未发现车辆蓝牙，请靠近车辆后重试。") { [weak self] in self?.showCandidates() }
        }
    }

    private func restoredLink(_ enrollment: VehicleKeyEnrollment) -> Link? {
        try? Link(identity: enrollment.identity, id: UUID().uuidString, material: enrollment.material,
            mode: enrollment.mode, modernCar: enrollment.modernCar, previous: enrollment, call: nil)
    }

    private func restoreConnection() {
        guard let central, central.state == .poweredOn, link == nil, let enrollment, enrollment.canReconnect else { return }
        guard authorized(enrollment.identity, restoring: true) else { checkAuthorization(); return }
        guard let pending = restoredLink(enrollment) else { _ = clearPassive(); return }
        link = pending
        startDiscovery(pending, central: central)
    }

    func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
        checkAuthorization()
        let peripherals = dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral] ?? []
        guard let enrollment, enrollment.canReconnect, authorized(enrollment.identity, restoring: true),
              link == nil, let pending = restoredLink(enrollment),
              let peripheral = peripherals.first(where: { $0.identifier == enrollment.peripheral }) else {
            discardedPeripherals = peripherals
            return
        }
        discardedPeripherals = peripherals.filter { $0 !== peripheral }
        link = pending
        pending.peripheral = peripheral
        peripheral.delegate = self
        if central.state == .poweredOn { startDiscovery(pending, central: central) }
    }

    private func watchConnection(_ link: Link, draining: Bool = false) {
        // A system-managed background connection may remain pending out of
        // range. Only a foreground request can ask the user to pick another.
        guard !link.restoring || link.discovery != nil || draining else { return }
        after(link.usingSavedPeripheral ? 8 : 15, "连接车辆蓝牙超时，请靠近车辆后重试。") { [weak self, weak link] in
            guard let self, let link, self.link === link, link.phase == .connecting else { return }
            if !self.rescanAfterMiss(link) { self.close("连接车辆蓝牙超时，请靠近车辆后重试。") }
        }
    }

    @discardableResult private func rescanAfterMiss(_ link: Link, error: Error? = nil) -> Bool {
        guard self.link === link, link.usingSavedPeripheral, !link.restoring, !link.manualSearch,
              link.phase == .connecting, foreground, let central, central.state == .poweredOn,
              authorized(link.identity, restoring: false) else { return false }
        link.trace.note("原设备未连接，重新扫描", error: error)
        cancelTimeout()
        link.usingSavedPeripheral = false
        link.manualSearch = true
        if let old = link.peripheral {
            link.peripheral = nil
            old.delegate = nil
            if old.state != .disconnected { central.cancelPeripheralConnection(old) }
        }
        scan(link, central: central)
        return true
    }

    private func scheduleReconnect() {
        reconnect?.cancel()
        guard let enrollment, enrollment.canReconnect, central?.state == .poweredOn else { return }
        reconnect = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 1_000_000_000)
            guard !Task.isCancelled else { return }
            self?.restoreConnection()
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi: NSNumber) {
        guard central === self.central, let link, link.phase == .scanning,
              advertisementData[CBAdvertisementDataIsConnectable] as? Bool != false else { return }
        let minor = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? [])
            .compactMap { VehicleKeyDiscovery.protocolMinor($0.uuidString) }.first
        if !link.manualSearch && peripheral.identifier == link.savedPeripheral {
            link.minor = link.preferredMinor ?? minor ?? link.minor
            connect(peripheral, link: link)
            return
        }
        let serviceData = advertisementData[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data]
        if !link.manualSearch, let discovery = link.discovery,
           discovery.matches(name: advertisementData[CBAdvertisementDataLocalNameKey] as? String,
                             manufacturer: advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data,
                             service: serviceData?[Self.service]) {
            guard authorized(link.identity, restoring: link.background) else { checkAuthorization(); return }
            link.minor = link.preferredMinor ?? minor ?? link.minor
            connect(peripheral, link: link)
            return
        }
        // A lone nearby device or a strong signal isn't evidence of identity.
        // Offer a picker only once an actual candidate could not be identified.
        if link.restoring {
            if link.discovery != nil && !connectionIssue {
                connectionIssue = true
                notify("sessionChanged", [:])
            }
            return
        }
        let id = peripheral.identifier
        guard link.candidates[id] != nil || link.candidates.count < 20 else { return }
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let first = link.candidates.isEmpty
        link.candidates[id] = Candidate(peripheral: peripheral, name: name.isEmpty ? "车辆蓝牙" : String(name.prefix(40)),
                                        signal: (-127...0).contains(rssi.intValue) ? rssi.intValue : -128, minor: minor)
        if first {
            // Allow nearby candidates to arrive without holding an already
            // populated picker for the entire no-result timeout.
            let remaining = max(0, link.scanDeadline - ProcessInfo.processInfo.systemUptime)
            after(min(2, remaining), "未发现车辆蓝牙，请靠近车辆后重试。") { [weak self] in self?.showCandidates() }
        }
    }

    private func showCandidates() {
        guard let link, link.phase == .scanning else { return }
        guard !link.candidates.isEmpty else { close("未发现车辆蓝牙，请靠近车辆后重试。"); return }
        central?.stopScan()
        advance(link, to: .choosing)
        let candidates = link.candidates.values.sorted { $0.signal > $1.signal }
            .map { item -> [String: Any] in
                var data: [String: Any] = ["id": item.peripheral.identifier.uuidString, "name": item.name]
                if item.signal > -128 { data["signal"] = item.signal }
                if let minor = item.minor { data["minor"] = minor }
                return data
            }
        link.trace.note("等待选择设备，候选数", value: candidates.count)
        notify("keyCandidates", ["sessionId": link.id, "candidates": candidates])
        after(60, "选择车辆蓝牙超时，请重新扫描。")
    }

    @discardableResult private func connect(_ peripheral: CBPeripheral, link: Link, retained: Bool = false) -> Bool {
        guard let central, central.state == .poweredOn else {
            close("手机蓝牙暂不可用。", retry: false)
            return false
        }
        central.stopScan()
        link.candidates.removeAll()
        if link.phase != .connecting { advance(link, to: .connecting) }
        link.peripheral = peripheral
        peripheral.delegate = self
        switch link.transport.begin(peripheral.state, retained: retained) {
        case .discover:
            link.trace.note("复用已连接的设备")
            discover(peripheral, link: link)
        case .wait:
            link.trace.note("等待系统恢复连接")
            watchConnection(link)
        case .waitForDisconnect:
            link.trace.note("等待上次连接释放")
            watchConnection(link, draining: true)
        case .request:
            // A connection to iOS (e.g. from the official app) doesn't
            // confer a local CoreBluetooth session on this central.
            central.connect(peripheral)
            link.trace.note("已向系统发起蓝牙连接")
            watchConnection(link)
        case .ignore, .ended:
            return false
        }
        return true
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard central === self.central, let link, link.peripheral === peripheral, link.phase == .connecting,
              link.transport.didConnect(peripheral.state) == .discover else { return }
        guard authorized(link.identity, restoring: link.restoring) else { checkAuthorization(); return }
        link.trace.note("系统已确认蓝牙连接")
        discover(peripheral, link: link)
    }

    private func discover(_ peripheral: CBPeripheral, link: Link) {
        advance(link, to: .discovering)
        link.trace.note("开始发现钥匙服务")
        peripheral.discoverServices([Self.service])
        after(10, "读取车端蓝牙服务超时。")
    }

    private func connectionEnded(_ peripheral: CBPeripheral, link: Link) -> Bool {
        switch link.transport.didDisconnect(peripheral.state) {
        case .ended: return true
        case .request:
            guard let central, central.state == .poweredOn, link.phase == .connecting,
                  authorized(link.identity, restoring: link.restoring) else {
                close("无法确认当前蓝牙钥匙状态。", retry: false)
                return false
            }
            // Retain the original foreground deadline during this handoff.
            if link.restoring && link.discovery == nil { cancelTimeout() }
            central.connect(peripheral)
            link.trace.note("已向系统发起蓝牙连接")
        default: break
        }
        return false
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        guard central === self.central, let link, link.peripheral === peripheral, link.phase == .connecting,
              connectionEnded(peripheral, link: link) else { return }
        if rescanAfterMiss(link, error: error) { return }
        close("无法连接车辆蓝牙。", error: error)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard central === self.central, let link, link.peripheral === peripheral,
              connectionEnded(peripheral, link: link) else { return }
        if rescanAfterMiss(link, error: error) { return }
        close("车辆蓝牙已断开。", retry: false, error: error)
        restoreConnection()
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard let link, link.peripheral === peripheral, link.phase == .discovering else { return }
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == Self.service }) else {
            close("车辆未提供蓝牙钥匙服务。", error: error); return
        }
        link.trace.note("已发现钥匙服务，查找数据通道")
        peripheral.discoverCharacteristics([Self.data], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard let link, link.peripheral === peripheral, link.phase == .discovering, service.uuid == Self.service else { return }
        guard error == nil, let channel = service.characteristics?.first(where: { $0.uuid == Self.data }),
              !channel.properties.intersection([.notify, .indicate]).isEmpty,
              !channel.properties.intersection([.write, .writeWithoutResponse]).isEmpty else {
            close("车辆未提供可用的蓝牙钥匙通道。", error: error); return
        }
        link.characteristic = channel
        advance(link, to: .subscribing)
        link.trace.note("已发现数据通道，订阅回执")
        if channel.isNotifying {
            self.peripheral(peripheral, didUpdateNotificationStateFor: channel, error: nil)
        } else {
            peripheral.setNotifyValue(true, for: channel)
            after(8, "订阅车辆蓝牙回执超时。")
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard let link, link.peripheral === peripheral, link.characteristic === characteristic else { return }
        guard error == nil, characteristic.isNotifying else { close("车辆蓝牙回执通道已断开。", error: error); return }
        guard link.phase == .subscribing else { return }
        link.trace.note("已订阅回执，准备认证")
        if link.profileMinor == 9, !link.manualSearch, link.savedPeripheral == peripheral.identifier,
           let ticket = enrollment?.ticket(for: peripheral.identifier, identity: link.identity, approval: link.approval),
           VehicleKeyReply.validTicket(ticket) {
            link.ticket = ticket
            link.authentication.usingTicket = true
        }
        advance(link, to: .authenticating)
        sendAuthentication(link)
    }

    private func sendAuthentication(_ link: Link) {
        guard self.link === link, link.phase == .authenticating, !link.authenticated, link.outgoing == nil,
              let certificate = link.certificate, link.peripheral?.state == .connected,
              link.characteristic?.isNotifying == true else { return }
        guard enrollment?.approval == link.approval, enrollment?.material == link.material,
              authorized(link.identity, restoring: link.restoring) else { checkAuthorization(); return }
        link.authenticationAttempt += 1
        if link.authenticationAttempt > 1, link.connecting != nil {
            notify("keyProgress", ["sessionId": link.id, "stage": Phase.authenticating.rawValue,
                                   "attempt": link.authenticationAttempt])
        }
        after(12, "车端未确认蓝牙钥匙认证。")
        let mode = link.restoring && link.discovery == nil ? link.mode : nil
        let zone = enrollment?.preferredZone ?? link.zone
        if link.authentication.usingTicket, let ticket = link.ticket {
            if let frame = try? link.crypto.reconnect(ticket: ticket, account: link.identity.account,
                mode: link.mode, modernCar: link.modernCar, zone: zone, calibration: link.material.calibration,
                button: true, seconds: seconds) {
                link.trace.note("使用已绑定设备快速重连")
                beginWrite(frame, link: link)
                return
            }
            forgetTicket(link)
        }
        do {
            let frame = try link.crypto.authenticate(certificate, account: link.identity.account, device: link.identity.device,
                modernCar: link.modernCar, mode: mode, zone: zone, profileMinor: link.profileMinor,
                calibration: link.material.calibration, seconds: seconds)
            beginWrite(frame, link: link)
        } catch { close("蓝牙钥匙证书无效。") }
    }

    private func forgetTicket(_ link: Link) {
        link.trace.note("快速重连不可用，改用完整认证")
        link.authentication.usingTicket = false
        link.ticket = nil
        guard var saved = enrollment, saved.identity == link.identity, saved.material == link.material,
              saved.approval == link.approval, saved.peripheral == link.peripheral?.identifier,
              saved.reconnectTicket != nil, saved.paused != true else { return }
        saved.reconnectTicket = nil
        if (try? saved.save()) != nil { enrollment = saved }
    }

    private func retryAuthenticationIfReady(_ link: Link) {
        // A vehicle can reject the write before CoreBluetooth completes it.
        // Drain that callback before starting a fresh, separately timed attempt.
        guard let retry = link.authentication.retry, !link.retryScheduled, link.outgoing == nil else { return }
        link.retryScheduled = true
        cancelTimeout()
        if retry == .full { forgetTicket(link) }
        else if retry.nextMinor(link.minor) != link.minor {
            link.minor = retry.nextMinor(link.minor)
            link.switchedVersion = true
            link.ticket = nil
            link.trace.note("切换认证协议次版本", value: link.minor)
        } else { link.trace.note("车端暂未响应，准备重试认证") }
        DispatchQueue.main.asyncAfter(deadline: .now() + retry.delay) { [weak self, weak link] in
            guard let self, let link, self.link === link, link.phase == .authenticating, !link.authenticated,
                  link.authentication.retry == retry, link.pending == nil else { return }
            link.retryScheduled = false
            link.authentication.resume()
            self.sendAuthentication(link)
        }
    }

    private var seconds: UInt64 { UInt64(max(0, Date().timeIntervalSince1970)) }

    private func beginWrite(_ frame: Data, link: Link) {
        guard authorized(link.identity, restoring: link.background) else { checkAuthorization(); return }
        link.outgoing = frame
        link.offset = 0
        link.receivedNotification = false
        writeNext(link)
    }

    private func writeNext(_ link: Link) {
        guard link.identity.isCurrent, link.approval?.isCurrent(at: PhoneApproval.now) != false else { checkAuthorization(); return }
        guard let peripheral = link.peripheral, let characteristic = link.characteristic, let frame = link.outgoing else { return }
        let type: CBCharacteristicWriteType = characteristic.properties.contains(.write) ? .withResponse : .withoutResponse
        // With-response writes may allow a long GATT write. The vehicle expects
        // application-level chunks that each fit in a single ATT write.
        let length = min(peripheral.maximumWriteValueLength(for: type),
                         peripheral.maximumWriteValueLength(for: .withoutResponse), 160)
        guard length > 0 else { close("车辆蓝牙写入不可用。"); return }
        while link.offset < frame.count {
            if type == .withoutResponse, !peripheral.canSendWriteWithoutResponse { return }
            if link.offset == 0 && link.phase == .authenticating {
                link.trace.note(type == .withResponse ? "认证分包上限（有响应）" : "认证分包上限（无响应）", value: length)
            }
            let end = min(frame.count, link.offset + length)
            let chunk = frame.subdata(in: link.offset..<end)
            link.offset = end
            // A vehicle ACK can precede CoreBluetooth's final write callback.
            if end == frame.count { link.decoder.sendingLastChunk() }
            peripheral.writeValue(chunk, for: characteristic, type: type)
            if type == .withResponse { return }
        }
        link.outgoing = nil
        if link.phase == .authenticating { link.trace.note("认证数据已写出") }
        if link.phase == .configuring { link.trace.note("配置数据已写出") }
        completeIfReady(link)
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard let link, link.peripheral === peripheral, link.characteristic === characteristic, link.outgoing != nil else { return }
        guard error == nil else { close("车辆蓝牙写入失败。", error: error); return }
        writeNext(link)
    }

    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
        if let link, link.peripheral === peripheral, link.characteristic?.properties.contains(.write) == false { writeNext(link) }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard let link, link.peripheral === peripheral, link.characteristic === characteristic,
              link.phase == .authenticating || link.phase == .configuring || link.phase == .ready else { return }
        guard link.identity.isCurrent, link.approval?.isCurrent(at: PhoneApproval.now) != false else { checkAuthorization(); return }
        guard error == nil, let value = characteristic.value else { close("无法读取车辆蓝牙回执。", error: error); return }
        if link.phase != .ready && !link.receivedNotification {
            link.receivedNotification = true
            link.trace.note(link.phase == .authenticating ? "认证阶段收到首个数据包" : "配置阶段收到首个数据包")
        }
        do {
            for frame in try link.decoder.append(value) {
                guard self.link === link else { break }
                try receive(frame, link: link)
            }
            // Do not start the configuration write halfway through processing
            // one notification. None of its later frames can confirm that write.
            if self.link === link { completeIfReady(link) }
        } catch { close("车端蓝牙回执无法验证。") }
    }

    private func receive(_ frame: VehicleKeyFrame, link: Link) throws {
        switch frame {
        case .encrypted(let payload, let current):
            guard link.authentication.retry == nil else { return }
            let reply = VehicleKeyReply.parse(try link.crypto.response(payload))
            switch reply {
            case .authenticated(let locked) where current && link.requestSent && link.phase == .authenticating && !link.authenticated:
                link.trace.note("已验证车辆认证回执")
                link.locked = locked
                link.authenticated = true
                link.certificate = nil
            case .ticket(let value) where link.profileMinor == 9 &&
                    (link.authenticated || (link.phase == .authenticating && link.requestSent && current)):
                // Stage early tickets in memory until authentication and configuration both succeed.
                link.ticket = value
                if link.phase == .ready && link.configurationConfirmed {
                    _ = storeBinding(link, confirmed: true)
                }
            case .configuration(let accepted) where current && link.requestSent && link.phase == .configuring && link.configurationIssue == nil:
                guard accepted else { rejectConfiguration(link); return }
                link.trace.note("车辆已确认解闭锁配置")
                link.configurationConfirmed = true
            default: break
            }
        case .area:
            link.trace.note("收到车辆区域事件")
        case .lockEvent(let action, let active):
            guard link.phase == .ready else { return }
            link.locked = action.locked
            if active, link.requestSent, link.pending?.action == action {
                link.pending?.confirmed = true
            } else { notify("lockStateChanged", link.readback) }
        case .rejected(let code):
            link.trace.note("车端拒绝码", value: Int(code))
            if let pending = link.pending {
                pending.call.reject("车辆拒绝了蓝牙指令。")
                link.pending = nil
                close("车辆拒绝了蓝牙指令。")
            } else if link.phase == .authenticating {
                if link.requestSent, !link.authenticated, link.authentication.rejected(code) { return }
                connectionIssue = true
                if code == 9 { close("车辆拒绝了认证参数，请核对车辆协议版本。", retry: false) }
                else if code == 17 { close("车端安全模块未响应，请稍后重试。", retry: false) }
                else if link.restoring && link.discovery != nil { close("车辆未确认首次连接，请手动选择本车蓝牙。", retry: false) }
                else { close("车辆拒绝了蓝牙钥匙认证。", retry: false) }
            } else if link.phase == .configuring {
                rejectConfiguration(link)
            }
        }
    }

    private func rejectConfiguration(_ link: Link) {
        link.trace.note("车辆拒绝了自动解闭锁设置。")
        link.configurationConfirmed = false
        link.configurationIssue = "rejected"
        guard storeBinding(link, confirmed: false) else { return }
        close("车辆拒绝了自动解闭锁设置。本机已切换为手动模式，请核实车门状态。", retry: false)
    }

    // Binding is established only by a verified vehicle response. Persist it
    // before the independent settings write so a missing ACK never destroys
    // the local key or forces another cloud enrollment.
    private func storeBinding(_ link: Link, confirmed: Bool) -> Bool {
        guard self.link === link, link.authenticated, let current = enrollment,
              current.identity == link.identity, current.approval == link.approval,
              authorized(link.identity, restoring: link.restoring),
              let peripheral = link.peripheral, peripheral.state == .connected else {
            checkAuthorization()
            if self.link === link { close("无法确认当前蓝牙钥匙状态。", retry: false) }
            return false
        }
        // Do not rewrite an already confirmed, unchanged record twice per
        // automatic reconnection. An actual failure still marks it pending.
        if !confirmed, link.configurationIssue == nil, current.pending != true,
           current.peripheral == peripheral.identifier, current.mode == link.mode,
           current.confirmedZone == link.zone { return true }
        let mode = link.configurationIssue == nil ? link.mode : VehicleKeyMode(autoUnlock: false, autoLock: false)
        let updated = current.authenticated(peripheral: peripheral.identifier, minor: link.minor,
            mode: mode, zone: link.zone, confirmed: confirmed, ticket: link.ticket,
            switchedVersion: link.switchedVersion)
        if updated == current { return true }
        do { try updated.save(); enrollment = updated }
        catch { close("无法安全保存后台蓝牙钥匙。", retry: false); return false }
        return true
    }

    private func configurationTimeout(_ link: Link) {
        guard self.link === link, link.phase == .configuring else { return }
        if link.restoring, enrollment?.configurationPending != true {
            // A timeout restoring previously confirmed settings is not a rejection.
            close("车辆未确认自动解闭锁设置，请靠近车辆重试。")
            return
        }
        link.configurationIssue = "timeout"
        guard storeBinding(link, confirmed: false) else { return }
        close("车辆未确认自动解闭锁设置。本机已切换为手动模式，请核实车门状态。", retry: false)
    }

    private func completeIfReady(_ link: Link) {
        guard link.outgoing == nil else { return }
        if link.phase == .authenticating, link.authentication.retry != nil {
            retryAuthenticationIfReady(link)
            return
        }
        if link.phase == .authenticating, link.authenticated {
            do {
                link.zone = enrollment?.preferredZone ?? link.zone
                guard storeBinding(link, confirmed: false) else { return }
                let config = try link.crypto.configuration(link.mode, modernCar: link.modernCar, minor: link.minor,
                    zone: link.zone, button: link.profileMinor == 9,
                    seconds: seconds)
                advance(link, to: .configuring)
                link.trace.note("准备发送配置，协议次版本", value: link.minor)
                after(8, "车辆未确认自动解闭锁设置，请靠近车辆重试。") { [weak self, weak link] in
                    if let link { self?.configurationTimeout(link) }
                }
                beginWrite(config, link: link)
            } catch { close("无法加密自动解闭锁设置。") }
        } else if link.phase == .configuring, link.configurationConfirmed {
            guard storeBinding(link, confirmed: true) else { return }
            cancelTimeout()
            link.phase = .ready
            connectionIssue = false
            link.trace.note("蓝牙钥匙已就绪")
            link.connecting?.resolve(link.status)
            link.connecting = nil
            notify("sessionChanged", [:])
        } else if let pending = link.pending, pending.confirmed {
            cancelTimeout()
            link.pending = nil
            pending.call.resolve(link.readback)
        }
    }

    private func cancelTimeout() {
        deadlineID = nil
        timeout?.cancel()
        timeout = nil
    }

    private func after(_ delay: TimeInterval, _ message: StaticString, action: (() -> Void)? = nil) {
        cancelTimeout()
        let id = UUID()
        deadlineID = id
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.deadlineID == id else { return }
            if let action { action() } else { self.close(message) }
        }
        timeout = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func close(_ message: StaticString, retry: Bool = true, error: Error? = nil, keeping: CBPeripheral? = nil) {
        guard let link else { return }
        link.trace.note(message, error: error)
        self.link = nil
        cancelTimeout()
        if let central {
            central.stopScan()
            if let peripheral = link.peripheral {
                peripheral.delegate = nil
                if peripheral !== keeping { central.cancelPeripheralConnection(peripheral) }
            }
        }
        link.connecting?.reject(String(describing: message))
        link.pending?.call.reject("蓝牙指令结果未确认，请先核对车辆锁状态。")
        if retry { scheduleReconnect() }
        notify("sessionChanged", [:])
    }
}

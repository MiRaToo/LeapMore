import CoreBluetooth

/// A peripheral returned by a lookup may be held by another app. Only our
/// central's restored or explicitly retained connection can skip connect().
struct VehicleKeyTransport {
    enum Action { case request, wait, waitForDisconnect, discover, ignore, ended }
    private enum State { case idle, disconnecting, connecting, connected }
    private var state = State.idle

    mutating func begin(_ peripheral: CBPeripheralState, retained: Bool) -> Action {
        if peripheral == .disconnecting {
            state = .disconnecting
            return .waitForDisconnect
        }
        if retained && peripheral == .connected {
            state = .connected
            return .discover
        }
        state = .connecting
        return retained && peripheral == .connecting ? .wait : .request
    }

    mutating func didConnect(_ peripheral: CBPeripheralState) -> Action {
        guard state == .connecting, peripheral == .connected else { return .ignore }
        state = .connected
        return .discover
    }

    mutating func didDisconnect(_ peripheral: CBPeripheralState) -> Action {
        // A delayed callback for a cancelled attempt can arrive after the user
        // has already selected the same CBPeripheral again.
        guard state != .idle, peripheral == .disconnected else { return .ignore }
        if state == .disconnecting {
            state = .connecting
            return .request
        }
        state = .idle
        return .ended
    }
}

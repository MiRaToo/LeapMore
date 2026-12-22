// Pure CoreBluetooth callback ordering. Creating a CBCentralManager is not required.
import CoreBluetooth

// A cached or system-connected device is not a LeapMore session.
for state: CBPeripheralState in [.disconnected, .connecting, .connected] {
    var radio = VehicleKeyTransport()
    precondition(radio.begin(state, retained: false) == .request)
    precondition(radio.didConnect(.connecting) == .ignore)
    precondition(radio.didDisconnect(.connecting) == .ignore)
    precondition(radio.didConnect(.connected) == .discover)
    precondition(radio.didConnect(.connected) == .ignore)
    precondition(radio.didDisconnect(.connected) == .ignore)
    precondition(radio.didDisconnect(.disconnected) == .ended)
    precondition(radio.didDisconnect(.disconnected) == .ignore)
    precondition(radio.didConnect(.connected) == .ignore)
}

var retained = VehicleKeyTransport()
precondition(retained.begin(.connected, retained: true) == .discover)
precondition(retained.didConnect(.connected) == .ignore)
precondition(retained.didDisconnect(.disconnected) == .ended)
precondition(retained.begin(.connecting, retained: true) == .wait)
precondition(retained.didConnect(.connected) == .discover)
precondition(retained.didDisconnect(.disconnected) == .ended)
precondition(retained.begin(.disconnected, retained: true) == .request)
precondition(retained.didDisconnect(.disconnected) == .ended)

// Same UUID selected again while iOS still tears down the old link.
for owned in [false, true] {
    var radio = VehicleKeyTransport()
    precondition(radio.begin(.disconnecting, retained: owned) == .waitForDisconnect)
    precondition(radio.didConnect(.connected) == .ignore)
    precondition(radio.didDisconnect(.disconnecting) == .ignore)
    precondition(radio.didDisconnect(.disconnected) == .request)
    precondition(radio.didDisconnect(.connecting) == .ignore)
    precondition(radio.didConnect(.connected) == .discover)
    precondition(radio.didDisconnect(.disconnected) == .ended)
}
print("PASS iOS: system-held, restored, handoff, cancellation, delayed disconnect, and duplicate callbacks")

// From app/, compile alongside native/ios/DirectQuickRuntime.swift and BackendTransport.swift.
// These stubs keep the host policy test independent of app groups, Keychain and physical devices.
import Foundation
import JavaScriptCore

enum LeapWidgetStorage {
    static var defaults: UserDefaults? { nil }
    static var group: String? { nil }
}
enum WidgetTap {
    struct Snapshot { var at: Double? }
    static func snapshot() -> Snapshot { Snapshot() }
    static func current(slot: String, action: String, target: String) -> String? { nil }
    static func update(slot: String, action: String, target: String, at: Double, message: String, effect: String) {}
}

typealias Object = [String: Any]
let vin = "FIXTUREVIN0000002", id = "vehicle-2", profile = "backend:instance%3Aone:phone"
func target(_ name: String) -> String { DirectQuickRuntime.json([name, id, vin]) }
// Independent JavaScript SHA-256 fixtures for [account, vin] and account + newline + vin.
let cloudPin = "9b63b8df862d13332f3cc339c2ee6553a70162da4b8e399bf06f0f389f294189"
let pairedPin = "35eacbac008150dca41978738f2e62051ebbbc26a8c2f2d285e412f596d8b53d"
let stateKey = "state-identity:3a2a4c13916b38b617cf45d0a5567f273a6ca65cf4bbb6b02b0fbae4592b6fa5"

func exports(_ access: QuickAccess) -> Set<String> {
    let host = DirectQuickRuntime.bridge(access, deadline: 0, input: { "null" }, finish: { _, _ in })
    let js = JSContext()!
    js.setObject(host, forKeyedSubscript: "QuickHost" as NSString)
    precondition(js.evaluateScript("Object.keys(QuickHost).every(k => typeof QuickHost[k] === 'function')")!.toBool())
    return Set(js.evaluateScript("Object.keys(QuickHost)")!.toArray() as! [String])
}

for widget in [true, false] {
    let prefix = widget ? "widget-control:pin:" : "shortcut-control:pin:"
    let opposite = widget ? "shortcut-control:pin:" : "widget-control:pin:"
    let cloud = QuickAccess(target("cloud:owner"), widget: widget, preset: false)!
    let paired = QuickAccess(target(profile), widget: widget, preset: false)!
    let demo = QuickAccess(target("demo"), widget: widget, preset: false)!
    precondition(exports(cloud) == ["input", "finish", "vault", "http", "session"])
    precondition(exports(paired) == ["input", "finish", "vault", "backend"])
    precondition(exports(demo) == ["input", "finish"])
    precondition(cloud.permits("leapmotor-session") && cloud.permits(stateKey))
    precondition(!paired.permits("leapmotor-session") && !paired.permits(stateKey))
    precondition(cloud.permits(prefix + cloudPin) && paired.permits(prefix + pairedPin))
    precondition(!cloud.permits(prefix + pairedPin) && !paired.permits(prefix + cloudPin))
    precondition(!cloud.permits(opposite + cloudPin) && !paired.permits(opposite + pairedPin))
    for access in [cloud, paired, demo] {
        for key in ["leapmore-backend", "ha-credential", "native-bluetooth-key", "remote-control:pin:" + pairedPin,
                    prefix + "500b7c029c8128af1bf09a898f5d7d768cf291435bfee11d35267ce1975c746e"] {
            precondition(!access.permits(key))
        }
    }
}
for name in ["", "other", "cloud:", "backend:", "backend:owner:phone:other"] {
    precondition(QuickAccess(target(name), widget: false, preset: false) == nil)
}
let preset = DirectQuickRuntime.json([profile, id, vin, "preset"])
precondition(QuickAccess(preset, widget: false, preset: true)?.paired == true)
precondition(QuickAccess(preset, widget: true, preset: true) == nil)
precondition(QuickAccess(target(profile), widget: false, preset: true) == nil)

let car: Object = ["id": id, "vin": vin, "model": "C10", "year": 2025, "commandRights": ["110"],
    "grants": ["control": true, "location": true, "mileage": true, "token": "private"] as Object,
    "hvac": ["fan": ["min": 1, "max": 8, "debug": "private"] as Object], "nickname": "private", "owner": "private"]
let state: Object = ["vehicleId": id, "updatedAt": 100, "reportedAt": 99, "controlAllowed": true, "locationAllowed": true,
    "mileageAllowed": true, "freshness": "fresh", "charging": "unplugged", "tirePressureKpa": [], "locked": false,
    "latitude": 20, "longitude": 30, "odometer": 123, "provider": "private",
    "seatLevels": ["rearLeft": ["heat": 2, "extra": "private"] as Object, "other": "private"] as Object]
func replacing(_ row: Object, _ patch: Object) -> Object { row.merging(patch) { _, next in next } }
let login: Object = ["deviceId": "phone", "account": ["userId": "owner"], "vehicles": [car]]
let cloud = QuickAccess(target("cloud:owner"), widget: false, preset: false)!
let previous = DirectQuickRuntime.json(login)
precondition(cloud.acceptsUpdate(previous, previous))
for patch: Object in [["deviceId": "other"], ["accountScope": profile], ["account": ["userId": "other"]],
                      ["vehicles": [replacing(car, ["vin": "other"])]], ["vehicles": [car, car]]] {
    precondition(!cloud.acceptsUpdate(previous, DirectQuickRuntime.json(replacing(login, patch))))
}
precondition(!QuickAccess(target(profile), widget: false, preset: false)!.acceptsUpdate(previous, previous))

func result(_ operation: String, _ value: Any) -> Any? {
    try? BackendTransport.quickResult(operation: operation, value: value, vehicle: id, vin: vin, requestID: "current")
}
let cars = result("vehicles", [replacing(car, ["id": "other"]), car]) as! [Object]
precondition(cars.count == 1 && !DirectQuickRuntime.json(cars).contains("private"))
precondition((cars[0]["hvac"] as! [String: Object])["fan"]!["max"] as? Int == 8)
let report = result("state", state) as! Object
precondition(!DirectQuickRuntime.json(report).contains("private"))
precondition(report["latitude"] == nil && report["longitude"] == nil && report["odometer"] == nil)
precondition(report["mileageAllowed"] as? Bool == false && report["locationAllowed"] as? Bool == false)
precondition((report["seatLevels"] as! [String: Object])["rearLeft"]!["heat"] as? Int == 2)
let receipt: Object = ["msgId": "current", "vehicleId": id, "vin": vin, "before": state,
                       "commandId": 110, "sentAt": 103, "token": "private"]
let filtered = result("control/submit", receipt) as! Object
precondition(filtered.count == 6 && !DirectQuickRuntime.json(filtered).contains("private"))
precondition(result("control/status", "confirmed") as? String == "confirmed")
precondition(result("control/status", ["status": "confirmed"]) == nil)
precondition(result("vehicles", [car, replacing(car, ["vin": "other"])]) == nil)
precondition(result("vehicles", [replacing(car, ["shared": true])]) == nil)
precondition(result("vehicles", [replacing(car, ["grants": ["control": false]])]) == nil)
precondition(result("state", replacing(state, ["vin": "other"])) == nil)
precondition(result("state", replacing(state, ["climateTempC": ["token": "private"]])) == nil)
precondition(result("control/submit", replacing(receipt, ["before": replacing(state, ["vehicleId": "other"])])) == nil)
precondition(result("control/submit", replacing(receipt, ["msgId": "old"])) == nil)
precondition(result("login", [:] as Object) == nil)
print("Verified Swift QuickHost channels, vehicle binding, PIN scope and projected replies")

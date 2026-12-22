import Foundation

/// The next sample stays anchored to the previous completion when the app
/// changes visibility. Retry delays and the vehicle's own policy stay intact.
struct RecordingCadence {
    private var requested: UUID?
    private var pending: (completed: TimeInterval, interval: TimeInterval, canSpeedUp: Bool)?
    var visible = false
    var view: UUID? { visible ? requested : nil }
    var backingOff: Bool { pending?.canSpeedUp == false }

    mutating func setView(_ id: UUID, active: Bool) {
        if active { requested = id }
        else if requested == id { requested = nil }
    }

    mutating func started() { pending = nil }

    mutating func completed(at now: TimeInterval, seconds: TimeInterval, success: Bool) {
        pending = (now, seconds, success)
    }

    func remaining(at now: TimeInterval) -> TimeInterval? {
        guard let pending else { return nil }
        let interval = pending.canSpeedUp && view != nil ? min(6, pending.interval) : pending.interval
        return max(0, pending.completed + interval - now)
    }
}

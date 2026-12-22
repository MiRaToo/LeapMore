import Foundation

var clock = RecordingCadence()
let old = UUID(), current = UUID()
clock.completed(at: 1, seconds: 60, success: true)
precondition(!clock.backingOff)
clock.setView(old, active: true)
precondition(clock.remaining(at: 6) == 55)
clock.visible = true
precondition(clock.remaining(at: 6) == 1)
clock.setView(current, active: true)
clock.setView(old, active: false)
precondition(clock.remaining(at: 6.5) == 0.5)
clock.visible = false
precondition(clock.remaining(at: 7) == 54)
clock.visible = true
precondition(clock.remaining(at: 15) == 0)
clock.started()
clock.setView(current, active: false)
precondition(clock.remaining(at: 16) == nil)
clock.completed(at: 20, seconds: 6, success: true)
clock.visible = false
precondition(clock.remaining(at: 22) == 4)
clock.completed(at: 26, seconds: 60, success: true)
clock.visible = true
precondition(clock.remaining(at: 27) == 59)
clock.setView(current, active: true)
clock.completed(at: 30, seconds: 120, success: false)
precondition(clock.backingOff)
precondition(clock.remaining(at: 35) == 115)
clock.completed(at: 40, seconds: 30, success: false)
precondition(clock.backingOff)
precondition(clock.remaining(at: 42) == 28)
print("PASS iOS recorder deadlines, hand-off and retry backoff")

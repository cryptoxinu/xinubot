import Foundation
import Testing

@testable import XinuCompat

@MainActor @Suite struct PressTests {
  /// Only the times of the touches count, and never when the app gets to them.
  @Test func aPressIsAHoldFromItsOwnTimesOn() {
    let press = Press(downAt: 100, place: .zero)
    #expect(press.outcome(upAt: 100.05) == .tap)
    #expect(press.outcome(upAt: 100.39) == .tap)
    #expect(press.outcome(upAt: 100.41) == .hold)
    #expect(press.outcome(upAt: 100.8) == .hold)
    #expect(press.outcome(upAt: 160) == .hold)
  }

  @Test func aFingerMayWanderALittle() {
    let press = Press(downAt: 0, place: CGPoint(x: 50, y: 50))
    #expect(!press.isAway(at: CGPoint(x: 55, y: 57)))
    #expect(press.isAway(at: CGPoint(x: 50, y: 61)))
    #expect(press.isAway(at: CGPoint(x: 39, y: 50)))
  }

  /// Down and up reach the app together, long after the finger has left.
  @Test func aHoldThatIsHeardOfLateIsAHold() {
    let watch = PressWatch()
    var pressed: [Bool] = []
    watch.pressing = { pressed.append($0) }
    let now = ProcessInfo.processInfo.systemUptime
    watch.begins(Press(downAt: now - 2, place: .zero)) { Issue.record("it was over before") }
    watch.ends(at: now - 1.2)
    #expect(watch.take() == .hold)
    #expect(watch.take() == nil)
    #expect(pressed == [true, false])
  }

  /// Whoever wakes long after the moment of the hold was busy. The end of a short press may wait among the events, and it
  /// comes first: only a wake in time opens the page.
  @Test func aLateWakeLetsTheEventsGoFirst() async {
    let app = BusyApp()
    let isDown = await PressWatch.isStillDown(since: 100, now: { app.now }, sleep: app.sleep)
    #expect(isDown)
    #expect(app.sleeps == 2)
    #expect(abs(app.now - (101 + Press.held + PressWatch.late)) < 0.001)
  }

  /// Its first wake is a second late, and the next one is not.
  @MainActor private final class BusyApp {
    var now: TimeInterval = 100
    var sleeps = 0

    func sleep(_ time: TimeInterval) async {
      sleeps += 1
      now += sleeps == 1 ? time + 1 : time
    }
  }

  @Test func aPressThatGoesOnOpensByItself() async {
    let watch = PressWatch()
    await withCheckedContinuation { opened in
      watch.begins(Press(downAt: ProcessInfo.processInfo.systemUptime, place: .zero)) {
        opened.resume()
      }
    }
    #expect(watch.take() == .hold)
    // The finger leaves later, and that is nothing new.
    watch.ends(at: ProcessInfo.processInfo.systemUptime)
    #expect(watch.take() == nil)
  }

  @Test func aPressThatWasTakenAwayIsNothing() async throws {
    let watch = PressWatch()
    let now = ProcessInfo.processInfo.systemUptime
    watch.begins(Press(downAt: now, place: .zero)) { Issue.record("it was taken away") }
    watch.clear()
    try await Task.sleep(for: .seconds(Press.held + 0.3))
    watch.ends(at: now + 0.7)
    #expect(watch.take() == nil)
  }
}

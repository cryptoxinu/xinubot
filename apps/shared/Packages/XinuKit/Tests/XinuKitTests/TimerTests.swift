import Foundation
import Synchronization
import Testing
import XinuProtocol

@testable import XinuKit

/// A timer runs and rings because its owner tapped, and for no other reason.
@MainActor @Suite struct TimerTests {
  private final class Bell: KitBell {
    struct State {
      var set: [String: Date] = [:]
      var mayRing = true
    }
    let state = Mutex(State())

    func ring(_ id: String, title: String, body: String, at date: Date) async -> Bool {
      state.withLock {
        if $0.mayRing { $0.set[id] = date }
        return $0.mayRing
      }
    }
    func silence(_ ids: [String]) async {
      state.withLock { state in for id in ids { state.set[id] = nil } }
    }
    func waiting() async -> [String] { state.withLock { Array($0.set.keys) } }
    var times: [Date] { state.withLock { $0.set.values.sorted() } }
  }

  private let key = KitTimers.Key(view: "vw_1", block: "eggs")
  private let start = Date(timeIntervalSince1970: 1_800_000_000)

  @Test func oneNoticeIsSetAndTakenBack() async {
    let bell = Bell()
    let timers = KitTimers(bell)
    #expect(bell.times.isEmpty)
    timers.start(key, seconds: 60, of: 60, title: "Eggs", body: "Done", now: start)
    await timers.settled()
    #expect(bell.times == [start + 60])
    timers.pause(key, now: start + 20)
    await timers.settled()
    #expect(bell.times.isEmpty && timers.stands[key] == .rests(left: 40, of: 60))
    timers.start(key, seconds: 40, of: 60, title: "Eggs", body: "Done", now: start + 100)
    await timers.settled()
    #expect(bell.times == [start + 140])
    timers.stop(key)
    await timers.settled()
    #expect(bell.times.isEmpty && timers.stands[key] == nil)
  }

  /// Two quick taps: the notice of the first may not stay behind.
  @Test func quickTapsLeaveNoNoticeBehind() async {
    let bell = Bell()
    let timers = KitTimers(bell)
    for _ in 0..<5 {
      timers.start(key, seconds: 60, of: 60, title: "Eggs", body: "Done", now: start)
      timers.pause(key, now: start + 1)
    }
    await timers.settled()
    #expect(bell.times.isEmpty)
  }

  @Test func whatRunsIsFoundAgainAfterANewStart() async {
    let bell = Bell()
    let first = KitTimers(bell)
    first.start(key, seconds: 90, of: 120, title: "Eggs", body: "Done", now: start)
    await first.settled()
    bell.state.withLock { $0.set["timer:broken"] = start }
    let second = KitTimers(bell)
    await second.recover()
    #expect(second.stands == [key: .runs(until: start + 90, of: 120)])
    second.stop(key)
    await second.settled()
    #expect(bell.times == [start], "only what is not a timer of a view is left alone")
  }

  @Test func whereNoticesAreOffTheViewSaysSo() async {
    let bell = Bell()
    bell.state.withLock { $0.mayRing = false }
    let timers = KitTimers(bell)
    timers.start(key, seconds: 60, of: 60, title: "Eggs", body: "Done", now: start)
    await timers.settled()
    #expect(timers.silent == [key] && timers.stands[key] != nil)
    timers.stop(key)
    #expect(timers.silent.isEmpty)
  }

  // MARK: What it says

  private func words(
    _ block: TimerBlock, _ stand: KitTimers.Stand? = nil, asOf: Millis? = nil, at now: Date
  ) -> TimerWords {
    let clock = Drawn.clock
    return TimerWords(
      block, stand, asOf: asOf,
      Clock(now: now, locale: clock.locale, calendar: clock.calendar, timeZone: .gmt))
  }

  @Test func aLengthWaitsForATap() {
    let eggs = TimerBlock(id: "eggs", label: "Eggs", seconds: 60)
    let fresh = words(eggs, at: start)
    #expect(fresh.time == "1:00" && fresh.act == .start && fresh.share == 0)
    let runs = KitTimers.Stand.runs(until: start + 60, of: 60)
    let half = words(eggs, runs, at: start + 30)
    #expect(half.time == "0:30" && half.act == .pause && half.share == 0.5)
    let over = words(eggs, runs, at: start + 61)
    #expect(over.time == KitWords.over && over.act == .start && over.share == 1)
    let rests = words(eggs, .rests(left: 15, of: 60), at: start + 500)
    #expect(rests.time == "0:15" && rests.act == .goOn && rests.share == 0.75)
  }

  @Test func aMomentRunsByItselfAndRingsOnlyWhenAsked() throws {
    let drawn = Drawn.id(7)
    guard case .timer(let fold)? = drawn.view.block("fold") else { throw CancellationError() }
    let now = words(fold, asOf: drawn.view.asOf, at: drawn.date)
    #expect(now.time == "24:00" && now.act == .ring && now.share == 0)
    let asked = words(fold, .runs(until: drawn.date + 1440, of: 1440), at: drawn.date + 720)
    #expect(asked.time == "12:00" && asked.act == .doNotRing)
    let over = words(fold, at: drawn.date + 1500)
    #expect(over.time == KitWords.over && over.act == nil && over.share == 1)
    let day = TimerBlock(id: "d", label: "The trip", until: "2027-06-01")
    #expect(words(day, at: drawn.date).act == nil, "a day has no moment to ring at")
  }
}

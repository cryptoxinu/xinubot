import Foundation
import Testing

@testable import XinuPlatform

@Suite struct AlarmBookTests {
  private let now = Date(timeIntervalSince1970: 1_800_000_000)

  private func record(
    _ state: AlarmRecord.State, command: Int = 3, in wait: TimeInterval = -60,
    hasNet: Bool? = true
  ) throws -> AlarmRecord {
    var one = AlarmRecord(
      firing: "one", command: command, rev: "a", alarm: UUID(), at: now + wait, state: state,
      notice: "rem_1", url: try #require(URL(string: "xinubot://reminder")))
    one.hasNet = hasNet
    return one
  }

  /// The daemon's pretend phone in `alarm-phone.ts` decides the same.
  @Test func aPushIsSilentOnlyWhereTheAlarmSpeaksForIt() throws {
    for state in [AlarmRecord.State.set, .rang, .stopped] {
      #expect(try record(state).speaks(for: 3, now: now, standing: nil), "\(state)")
      #expect(try !record(state).speaks(for: 2, now: now, standing: nil), "of another time")
      #expect(try !record(state).speaks(for: 4, now: now, standing: nil), "of another time")
      #expect(try !record(state, in: 60).speaks(for: 3, now: now, standing: nil), "not yet due")
    }
    for state in [AlarmRecord.State.gone, .refused] {
      #expect(try !record(state).speaks(for: 3, now: now, standing: nil), "\(state)")
    }
  }

  /// The notice behind it was not taken, or the app was cut off before it noted that.
  @Test func anAlarmWithoutANoticeBehindItKeepsNoPushSilent() throws {
    for hasNet in [false, nil] {
      #expect(try !record(.set, hasNet: hasNet).speaks(for: 3, now: now, standing: nil))
      #expect(try record(.stopped, hasNet: hasNet).speaks(for: 3, now: now, standing: nil))
    }
  }

  @Test func withoutThePermissionNothingRang() throws {
    for state in [AlarmRecord.State.set, .setting] {
      for standing in [Set<UUID>(), nil] {
        var book = AlarmBook()
        book.alarms = ["one": try record(state)]
        book.compare(with: standing, isAllowed: false, now: now)
        #expect(book.alarms["one"]?.state == .gone)
      }
    }
    var book = AlarmBook()
    book.alarms = ["one": try record(.stopped)]
    book.compare(with: [], isAllowed: false, now: now)
    #expect(book.alarms["one"]?.state == .stopped, "the owner has heard this one")
  }

  /// Cut off while one took the place of another.
  @Test(arguments: [true, false]) func ofTwoThatStandOneIsKnown(isNewThere: Bool) throws {
    var one = try record(.set, in: 60)
    let (old, new) = (one.alarm, UUID())
    one.next = new
    #expect(one.all == [old, new])
    var book = AlarmBook()
    book.alarms = ["one": one]
    book.compare(with: isNewThere ? [old, new] : [old], now: now)
    #expect(book.alarms["one"]?.alarm == (isNewThere ? new : old))
    #expect(book.alarms["one"]?.state == .set && book.alarms["one"]?.next == nil)
  }

  @Test func aRecordThatHadOnlyBegunIsCheckedAgainstTheSystem() throws {
    let one = try record(.setting)
    #expect(one.speaks(for: 3, now: now, standing: [one.alarm]))
    #expect(!one.speaks(for: 3, now: now, standing: []))
    #expect(!one.speaks(for: 3, now: now, standing: nil), "in doubt it sounds")
  }

  /// It goes by the clock, and the phone has been taken to a place with another one since.
  @Test func aClockThatJumpedMakesThePushSound() throws {
    func place(_ hours: Int) throws -> Calendar {
      var calendar = Calendar(identifier: .gregorian)
      calendar.timeZone = try #require(TimeZone(secondsFromGMT: hours * 3600))
      return calendar
    }
    var one = try record(.set)
    one.clock = try place(0).dateComponents(
      [.era, .year, .month, .day, .hour, .minute, .second], from: one.at)
    let here = Set([one.alarm])
    #expect(one.speaks(for: 3, now: now, standing: here, in: try place(0)))
    #expect(!one.speaks(for: 3, now: now, standing: here, in: try place(5)), "jumped over")
    #expect(!one.speaks(for: 3, now: now, standing: here, in: try place(-5)), "still to come")
    one.state = .stopped
    #expect(one.speaks(for: 3, now: now, standing: [], in: try place(5)), "it was heard")

    // It rang by the clock of the new place, before the moment for which it was set.
    var early = try record(.set, in: 3600)
    early.clock = try place(0).dateComponents(
      [.era, .year, .month, .day, .hour, .minute, .second], from: early.at)
    var book = AlarmBook()
    book.alarms = ["one": early]
    book.compare(with: [], now: now, in: try place(5))
    #expect(book.alarms["one"]?.state == .rang)
  }

  @Test func theListOfTheSystemHasTheLastWord() throws {
    func after(_ one: AlarmRecord, _ standing: Set<UUID>?) -> AlarmRecord.State? {
      var book = AlarmBook()
      book.alarms = [one.firing: one]
      book.compare(with: standing, now: now)
      return book.alarms[one.firing]?.state
    }
    let begun = try record(.setting, in: 60)
    let set = try record(.set, in: 60)
    let over = try record(.set)
    #expect(after(begun, [begun.alarm]) == .set)
    #expect(after(begun, []) == .gone)
    #expect(after(begun, nil) == .setting, "nobody knows")
    #expect(after(set, []) == .gone, "it was lost before its time")
    #expect(after(over, []) == .rang)
    #expect(after(over, [over.alarm]) == .set, "it sounds now")
    #expect(after(try record(.stopped), []) == .stopped)
    #expect(after(try record(.stopped, in: -AlarmBook.keep - 1), []) == nil, "long over")
  }

  @Test func aNumberThatIsNotHigherIsOld() throws {
    var book = AlarmBook()
    #expect(book.isNew(1, for: "one"))
    book.alarms["one"] = try record(.gone, command: 5)
    #expect(!book.isNew(5, for: "one") && !book.isNew(4, for: "one") && book.isNew(6, for: "one"))
    #expect(book.isNew(1, for: "two"), "each firing has its own")
    #expect(book[notice: "rem_1"]?.net == "rem_1-net")
    let back = try JSONDecoder().decode(AlarmBook.self, from: JSONEncoder().encode(book))
    #expect(back == book)
  }
}

import Foundation
import Testing

@testable import XinuPlatform

@Suite struct AlarmBookTests {
  private let now = Date(timeIntervalSince1970: 1_800_000_000)

  private func record(
    _ state: AlarmRecord.State, command: Int = 3, in wait: TimeInterval = -60
  ) throws -> AlarmRecord {
    AlarmRecord(
      firing: "one", command: command, rev: "a", alarm: UUID(), at: now + wait, state: state,
      notice: "rem_1", url: try #require(URL(string: "xinubot://reminder")))
  }

  /// The daemon's pretend phone in `alarm-phone.ts` decides the same.
  @Test func aPushIsSilentOnlyWhereTheAlarmSpeaksForIt() throws {
    for state in [AlarmRecord.State.set, .rang, .stopped] {
      #expect(try record(state).speaks(for: 3, now: now, standing: nil), "\(state)")
      #expect(try record(state).speaks(for: 2, now: now, standing: nil), "\(state)")
      #expect(try !record(state).speaks(for: 4, now: now, standing: nil), "an older command")
      #expect(try !record(state, in: 60).speaks(for: 3, now: now, standing: nil), "not yet due")
    }
    for state in [AlarmRecord.State.gone, .refused] {
      #expect(try !record(state).speaks(for: 3, now: now, standing: nil), "\(state)")
    }
  }

  @Test func aRecordThatHadOnlyBegunIsCheckedAgainstTheSystem() throws {
    let one = try record(.setting)
    #expect(one.speaks(for: 3, now: now, standing: [one.alarm]))
    #expect(!one.speaks(for: 3, now: now, standing: []))
    #expect(!one.speaks(for: 3, now: now, standing: nil), "in doubt it sounds")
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

import Foundation
import Testing
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuPlatform
@testable import XinuReminders

@Suite struct FiringNoticeTests {
  /// The daemon's test in `push/reminder.test.ts` holds the same id.
  @Test func oneFiringHasOneShortId() {
    let firing = "rem:atlas/r-water:t:1800000000000"
    #expect(FiringNotice.id(of: firing) == "rem_435d20c50f0ab2a7cc0c7fa222c9b08b")
    let long = "rem:atlas/r-water:z:\(String(repeating: "x", count: 280)):1"
    #expect(FiringNotice.id(of: long).utf8.count <= 64)
    #expect(FiringNotice.id(of: long) != FiringNotice.id(of: firing))
  }

  @Test func itsAddressNamesTheFiringAndOpensNothingElse() throws {
    let named = FiringNotice(bot: "atlas", slug: "r-water", firing: "rem:atlas/r-water:c:9 & 10=+")
    #expect(FiringNotice(named.url) == named)
    #expect(AppLink(named.url) == nil)
    // As the daemon writes it, beside the card that a tap opens.
    let pushed = try #require(
      URL(
        string:
          "xinubot://thread/thr_1/card/crd_1?reminder=atlas/r-water&firing=rem%3Aatlas%2Fr-water%3At%3A1"
      ))
    #expect(AppLink(pushed) == .card("crd_1", in: "thr_1"))
    #expect(
      FiringNotice(pushed)
        == FiringNotice(bot: "atlas", slug: "r-water", firing: "rem:atlas/r-water:t:1"))
  }

  @Test(arguments: [
    "https://thread?reminder=atlas/r-water&firing=a", "xinubot://thread/thr_1/card/crd_1",
    "xinubot://reminder?reminder=atlas&firing=a", "xinubot://reminder?reminder=atlas/r-water",
    "xinubot://reminder?reminder=atlas/../x&firing=a", "xinubot://reminder?reminder=/x&firing=a",
    "xinubot://reminder?reminder=atlas/r-water&firing=",
  ])
  func anythingElseNamesNone(_ address: String) throws {
    #expect(FiringNotice(try #require(URL(string: address))) == nil)
  }
}

@Suite struct AnsweredTests {
  private static let zone = TimeZone(identifier: "Europe/Lisbon")!
  private var calendar: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = Self.zone
    return calendar
  }
  private func at(_ local: String) throws -> Date {
    try #require(Answered.date(local, in: calendar))
  }
  private let named = FiringNotice(bot: "atlas", slug: "r-water", firing: "rem:atlas/r-water:t:1")
  private func reply(_ action: String) -> NoticeReply {
    NoticeReply(
      notice: named.id, category: "reminder", action: action, url: named.url,
      title: "A reminder", body: "Water the plants")
  }
  private func said(_ body: JSONObject, at date: Date) throws -> Answered {
    try #require(Answered(Mutation(kind: .answer, route: named.route, body: body), said: date))
  }

  @Test func aNoticeHasThreeAnswersAndNoneIsSigned() {
    #expect(ReminderNotices.category.actions.map(\.title) == ["Done", "In an hour", "Tomorrow"])
    #expect(ReminderNotices.category.actions.allSatisfy { $0.needsUnlock })
    let bodies: [String: JSONObject] = [
      "done": ["state": .string("done")],
      "hour": ["state": .string("snooze"), "until": .string("1h")],
      "tomorrow": ["state": .string("snooze"), "until": .string("tomorrow")],
    ]
    for (action, body) in bodies {
      let mutation = ReminderNotices.mutation(reply(action))
      #expect(mutation?.route == "POST /reminders/atlas/r-water/state")
      #expect(mutation?.kind == .answer)
      #expect(
        mutation?.body == body.merging(["firingId": .string(named.firing)]) { first, _ in first })
    }
    #expect(ReminderNotices.mutation(reply("sign")) == nil)
    // A push whose box does not name the firing.
    #expect(
      ReminderNotices.mutation(NoticeReply(notice: "x", category: "reminder", action: "done"))
        == nil)
  }

  @Test func whatIsPutOffComesWhenTheRouteSaysSo() throws {
    let now = try at("2027-03-27T23:30")
    #expect(Answered.time("10m", from: now, in: calendar) == .at(now + 600))
    #expect(Answered.time("1h", from: now, in: calendar) == .at(now + 3600))
    // The clocks change in that night, and nine is nine.
    for word in ["tomorrow", "2027-03-28T09:00"] {
      guard case .clock(let nine)? = Answered.time(word, from: now, in: calendar) else {
        Issue.record("\(word) goes with the clock of the device")
        continue
      }
      #expect([nine.year, nine.month, nine.day, nine.hour, nine.minute] == [2027, 3, 28, 9, 0])
      #expect(nine.timeZone == nil, "wherever that is by then")
    }
    for wrong in ["", "h", "-1h", "0m", "1x", "soon", "2027-03-28"] {
      #expect(Answered.time(wrong, from: now, in: calendar) == nil, "\(wrong)")
    }
  }

  @Test func anAnswerEndsItsFiringAndNoOther() throws {
    let now = try at("2027-03-01T08:00")
    let other = FiringNotice(bot: "atlas", slug: "r-water", firing: "rem:atlas/r-water:t:2")
    let id = JSONValue.string(named.firing)
    let done = try said(["state": .string("done"), "firingId": id], at: now)
    #expect(done.ends(named) && !done.ends(other))
    let removed = try said(["state": .string("remove")], at: now)
    #expect(removed.ends(named) && removed.ends(other))
    let reworded = try said(
      ["state": .string("edit"), "firingId": id, "text": .string("Water them")], at: now)
    #expect(!reworded.ends(named), "it comes when it would have")
    let moved = try said(
      ["state": .string("edit"), "firingId": id, "at": .string("2027-03-02T10:00")], at: now)
    #expect(moved.ends(named) && moved.again(in: calendar) != nil)
    #expect(Answered(Mutation(kind: .other, route: "POST /reminders/held"), said: now) == nil)
    #expect(
      Answered(
        Mutation(
          kind: .other, route: "POST /automations/a/b/state", body: ["state": .string("done")]),
        said: now) == nil)
  }

  @Test func whoAnswersOneAnswersAllThatSayItAgain() async throws {
    let (notifier, now) = (TestNotifier(), Date())
    let again = (1...2).map {
      FiringNotice(bot: "atlas", slug: "r-water", firing: "rem:atlas/r-water:g:t:1:\($0)")
    }
    let other = FiringNotice(bot: "atlas", slug: "r-water", firing: "rem:atlas/r-water:g:t:2:1")
    #expect(again.map { FiringNotice.root(of: $0.firing) } == [named.firing, named.firing])
    #expect(FiringNotice.root(of: named.firing) == named.firing)
    for (index, one) in ([named] + again + [other]).enumerated() {
      notifier.schedule(
        HeldReminders.notice(one, id: one.id, "Water the plants"),
        .at(now + Double(60 * (index + 1))))
    }
    // The owner answers the first that says it again, on the notice itself.
    notifier.ring(named.id)
    notifier.ring(again[0].id)
    let done = NoticeReply(
      notice: again[0].id, category: "reminder", action: "done", url: again[0].url)
    #expect(await ReminderNotices.atOnce(done, notifier, now: now) == [])
    #expect(notifier.pending() == [other.id] && notifier.delivered().isEmpty)
  }

  @Test func theNoticeActsBeforeTheMacKnows() async throws {
    let (notifier, now) = (TestNotifier(), Date())
    let later = "\(named.firing):later"
    notifier.schedule(
      HeldReminders.notice(named, id: named.id, "Water the plants"), .at(now + 60))
    let first = await ReminderNotices.atOnce(reply("hour"), notifier, now: now)
    #expect(first == [FiringNotice.id(of: later)])
    let waits = notifier.state.withLock { $0.scheduled }
    #expect(waits.map(\.notice.id) == [FiringNotice.id(of: later)])
    #expect(waits.first?.time == .at(now + 3600))
    // The words on a delivered notice were allowed then. An action cannot vouch for them now.
    let plain = HeldReminders.notice(named, id: FiringNotice.id(of: later), nil)
    #expect(waits.first?.notice == plain)
    #expect(plain.rings && plain.category == ReminderNotices.category.id && plain.url == named.url)
    // Another word on the same firing takes the place of the first.
    #expect(await ReminderNotices.atOnce(reply("tomorrow"), notifier, now: now)?.count == 1)
    let tomorrow = notifier.state.withLock { $0.scheduled }
    #expect(tomorrow.map(\.notice) == [plain])
    #expect(tomorrow.first?.time == Answered.time("tomorrow", from: now, in: .current))
    #expect(await ReminderNotices.atOnce(reply("done"), notifier, now: now) == [])
    #expect(notifier.pending().isEmpty)
  }

  @Test func offlineWithdrawalKeepsTheFiringAndSnoozeAtTheirOriginalTimes() async throws {
    let notifier = TestNotifier()
    let now = Date()
    let clock = try #require(Answered.time("tomorrow", from: now, in: calendar))
    let later = FiringNotice.id(of: "\(named.firing):later")
    let other = Notice(id: "other", title: "Other", body: "Unchanged")
    notifier.schedule(HeldReminders.notice(named, id: named.id, "Water", version: 7), clock)
    notifier.schedule(HeldReminders.notice(named, id: later, "Water"), .at(now + 600))
    notifier.schedule(other, .at(now + 60))
    notifier.schedule(HeldReminders.notice(named, id: "rem_rung", "Water"), .at(now))
    notifier.ring("rem_rung")

    await notifier.hidePreviews(forPending: FiringNotice.prefix)
    let waiting = notifier.state.withLock { $0.scheduled }
    #expect(waiting.count == 3)
    let held = try #require(waiting.first { $0.notice.id == named.id })
    #expect(held.notice == HeldReminders.notice(named, id: named.id, nil, version: 7))
    #expect(held.time == clock)
    let snooze = try #require(waiting.first { $0.notice.id == later })
    #expect(snooze.notice == HeldReminders.notice(named, id: later, nil))
    #expect(snooze.time == .at(now + 600))
    #expect(waiting.contains { $0.notice == other })
    #expect(notifier.delivered() == ["rem_rung"])
  }

  @MainActor @Test func aSnoozeRechecksConsentWhenSchedulingFinishes() async throws {
    let notifier = TestNotifier()
    let now = Date()
    let mutation = try #require(ReminderNotices.mutation(reply("hour")))
    let answer = try #require(Answered(mutation, said: now))
    let later = try #require(answer.standIn)
    await HeldReminders.take(
      answer, on: notifier, now: now, words: "Water the plants",
      showsPreviews: { notifier.pending().isEmpty })
    let waiting = notifier.state.withLock { $0.scheduled }
    #expect(waiting.map(\.notice) == [HeldReminders.notice(named, id: later, nil)])
    #expect(waiting.first?.time == .at(now + 3600))
  }

  @Test func aRefusedReplacementDoesNotLeavePrivateWordsPending() async {
    let notifier = ControlledNotifier { notice, _ in
      #expect(notice.title == Notice.plainTitle && notice.body == Notice.plainBody)
      throw CancellationError()
    }
    notifier.base.schedule(HeldReminders.notice(named, id: named.id, "Water"), .at(Date() + 60))
    await notifier.hidePreviews(forPending: FiringNotice.prefix)
    #expect(notifier.base.pending().isEmpty)
    #expect(notifier.base.state.withLock { $0.withdrawn } == [named.id])
  }

  @MainActor @Test(arguments: ["done", "hour"])
  func anAnswerDuringPreviewReplacementWins(_ action: String) async throws {
    let now = try at("2027-03-01T08:00")
    let mutation = try #require(ReminderNotices.mutation(reply(action)))
    let answer = try #require(Answered(mutation, said: now))
    let later = try #require(answer.standIn)
    let id = action == "done" ? named.id : later
    let old = NoticeTime.at(now + 600)
    let (paused, pause) = AsyncStream.makeStream(of: CheckedContinuation<Void, Never>.self)
    let notifier = ControlledNotifier { notice, time in
      guard time == old else { return }
      #expect(notice.id == id && notice.body == Notice.plainBody)
      await withCheckedContinuation { turn in pause.yield(turn) }
    }
    notifier.base.schedule(HeldReminders.notice(named, id: id, "Water"), old)
    let sweep = Task {
      await notifier.hidePreviews(forPending: FiringNotice.prefix)
      pause.finish()
    }
    var turns = paused.makeAsyncIterator()
    let replacement = try #require(await turns.next())
    // The system has the old deadline in hand. Start the answer up to its first suspension
    // and check it queued before letting that replacement finish.
    let waiting = PendingNoticeChange.waitingCount
    let taking = Task.immediate { @MainActor in
      await HeldReminders.take(answer, on: notifier, now: now)
    }
    #expect(PendingNoticeChange.waitingCount == waiting + 1)
    replacement.resume()
    await sweep.value
    let result = await taking.value
    let scheduled = notifier.base.state.withLock { $0.scheduled }
    if action == "done" {
      #expect(result == nil && scheduled.isEmpty)
    } else {
      #expect(result == later)
      #expect(scheduled.map(\.notice) == [HeldReminders.notice(named, id: later, nil)])
      #expect(scheduled.first?.time == .at(now + 3600))
    }
  }

  @Test func theClockOfTheDeviceCountsForATimeOfTheOwner() throws {
    let now = try at("2027-03-01T08:00")
    func firing(_ zone: String?, _ local: String?, _ date: Date) -> HeldReminders.Upcoming.Firing {
      .init(
        firingId: "f", rev: "r", bot: "atlas", slug: "r-water", at: date.millis, local: local,
        zone: zone, text: nil, unchecked: nil)
    }
    let moment = now + 7200
    #expect(
      HeldReminders.time(of: firing("owner", "2027-03-01T18:00", moment), now: now, in: calendar)
        == Answered.clock("2027-03-01T18:00", in: calendar))
    #expect(
      HeldReminders.time(
        of: firing("Asia/Tokyo", "2027-03-01T18:00", moment), now: now, in: calendar)
        == .at(moment))
    // Only the Mac can look at its condition, so its word is waited for.
    let backup = HeldReminders.Upcoming.Firing(
      firingId: "f", rev: "r", bot: "atlas", slug: "r-water", at: moment.millis,
      local: "2027-03-01T18:00", zone: "owner", text: "Pay", unchecked: "Unless it is paid.")
    guard case .clock(let late)? = HeldReminders.time(of: backup, now: now, in: calendar) else {
      Issue.record("it goes with the clock")
      return
    }
    #expect([late.hour, late.minute, late.second] == [18, 1, 30])
    // The owner flew east and that hour is over here. The moment itself is not.
    #expect(
      HeldReminders.time(of: firing("owner", "2027-03-01T07:00", moment), now: now, in: calendar)
        == .at(moment))
    #expect(
      HeldReminders.time(of: firing("owner", "2027-03-01T07:00", now - 60), now: now, in: calendar)
        == nil)
    #expect(HeldReminders.time(of: firing(nil, nil, moment), now: now, in: calendar) == .at(moment))
  }

  @Test func aNoticeSaysNoMoreThanTheOwnerLetsIt() {
    let silent = HeldReminders.notice(named, id: named.id, nil)
    #expect(silent.title == Notice.plainTitle && silent.body == Notice.plainBody)
    #expect(!"\(silent)".contains("plants"))
    #expect(HeldReminders.notice(named, id: named.id, "").body == Notice.plainBody)
    let open = HeldReminders.notice(named, id: named.id, "Water the plants")
    #expect(open.body == "Water the plants" && open.level == .timeSensitive && open.rings)
  }
}

private struct ControlledNotifier: Notifier {
  let base = TestNotifier()
  let beforeSchedule: @Sendable (Notice, NoticeTime) async throws -> Void
  func register() -> PushRegistration? { nil }
  func show(_ notice: Notice) { base.show(notice) }
  func schedule(_ notice: Notice, _ time: NoticeTime) async throws {
    try await beforeSchedule(notice, time)
    base.schedule(notice, time)
  }
  func withdraw(_ ids: [String]) { base.withdraw(ids) }
  func delivered() -> [String] { base.delivered() }
  func pending() -> [String] { base.pending() }
  func own() -> [OwnNotice] { base.own() }
  func setBadge(_ count: Int) { base.setBadge(count) }
  func set(categories: [NoticeCategory]) { base.set(categories: categories) }
  func replies() -> AsyncStream<NoticeReply> { base.replies() }
}

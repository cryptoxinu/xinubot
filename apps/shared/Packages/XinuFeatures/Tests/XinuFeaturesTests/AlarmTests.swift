import Foundation
import Synchronization
import Testing
import XinuDemo
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures
@testable import XinuReminders

/// The Mac's side of the alarms: it says what the test tells it to, and notes what it hears, in its order.
private final class MacOfAlarms: Sendable {
  struct State {
    var firings: [(id: String, rev: String, at: Date)] = []
    var set: [(id: String, command: Int, rev: String)] = []
    var clear: [(id: String, command: Int)] = []
    var asks = false
    /// The time as the clock of the owner shows it, for reminders that go with them.
    var ownClock: String?
    /// The Mac is older than the alarms and has no such route.
    var isOlder = false
    /// Nothing about alarms gets through.
    var isSilent = false
    /// The list of the reminders cannot be read.
    var isCut = false
    var said: [AlarmStateRequest] = []
    var held: [[String]] = []
    /// The name of each question.
    var heard: [String] = []
  }
  let state = Mutex(State())

  func answer(_ method: String, _ path: String, _ body: JSONObject) throws -> Data? {
    guard path.hasPrefix("/reminders/") || path == "/alarms/state" else { return nil }
    let encoder = JSONEncoder()
    return try state.withLock { state in
      state.heard.append(path.split(separator: "?").first.map(String.init) ?? path)
      if path == "/alarms/state" {
        if state.isOlder { throw Refusal(.notFound) }
        if state.isSilent { throw Refusal(.timeout) }
        let said = try JSONDecoder().decode(AlarmStateRequest.self, from: encoder.encode(body))
        state.said.append(said)
        // As the Mac does: what the phone has done is not asked for again.
        let done = Dictionary(uniqueKeysWithValues: said.alarms.map { ($0.firingId, $0.command) })
        let set = state.set.filter { (done[$0.id] ?? 0) < $0.command }
        let clear = state.clear.filter { (done[$0.id] ?? 0) < $0.command }
        let firings = state.firings
        return try encoder.encode(
          AlarmOrders(
            set: set.map { one in
              AlarmOrder(
                firingId: one.id, command: one.command, rev: one.rev,
                at: firings.first { $0.id == one.id }?.at.millis ?? 0)
            },
            clear: clear.map { AlarmClear(firingId: $0.id, command: $0.command) },
            asks: state.asks && said.can == .unasked, known: said.known, stale: []))
      }
      if method == "GET" {
        if state.isCut { throw CancellationError() }
        let (local, zone) = (
          state.ownClock ?? "2027-01-01T09:00", state.ownClock == nil ? "Etc/UTC" : "owner"
        )
        return try encoder.encode(
          JSONObject(
            uniqueKeysWithValues: [
              ("seq", .integer(1)),
              (
                "firings",
                .array(
                  state.firings.map {
                    .object([
                      "firingId": .string($0.id), "rev": .string($0.rev), "bot": .string("atlas"),
                      "slug": .string("r-\($0.id)"), "at": .integer(Int64($0.at.millis)),
                      "local": .string(local), "zone": .string(zone),
                      "text": .string("Take the pills"), "actions": .array([]),
                    ])
                  })
              ),
            ]))
      }
      if case .array(let held)? = body["held"] {
        state.held.append(
          held.compactMap {
            guard case .object(let one) = $0, case .string(let id)? = one["firingId"] else {
              return nil
            }
            return id
          })
      }
      return try encoder.encode(["gone": JSONValue.array([])])
    }
  }
}

/// The phone's part of R-641. At each step something rings.
@MainActor @Suite(.serialized) struct AlarmTests {
  private let alarms = TestAlarms()
  /// A time crosses the wire in whole milliseconds, so it comes back the same only when it has no smaller part.
  private let soon = Date(timeIntervalSince1970: (Date().timeIntervalSince1970 + 3600).rounded())

  private func opened() async throws -> (Demo, Workspace, MacOfAlarms) {
    let demo = try await Demo(.talks, pace: .milliseconds(1), alarms: alarms)
    let mac = MacOfAlarms()
    await demo.daemon.turn { $0.beside = { try mac.answer($0, $1, $2) } }
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    try await eventually("the link is live") { workspace.link.isLive }
    demo.notifier.state.withLock { $0.permission = .allowed }
    return (demo, workspace, mac)
  }
  private func pending(_ demo: Demo) -> Set<String> {
    Set(demo.notifier.pending().filter { $0.hasPrefix(FiringNotice.prefix) })
  }
  private let usual = FiringNotice.id(of: "one")
  private var net: String { "\(usual)-net" }
  private func one() throws -> AlarmRecord {
    try #require(try alarms.records.read().alarms["one"])
  }
  private func order(_ mac: MacOfAlarms, _ command: Int, rev: String = "a", at: Date? = nil) {
    mac.state.withLock {
      $0.firings = [("one", rev, at ?? soon)]
      $0.set = [("one", command, rev)]
      $0.clear = []
    }
  }

  @Test func theAlarmStandsBeforeTheUsualNoticeGoesAndThenItIsSaid() async throws {
    let (demo, workspace, mac) = try await opened()
    order(mac, 4)
    try await HeldReminders.refresh(workspace)
    #expect(alarms.state.withLock { $0.has.map(\.at) } == [soon])
    #expect(pending(demo) == [net], "one short time after the alarm, in case nobody heard it")
    let at = demo.notifier.state.withLock { state in
      state.scheduled.first { $0.notice.id == net }?.time
    }
    #expect(at == .at(soon + AlarmRound.net))
    let last = try #require(mac.state.withLock { $0.said.last })
    #expect(last.alarms.map(\.state) == [.set] && last.alarms.map(\.command) == [4])
    #expect(last.known == 4 && last.can == .allowed)
    #expect(mac.state.withLock { $0.held.last } == [], "the Mac hears that the notice is gone")
    #expect(
      mac.state.withLock { $0.heard.suffix(4) }
        == ["/alarms/state", "/reminders/upcoming", "/reminders/held", "/alarms/state"])
    // Read again, nothing is set a second time.
    try await HeldReminders.refresh(workspace)
    #expect(alarms.state.withLock { $0.sets } == 1)
    #expect(pending(demo) == [net])
  }

  @Test func twoReadingsAtOnceSetOneAlarm() async throws {
    let (_, workspace, mac) = try await opened()
    order(mac, 1)
    async let first = HeldReminders.refresh(workspace)
    async let second = HeldReminders.refresh(workspace)
    _ = try await (first, second)
    #expect(alarms.state.withLock { $0.sets } == 1)
  }

  @Test func whatTheSystemRefusesComesAsUsualAndIsSaid() async throws {
    let (demo, workspace, mac) = try await opened()
    order(mac, 1)
    alarms.state.withLock { $0.refuses = .limit }
    try await HeldReminders.refresh(workspace)
    #expect(pending(demo) == [usual])
    let last = try #require(mac.state.withLock { $0.said.last?.alarms.first })
    #expect(last.state == .refused && last.reason == .limit)
    #expect(mac.state.withLock { $0.held.last } == ["one"])
  }

  /// The app is killed while the system takes the alarm.
  @Test(arguments: [TestAlarms.Moment.before, .after], [true, false])
  func cutOffInBetweenItNeverSetsASecondOne(_ moment: TestAlarms.Moment, isOpen: Bool) async throws
  {
    let (demo, workspace, mac) = try await opened()
    order(mac, 1)
    alarms.state.withLock { $0.dies = moment }
    await #expect(throws: (any Error).self) { try await HeldReminders.refresh(workspace) }
    #expect(pending(demo) == [usual], "the usual notice stands")
    #expect(try one().state == .setting)
    alarms.revive()
    alarms.state.withLock { $0.isOpen = isOpen }
    try await HeldReminders.refresh(workspace)
    let said = mac.state.withLock { $0.said.last?.alarms.first?.state }
    #expect(alarms.state.withLock { $0.sets } == (moment == .after ? 1 : 0))
    if isOpen {
      #expect(said == (moment == .after ? .set : .gone))
      #expect(pending(demo) == [moment == .after ? net : usual])
    } else {
      #expect(said == .setting, "it is not known, and that is what the Mac hears")
      #expect(pending(demo) == [usual])
    }
  }

  @Test func theUsualNoticeComesBackBeforeAnAlarmGoes() async throws {
    let (demo, workspace, mac) = try await opened()
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    mac.state.withLock { ($0.set, $0.clear) = ([], [("one", 2)]) }
    try await HeldReminders.refresh(workspace)
    #expect(pending(demo) == [usual])
    #expect(alarms.state.withLock { $0.has.isEmpty })
    #expect(try one().state == .gone && one().command == 2)
    // The first command comes late: it has a lower number.
    mac.state.withLock { ($0.set, $0.clear) = ([("one", 1, "a")], []) }
    try await HeldReminders.refresh(workspace)
    #expect(alarms.state.withLock { $0.sets } == 1)
    #expect(pending(demo) == [usual])
  }

  @Test func anotherTimeIsAnotherAlarm() async throws {
    let (demo, workspace, mac) = try await opened()
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    order(mac, 2, rev: "b", at: soon + 600)
    try await HeldReminders.refresh(workspace)
    #expect(alarms.state.withLock { $0.has.map(\.at) } == [soon + 600])
    #expect(pending(demo) == [net])
  }

  /// The owner took the permission away while the app was closed. Only the net is left until the app runs.
  @Test func withoutThePermissionAllIsAsBefore() async throws {
    let (demo, workspace, mac) = try await opened()
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    #expect(pending(demo) == [net])
    alarms.state.withLock { $0.permission = .denied }
    try await HeldReminders.refresh(workspace)
    #expect(pending(demo) == [usual])
    let last = try #require(mac.state.withLock { $0.said.last })
    #expect(last.can == .denied && last.alarms.map(\.state) == [.gone])
  }

  /// It is opened in the short time between an alarm that could not sound and the notice behind it.
  @Test func anAlarmThatWasNotAllowedNeverRang() async throws {
    let (demo, workspace, mac) = try await opened()
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    alarms.state.withLock { ($0.permission, $0.has) = (.denied, []) }
    try alarms.records.change { $0.alarms["one"]?.at = Date() - 30 }
    mac.state.withLock { ($0.firings, $0.set) = ([], []) }
    try await HeldReminders.refresh(workspace)
    #expect(try one().state == .gone)
    #expect(pending(demo) == [net], "it is all that is left")
    #expect(mac.state.withLock { $0.said.last?.alarms.map(\.state) } == [.gone])
    let record = try one()
    #expect(!record.speaks(for: 1, now: Date(), standing: []), "and the push sounds")
  }

  /// Without the notice behind it nobody relies on an alarm.
  @Test func anAlarmWithoutANoticeBehindItIsSaidToBeBare() async throws {
    let (demo, workspace, mac) = try await opened()
    demo.notifier.state.withLock { $0.permission = .refused }
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    #expect(alarms.state.withLock { $0.has.count } == 1, "it sounds all the same")
    #expect(pending(demo).isEmpty)
    let bare = { mac.state.withLock { $0.said.last?.alarms.first?.bare } }
    #expect(bare() == true)
    let record = try one()
    #expect(!record.speaks(for: 1, now: soon + 1, standing: nil))
    // The owner allows the notices again.
    demo.notifier.state.withLock { $0.permission = .allowed }
    try await HeldReminders.refresh(workspace)
    #expect(pending(demo) == [net] && bare() == nil)
    #expect(alarms.state.withLock { $0.sets } == 1)
  }

  /// The Mac went back to a version that has no alarms. It never says that one is to go, and its list is right.
  @Test(arguments: [false, true])
  func underAnOlderMacOnlyWhatItListsStillRings(isMoved: Bool) async throws {
    let (demo, workspace, mac) = try await opened()
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    mac.state.withLock { $0.isOlder = true }
    try await HeldReminders.refresh(workspace)
    #expect(alarms.state.withLock { $0.has.count } == 1 && pending(demo) == [net], "it is right")
    mac.state.withLock { [soon] in $0.firings = isMoved ? [("one", "b", soon + 600)] : [] }
    try await HeldReminders.refresh(workspace)
    #expect(alarms.state.withLock { $0.has.isEmpty })
    #expect(pending(demo) == (isMoved ? [usual] : []))
    #expect(try one().state == .gone)
  }

  @Test func whatTheMacCouldNotBeAskedStays() async throws {
    let (demo, workspace, mac) = try await opened()
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    mac.state.withLock { ($0.isSilent, $0.firings) = (true, []) }
    try await HeldReminders.refresh(workspace)
    #expect(alarms.state.withLock { $0.has.count } == 1)
    #expect(pending(demo) == [net])
  }

  /// Done on another device: the notice behind the alarm does not come, and where it stands already it goes.
  @Test(arguments: [false, true]) func theNoticeBehindItEndsWithTheReminder(isShown: Bool)
    async throws
  {
    let (demo, workspace, mac) = try await opened()
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    if isShown { demo.notifier.ring(net) }
    await demo.client.tookBack(
      PushBody(kind: "withdraw", title: "", body: "", url: "", ids: [usual]))
    #expect(!pending(demo).contains(net) && !demo.notifier.delivered().contains(net))
  }

  /// The app is killed while one alarm takes the place of another.
  @Test(arguments: [TestAlarms.Moment.before, .after])
  func cutOffWhileOneTakesThePlaceOfAnotherOneIsLeft(_ moment: TestAlarms.Moment) async throws {
    let (demo, workspace, mac) = try await opened()
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    try workspace.show(previews: true)
    alarms.state.withLock { $0.dies = moment }
    _ = try? await HeldReminders.refresh(workspace)
    #expect(alarms.state.withLock { $0.has.count } == (moment == .after ? 2 : 1))
    let known = try Set(one().all)
    #expect(alarms.state.withLock { $0.has.allSatisfy { known.contains($0.id) } })
    alarms.revive()
    try await HeldReminders.refresh(workspace)
    #expect(alarms.state.withLock { $0.has.map(\.title) } == ["Take the pills"])
    #expect(try one().alarm == alarms.state.withLock { $0.has.first?.id } && one().next == nil)
    #expect(pending(demo) == [net])
  }

  @Test func theOwnerIsAskedOnlyInFrontAndOnlyForAnAlarm() async throws {
    let (_, workspace, mac) = try await opened()
    alarms.state.withLock { $0.permission = .unasked }
    order(mac, 1)
    mac.state.withLock { $0.asks = true }
    try await HeldReminders.run(workspace)
    #expect(alarms.state.withLock { $0.questions } == 0, "nobody looks at it in a wake")
    await HeldReminders.follow(workspace)
    #expect(alarms.state.withLock { $0.questions } == 1)
    #expect(alarms.state.withLock { $0.has.count } == 1)
  }

  @Test func theWordsStandOnTheLockedScreenOnlyWhereTheOwnerLetsThem() async throws {
    let (_, workspace, mac) = try await opened()
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    let titles = { alarms.state.withLock { $0.has.map(\.title) } }
    #expect(titles() == [ReminderNotices.title])
    try workspace.show(previews: true)
    try await HeldReminders.refresh(workspace)
    #expect(titles() == ["Take the pills"])
    try workspace.show(previews: false)
    try await HeldReminders.refresh(workspace)
    #expect(titles() == [ReminderNotices.title])
  }

  @Test func doneHereEndsTheAlarmBeforeTheMacKnows() async throws {
    let (demo, workspace, mac) = try await opened()
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    let route = FiringNotice(bot: "atlas", slug: "r-one", firing: "one").route
    let said = Mutation(
      kind: .answer, route: route, body: ["state": .string("done"), "firingId": .string("one")])
    await AlarmRound.end(try #require(Answered(said, said: Date())), in: workspace)
    #expect(alarms.state.withLock { $0.has.isEmpty })
    #expect(pending(demo).isEmpty)
  }

  /// It sounds here at this moment, and the owner says "done" on another device. That the list cannot be read holds
  /// nothing up.
  @Test func whatWasAnsweredElsewhereStopsWhileItSounds() async throws {
    let (demo, workspace, mac) = try await opened()
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    try alarms.records.change { $0.alarms["one"]?.at = Date() - 30 }
    mac.state.withLock { ($0.firings, $0.set, $0.isCut) = ([], [], true) }
    await #expect(throws: (any Error).self) { try await HeldReminders.refresh(workspace) }
    #expect(alarms.state.withLock { $0.has.count } == 1, "nothing stops it by itself")
    mac.state.withLock { $0.clear = [("one", 2)] }
    await #expect(throws: (any Error).self) { try await HeldReminders.refresh(workspace) }
    #expect(alarms.state.withLock { $0.has.isEmpty })
    #expect(try one().state == .stopped && one().command == 2)
    #expect(!pending(demo).contains(net), "and the notice behind it does not come either")
    mac.state.withLock { $0.isCut = false }
    try await HeldReminders.refresh(workspace)
    #expect(mac.state.withLock { $0.said.last?.alarms.first?.state } == .stopped)
  }

  /// A calendar in a place whose clock is so many hours off that of the first one.
  private func place(_ hours: Int) throws -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(secondsFromGMT: hours * 3600))
    return calendar
  }
  private func goesWithTheOwner(_ mac: MacOfAlarms, in wait: TimeInterval) throws -> Date {
    let home = try place(0)
    let at = try #require(home.dateInterval(of: .minute, for: Date() + wait)?.start)
    order(mac, 1, at: at)
    let parts = home.dateComponents([.year, .month, .day, .hour, .minute], from: at)
    let shown = try [parts.year, parts.month, parts.day, parts.hour, parts.minute].map {
      String(format: "%02d", try #require($0))
    }
    mac.state.withLock {
      $0.ownClock = "\(shown[0])-\(shown[1])-\(shown[2])T\(shown[3]):\(shown[4])"
    }
    return at
  }

  /// "Wake me at 7" is 7 where the owner is, also when the phone cannot reach the Mac there.
  @Test func anAlarmByTheClockGoesWithItsOwner() async throws {
    let (demo, workspace, mac) = try await opened()
    let at = try goesWithTheOwner(mac, in: 5 * 3600)
    try await HeldReminders.refresh(workspace, calendar: place(0))
    let set = try #require(alarms.state.withLock { $0.has.first })
    let shown = try place(0).dateComponents([.hour, .minute], from: at)
    #expect(set.at == at && set.clock?.hour == shown.hour && set.clock?.minute == shown.minute)
    let behind = demo.notifier.state.withLock { state in
      state.scheduled.last { $0.notice.id == net }?.time
    }
    guard case .clock(let parts) = behind else { return #expect(Bool(false), "a moment") }
    #expect(try place(0).date(from: parts) == at + AlarmRound.net)
    // Read three hours further west, the record has the moment of there, and one alarm stands.
    try await HeldReminders.refresh(workspace, calendar: place(-3))
    #expect(alarms.state.withLock { $0.has.map(\.at) } == [at + 3 * 3600])
    #expect(alarms.state.withLock { $0.has.first?.clock?.hour } == shown.hour)
    #expect(try one().at == at + 3 * 3600)
    #expect(pending(demo) == [net])
    let sets = alarms.state.withLock { $0.sets }
    try await HeldReminders.refresh(workspace, calendar: place(-3))
    #expect(alarms.state.withLock { $0.sets } == sets, "read again, nothing is set anew")
  }

  /// The system would take an hour of today for one of tomorrow, so what is far off has its moment until it is near.
  @Test func anAlarmThatIsFarOffHasItsMomentUntilItIsNear() async throws {
    let (_, workspace, mac) = try await opened()
    let at = try goesWithTheOwner(mac, in: 13 * 3600)
    try await HeldReminders.refresh(workspace, calendar: place(0))
    #expect(alarms.state.withLock { $0.has.map(\.at) } == [at])
    #expect(alarms.state.withLock { $0.has.first?.clock } == nil)
  }

  @Test func anAlarmThatNoRecordNamesGoes() async throws {
    let (_, workspace, _) = try await opened()
    try alarms.set(RealAlarm(id: UUID(), at: soon, title: "left behind"))
    try await HeldReminders.refresh(workspace)
    #expect(alarms.state.withLock { $0.has.isEmpty })
  }

  @Test func theEndOfThePairingEndsItsAlarms() async throws {
    let (_, workspace, mac) = try await opened()
    order(mac, 1)
    try await HeldReminders.refresh(workspace)
    await alarms.forget()
    #expect(alarms.state.withLock { $0.has.isEmpty })
    #expect(try alarms.records.read() == AlarmBook())
  }

  @Test func thePageSaysPlainlyWhyNoneComes() {
    func answer(_ can: AlarmPhone.Can?, on: Bool = true) -> AlarmsAnswer {
      AlarmsAnswer(
        on: on, phone: "dev_1", phones: [AlarmPhone(id: "dev_1", name: "Blue", can: can)],
        kinds: [], alarms: [])
    }
    #expect(AlarmWords.trouble(answer(.allowed)) == nil)
    #expect(AlarmWords.trouble(answer(.denied))?.contains("does not allow alarms") == true)
    #expect(AlarmWords.trouble(answer(.unasked))?.contains("Open Xinu Bot there") == true)
    let none = AlarmsAnswer(on: true, phones: [], kinds: [], alarms: [])
    #expect(AlarmWords.trouble(none)?.contains("No iPhone") == true)
    #expect(AlarmWords.line(answer(nil, on: false)).contains("Ask a bot"))
  }
}

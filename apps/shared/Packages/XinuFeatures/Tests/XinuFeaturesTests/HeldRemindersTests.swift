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

/// The reminders of the invented Mac.
private final class RemindersOfTheMac: Sendable {
  struct State {
    var firings: [JSONValue] = []
    /// What the device said that it holds, each time.
    var held: [[String]] = []
    var answers: [JSONObject] = []
  }
  let state = Mutex(State())

  func set(_ firings: [(id: String, text: String?, at: Date)]) {
    state.withLock {
      $0.firings = firings.map { firing in
        var fields: JSONObject = [
          "firingId": .string(firing.id), "rev": .string("rev-\(firing.id)"),
          "bot": .string("atlas"), "slug": .string("r-\(firing.id)"),
          "at": .integer(Int64(firing.at.millis)), "zone": .string("Etc/UTC"),
          "local": .string("2027-01-01T09:00"), "actions": .array([]),
        ]
        if let text = firing.text { fields["text"] = .string(text) }
        return .object(fields)
      }
    }
  }

  func answer(_ method: String, _ path: String, _ body: JSONObject) throws -> Data? {
    guard path.hasPrefix("/reminders/") else { return nil }
    let encoder = JSONEncoder()
    return try state.withLock { state in
      if method == "GET" {
        return try encoder.encode(["firings": JSONValue.array(state.firings)])
      }
      if path == "/reminders/held", case .array(let held)? = body["held"] {
        state.held.append(
          held.compactMap {
            guard case .object(let one) = $0, case .string(let id)? = one["firingId"] else {
              return nil
            }
            return id
          })
      } else {
        state.answers.append(body)
      }
      return try encoder.encode(JSONObject())
    }
  }
}

@MainActor @Suite struct HeldRemindersTests {
  private let session = TestSession()

  private func opened() async throws -> (Demo, Workspace, RemindersOfTheMac) {
    let demo = try await Demo(.talks, session: session, pace: .milliseconds(1))
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    try await eventually("the link is live") { workspace.link.isLive }
    let mac = RemindersOfTheMac()
    await demo.daemon.turn { $0.beside = { try mac.answer($0, $1, $2) } }
    demo.notifier.state.withLock { $0.permission = .allowed }
    return (demo, workspace, mac)
  }
  private func pending(_ demo: Demo) -> Set<String> {
    Set(demo.notifier.pending().filter { $0.hasPrefix(FiringNotice.prefix) })
  }
  private func ids(_ firings: String...) -> Set<String> { Set(firings.map(FiringNotice.id)) }

  @Test func theDeviceHoldsTheNextOnesAndSaysWhich() async throws {
    let (demo, workspace, mac) = try await opened()
    let soon = Date() + 3600
    // Of a private talk the daemon leaves the words out, and it still comes.
    mac.set([("one", "Water the plants", soon), ("two", nil, soon + 60)])
    try await HeldReminders.refresh(workspace)
    #expect(pending(demo) == ids("one", "two"))
    #expect(mac.state.withLock { $0.held } == [["one", "two"]])
    let bodies = demo.notifier.state.withLock { $0.scheduled.map(\.notice.body) }
    #expect(!bodies.contains("Water the plants"), "no words before the owner switched them on")
    #expect(
      demo.notifier.state.withLock { $0.scheduled.allSatisfy(\.notice.comesOverApp) },
      "the app may stand open on a Mac with nobody before it")
    try workspace.show(previews: true)
    mac.set([("one", "Water the plants", soon), ("three", nil, soon + 60)])
    try await HeldReminders.refresh(workspace)
    #expect(pending(demo) == ids("one", "three"), "one that is no more goes")
    let words = demo.notifier.state.withLock { state in
      state.scheduled.filter { $0.notice.id.hasPrefix(FiringNotice.prefix) }.map(\.notice.body)
    }
    #expect(Set(words) == ["Water the plants", Notice.plainBody])
  }

  @Test func neverMoreThanTheSystemKeeps() async throws {
    let (demo, workspace, mac) = try await opened()
    mac.set((0..<120).map { ("n\($0)", "x", Date() + Double(3600 + $0)) })
    try await HeldReminders.refresh(workspace)
    #expect(pending(demo).count == 48)
    #expect(mac.state.withLock { $0.held.last?.count } == 48)
    // One that is over is not set, for the system would show it at once.
    mac.set([("over", "x", Date() - 60)])
    try await HeldReminders.refresh(workspace)
    #expect(pending(demo).isEmpty)
    #expect(mac.state.withLock { $0.held.last } == [])
  }

  @Test func whereNoticesAreOffTheMacIsToldThatNothingIsHeld() async throws {
    let (demo, workspace, mac) = try await opened()
    demo.notifier.state.withLock { $0.permission = .refused }
    mac.set([("one", "x", Date() + 3600)])
    try await HeldReminders.refresh(workspace)
    #expect(pending(demo).isEmpty)
    #expect(mac.state.withLock { $0.held } == [[]])
  }

  @Test func whatWasAnsweredWithoutANetworkStaysAnswered() async throws {
    let (demo, workspace, mac) = try await opened()
    let soon = Date() + 3600
    mac.set([("one", "Water the plants", soon), ("two", "Feed the cat", soon)])
    try await HeldReminders.refresh(workspace)
    await demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("no connection") { !workspace.link.isLive }
    let named = { (id: String) in FiringNotice(bot: "atlas", slug: "r-\(id)", firing: id) }
    func answers(_ id: String, _ action: String) {
      demo.notifier.answers.add(
        NoticeReply(
          notice: FiringNotice.id(of: id), category: "reminder", action: action,
          url: named(id).url, title: "A reminder", body: "x"))
    }
    answers("one", "done")
    answers("two", "hour")
    try await eventually("both wait") { try await workspace.store.outbox().count == 2 }
    try await eventually("the device has done it") { pending(demo) == ids("two:later") }
    let shown = demo.notifier.state.withLock { $0.notes.map(\.body) }
    #expect(!shown.contains(NoticeReply.waits), "nothing is open, so nothing is said")
    // The app is opened again and nothing has been sent yet: neither of them comes back.
    let items = try await workspace.store.outbox()
    for item in items { await HeldReminders.take(item, in: workspace) }
    #expect(pending(demo) == ids("two:later"))
    await demo.daemon.turn { $0.unreachable = nil }
    await workspace.retry()
    try await eventually("the Mac has both") {
      let answers = mac.state.withLock { $0.answers }
      return Set(answers.compactMap { $0["state"] }) == [.string("done"), .string("snooze")]
    }
    try await eventually("nothing waits") {
      try await workspace.store.outbox().allSatisfy { ![.queued, .sending].contains($0.state) }
    }
    mac.set([("two:again", "Feed the cat", soon + 3600)])
    try await HeldReminders.refresh(workspace)
    #expect(pending(demo) == ids("two:again"), "the Mac's own takes the place of the stand-in")
  }

  @Test func aReminderThatWasAnsweredElsewhereLeavesThisScreen() async throws {
    let (demo, workspace, _) = try await opened()
    let first = await demo.daemon.threads.first
    let thread = try #require(first).id
    let id = FiringNotice.id(of: "one")
    demo.notifier.show(Notice(id: id, title: "", body: ""))
    var card = CardRecord(
      id: "crd_reminder", threadId: thread, state: .open, createdBy: .engine,
      body: .reminder(
        ReminderCard(
          bot: "atlas", slug: "r-one", firingId: "one", text: "Water", dueAt: Date().millis)))
    await demo.daemon.add(card: card)
    #expect(demo.notifier.delivered().contains(id))
    card.state = .resolved
    let done = card
    await demo.daemon.turn { $0.append(.cardUpdated(CardChanged(card: done)), in: thread) }
    try await eventually("it is gone") { !demo.notifier.delivered().contains(id) }
  }

  @Test func bothAppsHaveTheReminders() {
    let catalog = Catalog(registrations)
    #expect(catalog.categories.contains(ReminderNotices.category))
    #expect(catalog.wakes[HeldReminders.id] != nil)
  }

  /// The system woke the app and nobody looks at it. In front it does the same by itself.
  @Test func aWakeReadsTheListAgain() async throws {
    let (demo, workspace, mac) = try await opened()
    mac.set([("one", "x", Date() + 3600)])
    let catalog = Catalog(registrations)
    #expect(await demo.client.wake { await catalog.wake($0) } == false)
    #expect(pending(demo).isEmpty)
    session.send(.sleep)
    try await eventually("it sleeps") { !workspace.link.isLive }
    #expect(await demo.client.wake { await catalog.wake($0) })
    #expect(pending(demo) == ids("one"))
    try await eventually("it sleeps again") { !workspace.link.isLive }
  }
}

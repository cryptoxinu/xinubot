import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore

@testable import XinuSync

/// Words of the owner that did not come from the open app: from a Watch, or typed into a notice (R-715). Most of them come
/// while the iPhone is locked in a pocket and nothing that it keeps can be read.
@MainActor @Suite(.closesFirst) struct PassingTests {
  let daemon = FakeDaemon()
  private let shelf = MemoryAnswerShelf()
  private let vault = PocketVault(folder: Opened.folder())
  private let id = UUID()

  /// A phone that knows one bot with one talk.
  private func phone(
    now: @escaping @Sendable () -> Date = { Date() }
  ) async throws -> Device {
    await daemon.turn {
      $0.bots = [
        BotRecord(
          slug: "sage", name: "Sage", state: .active, primary: true, spaces: ["personal"]),
        BotRecord(slug: "old", name: "Old", state: .archived, primary: false, spaces: []),
      ]
    }
    await daemon.add(thread: plainThread())
    let phone = try await Device(
      daemon, id: "dev_1", mirror: vault, clock: StoppedClock(), shelf: shelf, now: now)
    return phone
  }

  private func read(_ workspace: Workspace) async throws {
    try await eventually("it has read all") {
      let roster = try await workspace.store.rosterNow()
      return roster?.isRead == true && roster?.threads.count == 1
    }
  }

  /// The app was open once, and the phone is locked now.
  private func pocketed(
    now: @escaping @Sendable () -> Date = { Date() }
  ) async throws -> Device {
    let before = try await phone(now: now)
    try await read(try await before.open())
    await before.client.take(.locked)
    let after = before.relaunched()
    lock(true)
    return after
  }

  private func lock(_ isLocked: Bool) {
    vault.set(locked: isLocked)
    shelf.state.withLock { $0.isLocked = isLocked }
  }

  private func say(_ words: String = "Feed the cat", on phone: Device) async -> Client.Said {
    await phone.client.say(words, to: "sage", in: thread, as: id, by: .watch)
  }

  /// By which way each message said that it came.
  private func ways() async throws -> [JSONValue?] {
    try await eventually("the Mac has the words") { await !daemon.messages.isEmpty }
    return try await daemon.seen.filter { $0.method == "POST" && $0.path.hasSuffix("/messages") }
      .map { try JSONDecoder().decode(JSONObject.self, from: $0.body)["way"] }
  }

  @Test func aLockedPhoneSendsAtOnceAndKeepsNothing() async throws {
    let phone = try await pocketed()
    #expect(await say(on: phone) == .sent(in: thread))
    #expect(
      await daemon.messages.map(\.blocks) == [
        [.text(TextBlock(text: "Feed the cat", inputKind: .typed))]
      ])
    #expect(try await ways() == [.string("watch")])
    #expect(shelf.state.withLock { $0.kept }.isEmpty)
    #expect(phone.session.questions.withLock { $0 } == 0)
  }

  @Test func withoutTheMacTheyWaitOnTheShelfAndGoOnce() async throws {
    let phone = try await pocketed()
    await daemon.turn { $0.unreachable = .hostSilent }
    #expect(await say(on: phone) == .kept(in: thread))
    #expect(shelf.state.withLock { $0.kept.count } == 1)

    lock(false)
    await daemon.turn { $0.unreachable = nil }
    let later = try await phone.open()
    try await eventually("they arrive") { await daemon.messages.count == 1 }
    try await eventually("nothing waits") { try await later.store.outbox().isEmpty }
    #expect(await daemon.messages.first?.clientOpId == id.uuidString.lowercased())
    #expect(try await ways() == [.string("watch")])
    #expect(shelf.state.withLock { $0.kept }.isEmpty)
    await later.close()
  }

  /// The Mac has them, and only its answer was lost. The phone sends them once more, and they are one message.
  @Test func aLostAnswerMakesNoSecondMessage() async throws {
    let phone = try await pocketed()
    await daemon.turn { $0.lostRoutes["/messages"] = 1 }
    #expect(await say(on: phone) == .kept(in: thread))
    #expect(await daemon.messages.count == 1)
    #expect(await say(on: phone) == .sent(in: thread))

    lock(false)
    let later = try await phone.open()
    try await eventually("nothing waits") { try await later.store.outbox().isEmpty }
    #expect(await daemon.messages.count == 1)
    await later.close()
  }

  /// A full disk is no reason not to send what the Mac would take.
  @Test func aFullDiskHoldsUpNothingThatTheMacTakes() async throws {
    let phone = try await pocketed()
    shelf.state.withLock { $0.isFull = true }
    #expect(await say(on: phone) == .sent(in: thread))
    #expect(await daemon.messages.count == 1)
  }

  @Test func whatCannotBeKeptIsSaidSo() async throws {
    let phone = try await pocketed()
    await daemon.turn { $0.unreachable = .hostSilent }
    shelf.state.withLock { $0.isFull = true }
    #expect(await say(on: phone) == .notKept)
    let words = String(repeating: "a", count: Workspace.largestMessage)
    #expect(await say(words, on: phone) == .tooLong)
    #expect(
      await Phone([], folder: Opened.folder()).client.say(
        "Hello", to: "sage", in: nil, as: id, by: .watch) == .unpaired)
  }

  @Test func wordsForAnotherMacNeverLeave() async throws {
    let phone = try await pocketed()
    let mutation = Client.message("For the old one", in: thread)
    let shelved: [String: Any] = [
      "daemonPub": "another", "at": 1,
      "mutation": try JSONSerialization.jsonObject(with: JSONEncoder().encode(mutation)),
    ]
    let kept = try JSONSerialization.data(withJSONObject: shelved)
    shelf.state.withLock { $0.kept[id.uuidString.lowercased()] = kept }
    lock(false)
    let later = try await phone.open()
    #expect(try await later.store.outbox().isEmpty)
    #expect(await daemon.messages.isEmpty)
    #expect(shelf.state.withLock { $0.kept }.isEmpty)
    await later.close()
  }

  // MARK: When they were said

  /// Every look at the clock finds it later than the one before, as two looks at a real one may.
  private func movingClock() -> @Sendable () -> Date {
    let looks = Looks()
    return { Date() + Double(looks.next()) / 1000 }
  }
  private final class Looks: Sendable {
    private let count = Mutex(0)
    func next() -> Int {
      count.withLock {
        $0 += 1
        return $0
      }
    }
  }
  private func snooze() -> Mutation {
    let notice = FiringNotice(bot: "sage", slug: "r-cat", firing: "one")
    return Mutation(kind: .other, route: notice.route, body: ["state": .string("snooze")])
  }

  /// "In an hour" counts from the tap: for the Mac by what stands in the answer, for this device by the row that keeps it.
  @Test func anAnswerIsAsOldAsItsRow() async throws {
    let phone = try await phone(now: movingClock())
    let workspace = try await phone.open()
    await daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("no connection") { !workspace.link.isLive }
    _ = try await phone.client.carry(snooze(), id: id)
    let row = try #require(try await workspace.store.outbox().first)
    #expect(row.mutation.body["said"] == .integer(Int64(row.createdAt)))
    await workspace.close()
  }

  @Test func anAnswerOnTheShelfIsAsOldAsItsPlaceThere() async throws {
    struct Kept: Decodable {
      let at: Millis
      let mutation: Mutation
    }
    let phone = try await pocketed(now: movingClock())
    await daemon.turn { $0.unreachable = .hostSilent }
    #expect(try await !phone.client.carry(snooze(), id: id))
    let words = try #require(shelf.state.withLock { $0.kept.values.first })
    let kept = try JSONDecoder().decode(Kept.self, from: words)
    #expect(kept.mutation.body["said"] == .integer(Int64(kept.at)))
  }

  // MARK: By which way they came

  /// An open iPhone says nothing about who spoke on the wrist.
  @Test func theWatchKeepsItsMarkEvenInFrontOfTheOwner() async throws {
    let phone = try await phone()
    let workspace = try await phone.open()
    try await read(workspace)
    await phone.client.take(.active)
    #expect(await say(on: phone) == .sent(in: thread))
    #expect(try await ways() == [.string("watch")])
    for request in await daemon.seen
    where request.path.hasSuffix("/messages") && request.method == "POST" {
      let body = try JSONDecoder().decode(JSONObject.self, from: request.body)
      #expect(body["session"] == nil)
    }
    await workspace.close()
  }

  /// The phone can go to sleep while the wrist speaks.
  @Test(arguments: [SessionEvent.inactive, .behind, .sleep])
  func behindAnythingElseTheySayWatch(_ event: SessionEvent) async throws {
    let phone = try await phone()
    let workspace = try await phone.open()
    try await read(workspace)
    await phone.client.take(.active)
    await phone.client.take(event)
    #expect(await say(on: phone) == .sent(in: thread))
    #expect(try await ways() == [.string("watch")])
    await workspace.close()
  }

  /// In front, but the way to the Mac is gone: they leave at some later moment, when nobody may be there.
  @Test func whatWaitsInTheOpenAppSaysWatchToo() async throws {
    let phone = try await phone()
    let workspace = try await phone.open()
    try await read(workspace)
    await phone.client.take(.active)
    await daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("no connection") { !workspace.link.isLive }
    #expect(await say(on: phone) == .kept(in: thread), "nobody has it but this phone")
    #expect(
      try await workspace.store.outbox().map { $0.mutation.body["way"] } == [.string("watch")])
    await workspace.close()
  }

  /// The app is open and connected, and the Mac says no.
  @Test func whatTheMacRefusesIsNotCalledSent() async throws {
    let phone = try await phone()
    let workspace = try await phone.open()
    try await read(workspace)
    await phone.client.take(.active)
    await daemon.turn {
      $0.refusals["/threads/"] = ErrorBody(
        code: .invalidArgument, message: "no", retryable: false)
    }
    #expect(await say(on: phone) == .notTaken)
    #expect(try await workspace.store.outbox().map(\.state) == [.refused])
    await workspace.close()
  }

  @Test func wordsOnANoticeSayWhereTheyCameFrom() async throws {
    let phone = try await pocketed()
    let reply = Client.message("Feed the cat", in: thread)
    #expect(try await phone.client.carry(reply, id: id))
    #expect(try await ways() == [.string("notice")])
  }

  // MARK: What the Watch shows

  @Test func theEndOfATalkComesFromTheMacToALockedPhone() async throws {
    let phone = try await pocketed()
    #expect(await say(on: phone) == .sent(in: thread))
    var answer = await botMessage("It is fed.", daemon)
    answer.blocks.append(
      .attachment(AttachmentBlock(blob: "a", name: "cat.jpg", mediaType: "image/jpeg", size: 1)))
    await daemon.add(message: answer)
    await daemon.run("run_1", .running, in: thread)
    let glance = try await phone.client.glance(at: thread)
    #expect(glance.lines.map(\.text) == ["Feed the cat", "It is fed.\n\ncat.jpg"])
    #expect(glance.lines.map(\.isOwners) == [true, false])
    #expect(glance.lines.first?.op == id.uuidString.lowercased())
    #expect(glance.isAtWork && !glance.needsOwner)

    await daemon.run("run_1", .succeeded, in: thread)
    #expect(try await !phone.client.glance(at: thread).isAtWork)
    await #expect(throws: DaemonError.self) { try await phone.client.glance(at: "../home") }
  }

  @Test func theBotsStandInTheOrderOfTheList() async throws {
    let phone = try await phone()
    let workspace = try await phone.open()
    try await read(workspace)
    await daemon.add(message: await botMessage("Good morning", daemon))
    try await eventually("it is here") { try await workspace.texts() == ["Good morning"] }
    let all = try await workspace.glances()
    #expect(all.map { $0.bot.slug } == ["sage"], "the archived one is not among them")
    #expect(all.first?.talk?.lines.map(\.text) == ["Good morning"])
    #expect(all.first?.talk?.thread == thread)
    await workspace.close()
  }
}

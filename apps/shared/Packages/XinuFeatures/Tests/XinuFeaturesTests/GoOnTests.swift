import Foundation
import Look
import SwiftUI
import Testing
import XinuCompat
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// A new thread that goes on from a message of another one.
@MainActor @Suite struct GoOnTests {
  private struct Talk {
    let demo: Demo
    let workspace: Workspace
    let old: ThreadId
    /// What was said in the old thread: the owner, the bot, the owner, the bot.
    let said: [MessageRecord]
  }

  /// The thread begins while the device listens, so all of it is there.
  private func talk() async throws -> Talk {
    let (demo, workspace) = try await open()
    let old = await demo.daemon.id("thr")
    let now = Date().millis
    await demo.daemon.add(
      thread: ThreadRecord(
        id: old, bot: "poppy", space: "personal", title: "Lisbon", sessionNo: 1,
        labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
        createdAt: now))
    for (n, words) in ["Four days in May?", "It fits.", "And in June?", "Not in June."].enumerated()
    {
      let isOwner = n.isMultiple(of: 2)
      await demo.daemon.add(
        message: MessageRecord(
          id: demo.daemon.id("msg"), threadId: old, role: isOwner ? .owner : .bot,
          source: isOwner ? .owner : .bot, blocks: [.text(TextBlock(text: words))],
          origin: isOwner ? .owner : .agent, createdAt: now))
    }
    let said = await demo.daemon.messages.filter { $0.threadId == old }
    try await eventually("all of it is here") {
      try await workspace.store.thread(old).messages.count == said.count
    }
    return Talk(demo: demo, workspace: workspace, old: old, said: said)
  }

  /// The model of a thread on the screen.
  private func shown(
    _ id: ThreadId, _ workspace: Workspace
  ) async throws -> (model: ThreadModel, end: () -> Void) {
    let model = ThreadModel(id, workspace: workspace)
    let follow = Task { await model.follow() }
    try await eventually("loaded") { model.content.thread != nil }
    return (model, { follow.cancel() })
  }

  /// The rows without the times: what was said, and "|" for the line.
  private func rows(_ model: ThreadModel) -> [String] {
    model.items.compactMap {
      switch $0.row {
      case .message(let message): MarkedText.words(of: message.blocks)
      case .goesOn: "|"
      default: nil
      }
    }
  }

  private func newThread(_ talk: Talk, from n: Int) async throws -> ThreadId {
    let (model, end) = try await shown(talk.old, talk.workspace)
    defer { end() }
    return try #require(await model.goOn(from: talk.said[n].id), "\(model.problem ?? "")")
  }

  /// This device lists every thread and has none of what was said, as after a long time without a connection.
  private func forgetMessages(_ talk: Talk) async throws {
    let link = try await talk.workspace.store.link()
    let threads = await talk.demo.daemon.threads
    let bots = await talk.demo.daemon.bots
    try await talk.workspace.store.replace(
      with: Snapshot(
        epoch: link.epoch, seq: link.lastSeq, stateSeq: link.stateSeq, ledgerN: link.ledgerN,
        missed: [], nextExpectedAt: .null, threads: threads, messages: [], bots: bots,
        inbox: InboxChanged(counts: [:], badge: 0), cards: [], runs: [], state: [], next: .null))
  }

  // MARK: The tap

  @Test func theNewThreadBeginsWithWhatWasSaidUpToThere() async throws {
    let talk = try await talk()
    let id = try await newThread(talk, from: 1)
    let made = try #require(await talk.demo.daemon.threads.first { $0.id == id })
    #expect(made.bot == "poppy" && made.space == "personal")
    #expect(made.forkedFrom?.messageId == talk.said[1].id)

    let (model, end) = try await shown(id, talk.workspace)
    defer { end() }
    try await eventually("it is there") {
      rows(model) == ["Four days in May?", "It fits.", "|"]
    }
    #expect(model.earlier == .shown && !model.lacksEarlier)

    // What is said now stands below the line, and the old thread knows nothing of it.
    model.text = "Book it"
    await model.send()
    try await eventually("sent") { rows(model).dropFirst(3).first == "Book it" }
    #expect(rows(model).prefix(3) == ["Four days in May?", "It fits.", "|"])
    let old = try await talk.workspace.store.thread(talk.old)
    #expect(old.messages.map(\.id) == talk.said.map(\.id))
  }

  /// The owner hears why, in place of a thread that does not know the message.
  @Test func aMessageThatNobodyHasReadIsNoPlaceToGoOnFrom() async throws {
    let talk = try await talk()
    let message = talk.said[2].id
    await talk.demo.daemon.turn { $0.unread = [message] }
    let (model, end) = try await shown(talk.old, talk.workspace)
    defer { end() }
    let before = await talk.demo.daemon.threads.count
    #expect(await model.goOn(from: message) == nil)
    #expect(model.problem?.contains("has not read this message yet") == true)
    #expect(await talk.demo.daemon.threads.count == before)
  }

  /// Without the guard the second tap would wait at the Mac like the first. So nobody waits for it before the Mac lets go.
  @Test(.timeLimit(.minutes(1))) func twoTapsMakeOneThread() async throws {
    let talk = try await talk()
    let (model, end) = try await shown(talk.old, talk.workspace)
    defer { end() }
    let before = await talk.demo.daemon.threads.count
    await talk.demo.daemon.turn { $0.holds = "/threads" }
    let first = Task { await model.goOn(from: talk.said[1].id) }
    try await eventually("it is asked for") {
      await talk.demo.daemon.seen.contains { $0.method == "POST" && $0.path == "/threads" }
    }
    let ended = Ended()
    let second = Task {
      let made = await model.goOn(from: talk.said[1].id)
      ended.isSo = true
      return made
    }
    try await eventually("the second tap ends at once") { ended.isSo }
    await talk.demo.daemon.letGo()
    #expect(await first.value != nil)
    #expect(await second.value == nil)
    #expect(await talk.demo.daemon.threads.count == before + 1)
  }

  @MainActor private final class Ended { var isSo = false }

  /// "Save this" and "Forget this" have their undo in the thread of the message, so only there they are offered.
  @Test func whatWasSaidBeforeIsChangedInItsOwnThread() async throws {
    let talk = try await talk()
    let id = try await newThread(talk, from: 1)
    let (model, end) = try await shown(id, talk.workspace)
    defer { end() }
    model.text = "Book it"
    await model.send()
    try await eventually("sent") {
      model.content.earlier.count == 2 && model.content.messages.first?.role == .owner
    }
    func offered(_ message: MessageRecord, in model: ThreadModel) -> [MessageOffer] {
      MessageOffer.on(message, isEarlier: model.isEarlier(message))
    }
    #expect(offered(model.content.earlier[0], in: model) == [.copy, .goOn])
    #expect(offered(model.content.earlier[1], in: model) == [.copy, .quote, .goOn])
    let own = try #require(model.content.messages.first)
    #expect(offered(own, in: model) == [.copy, .goOn, .save, .forget])

    let (old, endOld) = try await shown(talk.old, talk.workspace)
    defer { endOld() }
    #expect(offered(talk.said[0], in: old) == [.copy, .goOn, .save, .forget])
    #expect(offered(talk.said[1], in: old) == [.copy, .quote, .goOn, .forget])
  }

  // MARK: What was said before is not here

  @Test func whatIsNotOnThisDeviceIsAskedFor() async throws {
    let talk = try await talk()
    let id = try await newThread(talk, from: 1)
    try await forgetMessages(talk)
    let (model, end) = try await shown(id, talk.workspace)
    defer { end() }
    #expect(model.earlier == .coming && model.lacksEarlier)
    #expect(rows(model) == ["|"])
    await model.bringEarlier()
    try await eventually("it came") { rows(model) == ["Four days in May?", "It fits.", "|"] }
    #expect(model.earlier == .shown)
  }

  @Test func whatCouldNotBeReadCanBeAskedForAgain() async throws {
    let talk = try await talk()
    let id = try await newThread(talk, from: 1)
    try await forgetMessages(talk)
    let (model, end) = try await shown(id, talk.workspace)
    defer { end() }
    await talk.demo.daemon.turn {
      $0.refusals["/threads"] = ErrorBody(code: .diskLow, message: "", retryable: false)
    }
    await model.bringEarlier()
    #expect(model.earlier == .failed)
    await talk.demo.daemon.turn { $0.refusals = [:] }
    await model.bringEarlier()
    try await eventually("it came") { model.earlier == .shown }
  }

  @Test func withoutAConnectionItSaysThatItComesLater() async throws {
    let talk = try await talk()
    let id = try await newThread(talk, from: 1)
    try await forgetMessages(talk)
    let (model, end) = try await shown(id, talk.workspace)
    defer { end() }
    await talk.demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("no connection") { !talk.workspace.link.isLive }
    #expect(model.earlier == .offline && !model.lacksEarlier)
    #expect(rows(model) == ["|"])
    await talk.demo.daemon.turn { $0.unreachable = nil }
    try await eventually("the screen asks for it") { model.lacksEarlier }
  }

  @Test func whatWasRemovedInTheOldThreadIsGoneHere() async throws {
    let talk = try await talk()
    let id = try await newThread(talk, from: 1)
    let (model, end) = try await shown(id, talk.workspace)
    defer { end() }
    try await eventually("it is there") { model.earlier == .shown }
    let purge = PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: talk.said.prefix(2).map(\.id), seqs: [],
      proof: Proof(keyId: "k", sig: "s"))
    await talk.demo.daemon.append(.purgeApplied(purge), in: nil)
    try await eventually("it says so") { model.earlier == .gone }
    #expect(rows(model) == ["|"] && !model.lacksEarlier)
  }

  @Test func aThreadThatBeganByItselfHasNoLine() async throws {
    let talk = try await talk()
    let (model, end) = try await shown(talk.old, talk.workspace)
    defer { end() }
    try await eventually("it is there") { rows(model).count == 4 }
    #expect(model.earlier == nil && !rows(model).contains("|"))
  }

  // MARK: The line

  private static let states: [ThreadModel.Earlier] = [
    .shown, .coming, .offline, .failed, .gone,
  ]

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  @Test(arguments: Self.sizes) func theLineBesideItsPicture(size: DynamicTypeSize) {
    let page = VStack(alignment: .leading, spacing: Space.xl) {
      ForEach(Array(Self.states.enumerated()), id: \.offset) { _, state in
        if state == .shown { BotWords(text: "The flight and the room are booked.") }
        GoesOnLine(earlier: state) {}
        if state == .shown { BotWords(text: "Four days in June, then. I will look.") }
      }
    }
    let problems = LookPicture.check(
      page.padding(Space.l), "goes-on-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  #if os(macOS)
    @Test func eachStateIsReadAloud() {
      for (state, words) in zip(
        Self.states,
        [
          "New thread from here", "Getting what was said before",
          "shows when there is a connection", "could not be loaded", "It was removed",
        ])
      {
        let heard = Heard(GoesOnLine(earlier: state) {}).words
        #expect(heard.contains { $0.contains(words) }, "\(heard)")
        #expect(heard.contains { $0.contains("Try again") } == (state == .failed))
      }
    }
  #endif
}

import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore

@testable import XinuSync

/// Words that the owner gives to a bot through Siri, a shortcut or the action button, while nobody looks at the app.
@MainActor @Suite(.closesFirst) struct AskingTests {
  let daemon = FakeDaemon()
  let folder = Opened.folder()
  private let words: [MessageBlock] = [
    .text(TextBlock(text: "When does the train go?", inputKind: .spoken))
  ]

  /// A phone that has seen its talks once and is closed now, as one in a pocket.
  private func closed(
    _ clock: any Clock<Duration> = StoppedClock(), talks: Bool = true
  ) async throws -> Device {
    await daemon.turn {
      $0.bots = [
        BotRecord(
          slug: "sage", name: "Sage", state: .active, primary: true, spaces: ["personal"]),
        BotRecord(slug: "old", name: "Old", state: .archived, primary: false, spaces: []),
      ]
    }
    if talks { await daemon.add(thread: plainThread()) }
    let before = try await Device(
      daemon, id: "dev_1", mirror: FolderVault(folder: folder), clock: clock)
    let workspace = try await before.open()
    try await eventually("it has read all") {
      let roster = try await workspace.store.rosterNow()
      return roster?.isRead == true && roster?.threads.count == (talks ? 1 : 0)
    }
    await before.client.take(.locked)
    return before.relaunched()
  }

  private func answers(_ text: String) async {
    await daemon.turn {
      $0.script = { daemon, message, run in
        await daemon.run(run, .running, in: message.threadId)
        var said = await botMessage(text, daemon, in: message.threadId)
        said.runId = run
        await daemon.add(message: said)
        await daemon.run(run, .succeeded, in: message.threadId)
      }
    }
  }

  @Test func theAnswerComesBackAndNoFaceIsAsked() async throws {
    let phone = try await closed()
    await answers("At **nine**.")
    #expect(try await phone.client.ask(words) == .said("At **nine**.", in: thread))
    #expect(await daemon.messages.first?.blocks == words)
    #expect(phone.session.questions.withLock { $0 } == 0)
    guard case .starting = phone.client.phase else {
      Issue.record("the app opened by itself")
      return
    }
  }

  @Test func aPhoneWithoutAMacSaysSo() async throws {
    let phone = Phone([], folder: folder)
    #expect(try await phone.client.ask(words) == .unpaired)
    #expect(await phone.client.bots().isEmpty)
  }

  /// Said on a train, then the app is ended. The words go once, when the Mac is there again.
  @Test func withoutAConnectionTheWordsWaitAndGoOnce() async throws {
    let phone = try await closed(QuickClock())
    await daemon.turn { $0.unreachable = .hostSilent }
    #expect(try await phone.client.ask(words, within: .milliseconds(300)) == .waits(thread))
    #expect(await daemon.messages.isEmpty)

    await daemon.turn { $0.unreachable = nil }
    let later = try await phone.relaunched().open()
    try await eventually("they arrive") { await daemon.messages.count == 1 }
    try await eventually("nothing waits") { try await later.store.outbox().isEmpty }
    #expect(await daemon.messages.map(\.blocks) == [words])
    await later.close()
  }

  /// Asks, and lets the time for an answer pass once the Mac has the words.
  private func askInVain(_ phone: Device, _ clock: StoppedClock) async throws -> Asked {
    let asked = Task { try await phone.client.ask(words) }
    try await eventually("the Mac has them") { clock.ended.contains(Workspace.askReach) }
    clock.passes(Client.askLimit)
    return try await asked.value
  }

  @Test func aSlowBotGoesOnWithoutTheOneWhoAsked() async throws {
    let clock = StoppedClock()
    let phone = try await closed(clock)
    await daemon.turn {
      $0.script = { daemon, message, run in
        await daemon.run(run, .running, in: message.threadId)
        var said = await botMessage("Let me look.", daemon)
        said.runId = run
        await daemon.add(message: said)
      }
    }
    #expect(try await askInVain(phone, clock) == .going(thread))
    #expect(await daemon.messages.first?.blocks == words)
  }

  @Test(arguments: [Needs.approval, .question, .signIn, .draftReview])
  func whatNeedsTheOwnerOpensTheAppAndSendsNoAnswer(_ needs: Needs) async throws {
    let phone = try await closed()
    await daemon.turn {
      $0.script = { daemon, message, run in
        var card = await waitingCard(daemon)
        card.runId = run
        await daemon.add(card: card)
        await daemon.run(run, .needsOwner, needs: needs, in: message.threadId)
      }
    }
    let asked = try await phone.client.ask(words)
    let card = try #require(await daemon.cards.first?.id)
    #expect(asked == .needsOwner(.card(card, in: thread)))
    #expect(await daemon.cards.first?.state == .open)
    #expect(await daemon.seen.allSatisfy { !$0.path.contains("/decision") })
  }

  /// A helper ends such a wait, and not the owner.
  @Test func aWaitForAHelperIsNoWaitForTheOwner() async throws {
    let clock = StoppedClock()
    let phone = try await closed(clock)
    await daemon.turn {
      $0.script = { daemon, message, run in
        await daemon.run(run, .needsOwner, needs: .child, in: message.threadId)
      }
    }
    #expect(try await askInVain(phone, clock) == .going(thread))
  }

  @Test func theFirstTalkBeginsOnlyWithTheMac() async throws {
    let phone = try await closed(talks: false)
    await answers("Hello.")
    await daemon.turn { $0.unreachable = .hostSilent }
    #expect(try await phone.client.capture("Milk", within: .zero) == nil)
    await daemon.turn { $0.unreachable = nil }
    let asked = try await phone.client.ask(words, of: "sage")
    guard case .said("Hello.", _) = asked else {
      Issue.record("no answer in the new talk, but \(asked)")
      return
    }
    #expect(await daemon.threads.map(\.space) == ["personal"])
    #expect(try await phone.client.ask(words, of: "old") == .noBot)
    #expect(await phone.client.bots().map(\.slug) == ["sage"])
  }

  /// Quick capture: the words stand in the field under what was there, and only a tap sends them.
  @Test func capturedWordsWaitInTheField() async throws {
    let phone = try await closed()
    #expect(try await phone.client.capture("Milk") == .thread(thread))
    #expect(try await phone.client.capture("Bread") == .thread(thread))
    let workspace = try await phone.relaunched().open()
    #expect(try await workspace.store.composer(thread).text.text == "Milk\nBread")
    #expect(await daemon.messages.isEmpty)
    await workspace.close()
  }

  /// The owner opens the app while the bot is still at it. They do not wait for the end of the question.
  @Test func openingTheAppEndsTheWait() async throws {
    let phone = try await closed()
    await daemon.turn {
      $0.script = { daemon, message, run in
        await daemon.run(run, .running, in: message.threadId)
      }
    }
    let asked = Task { try await phone.client.ask(words, within: .seconds(60)) }
    try await eventually("it is asked") { await daemon.messages.count == 1 }
    let workspace = try await phone.open()
    #expect(try await asked.value == .going(thread))
    #expect(try await workspace.texts() == ["When does the train go?"])
    await workspace.close()
  }
}

/// A question to the owner. The kind does not matter here.
func waitingCard(_ daemon: FakeDaemon) async -> CardRecord {
  CardRecord(
    id: await daemon.id("crd"), threadId: thread, state: .open, createdBy: .engine,
    body: .question(QuestionCard(prompt: "Shall I?", allowFreeText: true)))
}

extension Store {
  func rosterNow() async throws -> RosterContent? {
    for await content in observeRoster() { return content }
    return nil
  }
}

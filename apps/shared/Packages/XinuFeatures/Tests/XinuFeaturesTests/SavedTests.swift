import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// What went from a message to the vault: its chip, and the taps on it.
@MainActor @Suite struct SavedTests {
  private let chip = VaultChip(
    item: "itm_1", kind: .card, title: "Visa", hint: VaultHint(ending: "1111"))
  private let number = "4111 1111 1111 1111"

  private func block(_ text: String, _ ranges: [TextSpan]) -> TextBlock {
    TextBlock(text: text, ranges: ranges)
  }

  /// The places are units of UTF-16, so an emoji before the chip takes two of them.
  @Test func aMessageIsTakenApartAtItsChips() {
    let standIn = "[vault: Visa ending 1111]"
    let text = "🙂 My card is \(standIn), and the old one [vault: removed]."
    let start = ("🙂 My card is " as NSString).length
    let old = (text as NSString).range(of: "[vault: removed]")
    let pieces = OwnerPiece.pieces(
      block(
        text,
        [
          TextSpan(
            start: old.location, end: old.location + old.length, kind: .vault),
          TextSpan(
            start: start, end: start + standIn.utf16.count, kind: .vault, item: chip.item),
        ]), [chip])
    #expect(
      pieces == [
        .words("🙂 My card is"), .saved(chip), .words("and the old one"), .gone(""),
      ])
    #expect(chip.name == "Visa ending 1111")
  }

  @Test func whatTheOwnerPutBackAndWrongPlacesAreWords() {
    let words = "The code is 2468"
    #expect(
      OwnerPiece.pieces(
        block(
          words,
          [
            TextSpan(start: 12, end: 16, kind: .keptPlain),
            TextSpan(start: 9, end: 400, kind: .vault, item: "itm_1"),
            TextSpan(start: 5, end: 2, kind: .vault, item: "itm_1"),
          ]), [chip]) == [.words(words)])
  }

  /// The card of an answered question has only the places and what stands there, and no list of chips.
  @Test func anAnswerToAQuestionHasItsChipsToo() {
    let (visa, gone) = ("[vault: Visa ending 1111]", "[vault: removed]")
    let answer = "It is \(visa) and \(gone)"
    func place(_ words: String, _ item: ItemId) -> TextSpan {
      let at = (answer as NSString).range(of: words)
      return TextSpan(start: at.location, end: at.location + at.length, kind: .vault, item: item)
    }
    let pieces = OwnerPiece.pieces(
      ofAnswer: answer,
      [
        place(visa, "itm_1"), place(gone, "itm_2"),
        TextSpan(start: 4, end: 900, kind: .vault, item: "itm_3"),
      ])
    let named = VaultChip(
      item: "itm_1", kind: .unknown("saved"), title: "Visa ending 1111", hint: VaultHint())
    #expect(pieces == [.words("It is"), .saved(named), .words("and"), .gone("")])
  }

  private func talk() async throws -> (demo: Demo, workspace: Workspace, id: ThreadId) {
    let (demo, workspace) = try await open()
    let id = try #require(await demo.daemon.threads.first?.id)
    return (demo, workspace, id)
  }

  private func text(_ id: MessageId, _ workspace: Workspace, _ thread: ThreadId) async throws
    -> String?
  {
    try await workspace.store.thread(thread).messages.first { $0.id == id }
      .map { MarkedText.words(of: $0.blocks) }
  }

  @Test func undoShowsTheWordsAgain() async throws {
    let (demo, workspace, id) = try await talk()
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let said = "My card is \(number)"
    let message = await demo.daemon.say(said, hiding: number, as: chip, in: id)
    try await eventually("the chip") {
      try await text(message, workspace, id) == "My card is [vault: Visa ending 1111]"
    }
    await stage.perform(VaultAct.undo(chip.item, in: message), card: nil)
    #expect(stage.problem == nil)
    try await eventually("the words") { try await text(message, workspace, id) == said }
    try await eventually("no chip") {
      try await workspace.store.thread(id).messages.first { $0.id == message }?.chips?.isEmpty
        != false
    }
  }

  /// The end of a password was in doubt. One tap says which reading holds, and another one takes that back.
  @Test func theOwnerSaysWhereAPasswordEnds() async throws {
    let (demo, workspace, id) = try await talk()
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let doubtful = VaultChip(
      item: "itm_3", kind: .login, title: "Hulu", hint: VaultHint(doubtful: true, edge: .sign))
    #expect(doubtful.isToCheck)
    let message = await demo.daemon.say(
      "It is not-a-password.", hiding: "not-a-password.", as: doubtful, in: id)
    for reads in [VaultHint.Reads.longer, .shorter] {
      await stage.perform(VaultAct.read(doubtful.item, as: reads, in: message), card: nil)
      #expect(stage.problem == nil)
      try await eventually("the choice") {
        let after = try await workspace.store.thread(id).messages.first { $0.id == message }
        let chip = after?.chips?.first
        return chip?.hint.reads == reads && chip?.isToCheck == false
      }
    }
    #expect(try await text(message, workspace, id) == "It is [vault: Hulu]")
  }

  /// The chip leads to the page of its item, where Face ID shows both readings.
  @Test func theChipLeadsToItsItem() {
    #expect(Catalog(registrations).hasSurface(VaultItemSurface.id))
    guard case .open(let surface, let parameters) = VaultItemSurface.open("itm_3") else {
      Issue.record("it opens nothing")
      return
    }
    #expect(surface == VaultItemSurface.id && parameters == ["id": "itm_3"])
    #expect(VaultWords.field("longer") != VaultWords.field("password"))
  }

  /// After ten minutes only the Mac knows how to go on, so its own sentence is shown.
  @Test func undoAfterTenMinutesSaysWhatToDo() async throws {
    let (demo, workspace, id) = try await talk()
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let message = await demo.daemon.say(
      "It is \(number)", hiding: number, as: chip, in: id, at: Date(timeIntervalSinceNow: -660))
    await stage.perform(VaultAct.undo(chip.item, in: message), card: nil)
    #expect(stage.problem == FakeDaemon.undoIsOver)
  }

  @Test func whatIsNotKeptLeavesOnlyAMark() async throws {
    let (demo, workspace, id) = try await talk()
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let message = await demo.daemon.say("It is \(number)", hiding: number, as: chip, in: id)
    await stage.perform(VaultAct.forget(chip.item), card: nil)
    #expect(stage.problem == nil)
    try await eventually("a mark") {
      try await text(message, workspace, id) == "It is [vault: removed]"
    }
    let after = try await workspace.store.thread(id).messages.first { $0.id == message }
    guard case .text(let block)? = after?.blocks.first else {
      Issue.record("no text")
      return
    }
    #expect(OwnerPiece.pieces(block, after?.chips ?? []) == [.words("It is"), .gone("")])
  }

  @Test func aWholeMessageIsSaved() async throws {
    let (demo, workspace, id) = try await talk()
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    try await workspace.send([.text(TextBlock(text: "the blue pot", inputKind: .typed))], in: id)
    var sent: MessageId?
    try await eventually("sent") {
      // The bot may have answered already.
      sent = await demo.daemon.messages.last { MarkedText.words(of: $0.blocks) == "the blue pot" }?
        .id
      return sent != nil
    }
    let message = try #require(sent)
    await stage.perform(VaultAct.save(message), card: nil)
    #expect(stage.problem == nil)
    try await eventually("the chip") {
      let after = try await workspace.store.thread(id).messages.first { $0.id == message }
      guard case .text(let block)? = after?.blocks.first else { return false }
      return OwnerPiece.pieces(block, after?.chips ?? []).map(\.isChip) == [true]
    }
  }

  /// The line about a file has a way back for each thing, and is done with the last one.
  @Test func theLineAboutAFileHasAWayBackForEach() async throws {
    let (demo, workspace, id) = try await talk()
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let other = VaultChip(item: "itm_2", kind: .wifi, title: "Wi-Fi", hint: VaultHint())
    await demo.daemon.keep(number, as: chip)
    await demo.daemon.keep("not-a-real-password", as: other)
    var samples = Samples()
    samples.thread = id
    let card = samples.card(
      .notice(
        NoticeCard(
          code: "vault_moved", text: "I moved 2 things from Poppy’s notes to the vault.",
          actions: [.ack], chips: [chip, other])), id: "crd_v")
    await demo.daemon.add(card: card)
    for (item, left) in [(chip.item, 1), (other.item, 0)] {
      await stage.perform(VaultAct.undo(item, on: "crd_v"), card: card)
      #expect(stage.problem == nil)
      try await eventually("one less") {
        guard case .notice(let notice)? = try await workspace.store.card("crd_v")?.body else {
          return false
        }
        return notice.chips?.count == left
      }
    }
    #expect(await demo.daemon.cards.first { $0.id == "crd_v" }?.state == .resolved)
  }
}

extension OwnerPiece {
  fileprivate var isChip: Bool { if case .saved = self { true } else { false } }
}

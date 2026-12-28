import Foundation
import Look
import SwiftUI
import Testing
import XinuCards
import XinuCardsTesting
import XinuProtocol

@testable import XinuFeatures

/// "Save in Notes" hands the words of a bot to the share sheet (R-640). It sends nothing and keeps no record.
@Suite struct SaveInNotesTests {
  private func message(
    _ role: MessageRecord.Role, _ blocks: [MessageBlock], guest: String? = nil
  ) -> MessageRecord {
    MessageRecord(
      id: "msg_one", threadId: "thr_here", role: role, source: .bot, blocks: blocks,
      origin: .agent, guest: guest, createdAt: 1)
  }
  private func isOffered(_ message: MessageRecord, earlier: Bool = false) -> Bool {
    MessageOffer.on(message, isEarlier: earlier).contains(.notes)
  }
  private let words: [MessageBlock] = [.text(TextBlock(text: "A tent and a stove."))]

  @Test func onlyWordsOfABotAreOffered() {
    #expect(isOffered(message(.bot, words)))
    // It changes nothing in the talk, so it is there for what was said before as well.
    #expect(isOffered(message(.bot, words), earlier: true))
    #expect(isOffered(message(.peer, words, guest: "poppy")))
    #expect(!isOffered(message(.peer, words)))
    #expect(!isOffered(message(.owner, words)))
    #expect(!isOffered(message(.system, words)))
  }

  @Test(arguments: [[], [MessageBlock.text(TextBlock(text: " \n"))]])
  func aMessageWithoutWordsHasNothingToSave(_ blocks: [MessageBlock]) {
    #expect(!isOffered(message(.bot, blocks)))
  }

  /// A text that a bot hands over for Notes keeps that mark on its card, and any other text has none.
  @Test func aTextForNotesSaysSoOnItsCard() throws {
    func card(_ body: String) throws -> TextCard {
      try JSONDecoder().decode(TextCard.self, from: Data(body.utf8))
    }
    #expect(try card(#"{"markdown":"A tent","saveIn":"notes"}"#).saveIn == .notes)
    #expect(try card(#"{"markdown":"A tent"}"#).saveIn == nil)
    #expect(try card(#"{"markdown":"A tent","saveIn":"elsewhere"}"#).saveIn != .notes)
  }

  @MainActor @Test func theShareSheetGetsTheWholeCardEvenWhenTheRowIsShortened() throws {
    let words = "  # Packing\n\n" + Samples.manyParts + "\n"
    let card = Samples().card(.text(TextCard(markdown: words, saveIn: .notes)))
    #expect(try TextModule.model(card).wordsForNotes == words)
    #expect(try TextModule.model(Samples().card(Samples.text(words))).wordsForNotes == nil)
  }

  @Test func theOtherOffersStayAsTheyWere() {
    func others(_ message: MessageRecord) -> [MessageOffer] {
      MessageOffer.on(message, isEarlier: false).filter { $0 != .notes }
    }
    #expect(others(message(.bot, words)) == [.copy, .quote, .goOn, .forget])
    #expect(others(message(.owner, words)) == [.copy, .goOn, .save, .forget])
    #expect(others(message(.system, words)) == [.copy])
  }

  // MARK: What is drawn

  #if os(macOS)
    private static let saves = "Save in Notes"

    @MainActor private func isHeard(_ view: some View) -> Bool {
      Heard(view).words.contains { $0.contains(Self.saves) }
    }

    @MainActor private func menu(_ message: MessageRecord) -> some View {
      let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
      return VStack { MessageMenu(message: message, stage: stage, quote: { _ in }) }
    }

    @MainActor @Test func theMenuOfAMessageOfABotHasIt() async throws {
      let ofBot = Heard(menu(message(.bot, words)))
      try await eventually("Save in Notes is in the menu: \(ofBot.all)") {
        ofBot.words.contains { $0.contains(Self.saves) }
      }
      // The other acts are heard, so what is missing is not there.
      let ofOwner = Heard(menu(message(.owner, words)))
      try await eventually("the menu of the owner's words is read") {
        ofOwner.words.contains { $0.contains("Copy") }
      }
      #expect(!ofOwner.words.contains { $0.contains(Self.saves) }, "\(ofOwner.all)")
    }

    @MainActor @Test func aTextCardHasItInItsMenuAndOnItsPage() async throws {
      let samples = Samples()
      let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
      func page(_ words: String) -> Heard {
        Heard(
          CardFrame(
            card: samples.card(Samples.text(words)), status: CardStatus(state: .open),
            bot: BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato), stage: stage,
            fullScreen: true))
      }
      let opened = page("A tent and a stove.")
      try await eventually("Save in Notes is on the page: \(opened.all)") {
        opened.words.contains { $0.contains(Self.saves) }
      }
      let empty = page(" \n")
      try await eventually("the empty card is read") {
        empty.words.contains { $0.contains("Nothing in it") }
      }
      #expect(!empty.words.contains { $0.contains(Self.saves) }, "\(empty.all)")
      #expect(isHeard(VStack { TextModule.menu(TextCard(markdown: "A tent and a stove.")) }))
    }
  #endif
}

import Testing
import XinuCards
import XinuProtocol

@testable import XinuFeatures

/// What the owner can say about a draft, and what becomes of their words when the bot changes it meanwhile.
@MainActor @Suite struct DraftTests {
  private let samples = Samples()

  private func draft(_ text: String = Samples.draftText, rev: Int = 3) -> DraftCard {
    guard case .draft(let body) = Samples.draft(text, rev: rev) else {
      preconditionFailure("no draft")
    }
    return body
  }
  private func model(_ body: DraftCard) throws -> DraftModule.Model {
    try DraftModule.model(samples.card(.draft(body)))
  }

  @Test func aGuessedReaderIsCorrectedWithOneTap() throws {
    var body = draft()
    #expect(try model(body).reader == nil)
    body.audience = DraftAudience(
      handle: "mara@pension-alder.example", entity: "ent_1", name: "Mara Lind", taken: "logistics",
      choices: ["logistics", "close_friend"])
    let reader = try #require(try model(body).reader)
    #expect(reader.who == "Mara Lind")
    #expect(reader.kinds.map(\.isTaken) == [true, false])
    #expect(reader.kinds.map(\.title).allSatisfy { !$0.contains("_") })
    #expect(
      reader.answer("close_friend", for: .person)
        == CardAnswerBody(
          action: "audience",
          [
            "audience": .string("close_friend"), "scope": .string("person"),
            "entity": .string("ent_1"),
          ]))
    #expect(
      reader.answer("close_friend", for: .thread)
        == CardAnswerBody(
          action: "audience", ["audience": .string("close_friend"), "scope": .string("thread")]))
    // Nobody has a row for this one yet, so the address names them.
    body.audience?.entity = nil
    body.audience?.name = nil
    let unknown = try #require(try model(body).reader)
    #expect(unknown.who == "mara@pension-alder.example")
    #expect(
      unknown.answer("logistics", for: .person)
        == CardAnswerBody(
          action: "audience",
          [
            "audience": .string("logistics"), "scope": .string("person"),
            "handle": .string("mara@pension-alder.example"),
          ]))
    body.state = .discarded
    #expect(try model(body).reader == nil)
  }

  @Test func onlyTheOwnerJoinsTwoAddresses() throws {
    var body = draft()
    #expect(try model(body).twin == nil)
    body.samePerson = SamePerson(
      handle: "mara@post.example", entity: "ent_1", name: "Mara Lind", known: "mara@lind.example")
    let twin = try #require(try model(body).twin)
    #expect(
      twin.question == "Is mara@post.example the same person as Mara Lind, mara@lind.example?")
    #expect(
      twin.answer
        == CardAnswerBody(
          action: "join",
          ["handle": .string("mara@post.example"), "entity": .string("ent_1")]))
    #expect(
      twin.apart
        == CardAnswerBody(
          action: "apart",
          ["handle": .string("mara@post.example"), "entity": .string("ent_1")]))
    body.samePerson?.known = ""
    #expect(try model(body).twin?.question == "Is mara@post.example the Mara Lind you know?")
  }

  /// The question about two addresses stands on the card once.
  @Test func aQuestionIsNoNoteAsWell() {
    var body = draft()
    body.flags = [.firstContact, .samePerson]
    #expect(DraftNotes.flags(body) == [.firstContact, .samePerson])
    body.samePerson = SamePerson(
      handle: "mara@post.example", entity: "ent_1", name: "Mara Lind", known: "")
    #expect(DraftNotes.flags(body) == [.firstContact])
  }

  @Test func theWordsOfTheDaemonStandBeforeTheGeneralOnes() {
    var body = draft()
    body.flags = [.claimOpen, .otherLanguage]
    body.notes = [DraftNote(flag: .claimOpen, text: "Not known: the time")]
    #expect(DraftNotes.note(.claimOpen, in: body) == "Not known: the time")
    #expect(DraftNotes.note(.otherLanguage, in: body) == nil)
    #expect(DraftNotes.words(.otherLanguage) == "I cannot check the style in this language")
    #expect(DraftNotes.words(NoGrant.language) != DraftNotes.words(NoGrant.unknown("x")))
  }

  @Test func whatTheOwnerTypesOutlivesARewrite() {
    var typing = DraftTyping(draft("Friday works.", rev: 3))
    typing.meet(draft("Friday works for us.", rev: 4))
    // Nothing was typed yet, so the editor shows the new words.
    #expect(typing.now.text == "Friday works for us.")
    #expect(!typing.isBehind)

    typing.now.text = "Friday is fine, at noon?"
    typing.meet(draft("Friday works for us. Is noon good?", rev: 5))
    #expect(typing.now.text == "Friday is fine, at noon?")
    #expect(typing.isBehind)
    // What they left alone goes on following the card.
    var other = draft("Friday works for us. Is noon good?", rev: 6)
    other.withSignature = false
    typing.meet(other)
    #expect(typing.now.text == "Friday is fine, at noon?")
    #expect(!typing.now.withSignature)
    #expect(typing.isBehind)

    // Their own words come back with the next revision, once they are saved.
    var saved = other
    saved.text = typing.now.text
    saved.rev = 7
    typing.meet(saved)
    #expect(!typing.isBehind)
    #expect(typing.now == typing.card)
  }

  @Test func aNewRevisionWithTheSameWordsIsNoConflict() {
    var typing = DraftTyping(draft("Friday works.", rev: 3))
    typing.now.text = "Friday is fine."
    typing.meet(draft("Friday works.", rev: 4))
    #expect(typing.now.text == "Friday is fine.")
    #expect(!typing.isBehind)
  }
}

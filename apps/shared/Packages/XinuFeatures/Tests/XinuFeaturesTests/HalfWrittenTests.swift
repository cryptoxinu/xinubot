import Look
import Testing
import XinuCardsTesting
import XinuProtocol

@testable import XinuCards
@testable import XinuFeatures

/// Words that nobody has sent yet are on the card when it is shown again, after a lock or an end of the app.
@MainActor @Suite struct HalfWrittenTests {
  private let host = HarnessHost()
  private let card = Samples().card(
    .question(QuestionCard(prompt: "When does it suit you?", allowFreeText: true)))

  /// As after each start of the app: what stood on the screen before is gone.
  private func context() -> CardContext {
    CardContext(
      card: card, status: CardStatus(state: .open),
      bot: BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato),
      stage: Stage(host: host, catalog: Catalog(registrations)))
  }

  @Test func anAnswerGoesOnWhereItStopped() async throws {
    let context = context()
    let first = OwnAnswer.of(context)
    #expect(first === OwnAnswer.of(context), "the talk and the full screen have the same words")
    await first.read()
    for words in ["A", "At", "At ni"] { first.words = words }
    try await eventually("kept") { host.halfWritten[card.id] == ["text": .string("At ni")] }
    #expect(host.writes < 3, "only the newest is written after one that is on its way")

    let second = OwnAnswer(self.context())
    await second.read()
    #expect(second.words == "At ni")
    second.words = ""
    try await eventually("nothing is begun") { host.halfWritten[card.id] == nil }
  }

  @Test func whatIsTypedMeanwhileStays() async throws {
    host.halfWritten[card.id] = ["text": .string("At ni")]
    let answer = OwnAnswer(context())
    answer.words = "No"
    // What is written goes out by itself, so it is given its turn first.
    for _ in 0..<10 { await Task.yield() }
    #expect(host.writes == 0, "an empty or new field takes nothing away before it was read")
    await answer.read()
    #expect(answer.words == "No")
    try await eventually("kept") { host.halfWritten[card.id] == ["text": .string("No")] }
  }

  // MARK: A draft

  private func draft(_ text: String, rev: Int) throws -> DraftCard {
    guard case .draft(let body) = Samples.draft(text, rev: rev) else { throw CancellationError() }
    return body
  }

  @Test func aDraftGoesOnWhereItStopped() throws {
    var first = DraftTyping(try draft("Friday works.", rev: 3))
    #expect(first.kept == nil)
    first.now.text = "Friday is fine, at noon?"
    let kept = try #require(first.kept)

    var same = DraftTyping(try draft("Friday works.", rev: 3))
    same.goOn(from: kept)
    #expect(same == first)

    // The bot has changed it while the app was closed: the owner's words stay, and it is said.
    var other = try draft("Friday works for us.", rev: 4)
    other.withSignature.toggle()
    var changed = DraftTyping(other)
    changed.goOn(from: kept)
    #expect(changed.now.text == "Friday is fine, at noon?" && changed.isBehind)
    #expect(changed.now.withSignature == other.withSignature)

    // It was saved before the app closed.
    var saved = DraftTyping(try draft("Friday is fine, at noon?", rev: 4))
    saved.goOn(from: kept)
    #expect(!saved.isBehind && saved.kept == nil)

    // What was typed before the store had answered is newer.
    var typed = DraftTyping(try draft("Friday works.", rev: 3))
    typed.now.text = "No."
    typed.goOn(from: kept)
    #expect(typed.now.text == "No.")
  }

  /// The switch is sent at once, so there is nothing to keep of it.
  @Test func theSwitchAloneIsNothingBegun() throws {
    var typing = DraftTyping(try draft("Friday works.", rev: 3))
    typing.now.withSignature.toggle()
    #expect(typing.kept == nil)
  }
}

import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures
@testable import XinuSync

/// One call to a business: read whole, signed once, and one dialling for it (R-643).
@MainActor @Suite struct CallTests {
  private let samples = Samples()

  private func model(_ body: CardRecord.Body) async throws -> (demo: Demo, model: SigningModel) {
    let (demo, workspace) = try await open(.empty)
    let card = samples.card(body)
    await demo.daemon.add(card: card)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    let model = SigningModel(
      SigningItem(request: .call(try verify(call: card)), card: card), workspace: workspace
    ) {}
    await model.load()
    return (demo, model)
  }

  private func ids(_ body: CardRecord.Body, by creator: CardFields.CreatedBy = .engine) -> [String]
  {
    Catalog(registrations).actions(samples.card(body, by: creator), CardStatus()).map(\.id)
  }

  @Test func oneFaceSignsTheSheetThatWasRead() async throws {
    let (demo, model) = try await model(samples.callToSign())
    #expect(!model.canSign, "it was not read yet")
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil && model.isDone)
    #expect(demo.vault.state.withLock { $0.prompts } == ["Call Harbour Kitchen once"])
    let path = "/calls/\(Samples.callId)/sign"
    let sent = try await demo.daemon.seen.filter { $0.path == path }
    #expect(sent.count == 1)
    let data = try #require(sent.first).body
    let signed = try JSONDecoder().decode(SignedOperation.self, from: data).authority
    guard case .owner(.call(let body)) = try parseSignedBody(signed.body, expected: [.call]) else {
      return #expect(Bool(false), "another kind was signed")
    }
    #expect(body.sheet == samples.callSheet())
  }

  @Test func anotherSheetIsReadAgainAndAForgedOneIsRefused() async throws {
    let (demo, model) = try await model(samples.callToSign())
    let task = Task { await model.run() }
    defer { task.cancel() }
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    let id = try #require(model.item.card?.id)
    let dearer = samples.callToSign { $0.mostMicro = 9_000_000 }
    await demo.daemon.update(id) { $0.body = dearer }
    try await eventually("the new price is shown") {
      if case .call(let call) = model.content { call.sheet.mostMicro == 9_000_000 } else { false }
    }
    #expect(!model.canSign, "nobody has read this")
    let forged = samples.calls[3]
    await demo.daemon.update(id) { $0.body = forged }
    try await eventually("refused") { if case .refused = model.content { true } else { false } }
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
  }

  @Test func aSheetWhoseTimeIsOverIsNotSigned() async throws {
    let (_, model) = try await model(samples.callToSign { $0.until = samples.at(minutes: -1) })
    model.end(of: model.reading, isVisible: true)
    #expect(!model.canSign)
  }

  @Test func aPageThatLooksLikeAnotherStopsTheSheet() async throws {
    let (_, model) = try await model(
      samples.callToSign { $0.facts.page = "https://xn--pple-43d.example/contact" })
    #expect(model.isStopped)
    model.end(of: model.reading, isVisible: true)
    #expect(!model.canSign)
  }

  @Test func theCardOffersWhatItsStepAllows() {
    #expect(ids(samples.callToSign()) == ["review", "other_number", "close"])
    #expect(ids(samples.calls[3]) == ["other_number", "close"], "it does not hold what it says")
    #expect(ids(samples.call(.number)) == ["enter", "close"])
    #expect(ids(samples.call(.code)) == ["enter", "close"])
    #expect(ids(samples.call(.checking)) == ["follow", "hang_up"])
    #expect(ids(samples.call(.calling)) == ["follow", "hang_up"])
    #expect(ids(samples.callThatWent) == ["read", "never", "done"])
    #expect(ids(samples.callToOwner()) == ["done"], "nobody has called that number")
    #expect(ids(samples.call(.over)) == ["never", "done"])
    #expect(ids(samples.call(.over) { $0.again = true }) == ["again", "never", "done"])
    #expect(ids(samples.call(.over) { $0.stopped = true }) == ["done"])
    #expect(ids(samples.call(.unknown("new"))).isEmpty)
    #expect(ids(samples.callToSign(), by: .bot).isEmpty)
  }

  @Test func anAnswerIsWrittenAsTheMacReadsIt() {
    #expect(
      CallAnswer.number(CallNumber(name: "Mara Quill", number: "312 555 0199")).json
        == .object([
          "kind": .string("number"), "name": .string("Mara Quill"),
          "number": .string("312 555 0199"),
        ]))
    let plain: [(CallAnswer, String)] = [
      (.otherNumber(CallOtherNumber()), "other_number"), (.again(CallAgain()), "again"),
      (.hangUp(CallHangUp()), "hang_up"), (.never(CallNever()), "never"),
      (.close(CallClose()), "close"), (.take(CallTake()), "take"),
      (.handBack(CallHandBack()), "hand_back"),
    ]
    for (answer, kind) in plain { #expect(answer.json == .object(["kind": .string(kind)])) }
  }

  /// The two sheets that hold until the owner ends them say all of it, and what the service wants stands there once.
  @Test func theSheetsOfTheLineAndOfAnsweringAreWhole() {
    let line = OwnerBody.phoneLine(
      OwnerPhoneLine(expiresAt: 0, epoch: 0, deviceId: "", nonce: "", sheet: Samples.phoneLine))
    let said = OwnerWords.fields(line).map(\.value)
    #expect(said.contains(Samples.phoneLine.opening))
    #expect(said.contains(CallWords.number(Samples.phoneLine.number)))
    #expect(OwnerWords.warning(line, now: .now) == Samples.phoneLine.rules)
    let answers = OwnerBody.answering(
      OwnerAnswering(expiresAt: 0, epoch: 0, deviceId: "", nonce: "", sheet: Samples.answering))
    let words = OwnerWords.fields(answers).map(\.value)
    #expect(words.contains(Samples.answering.greeting))
    #expect(words.contains { $0.contains("09:00 to 17:00") && $0.contains("Europe/Lisbon") })
    #expect(OwnerWords.warning(answers, now: .now) == nil)
    // What lets a bot speak for them from then on is never signed with the look that opened the app.
    #expect(line.needsNewLook && answers.needsNewLook)
  }

  /// A price on a sheet is never less than what the sheet allows.
  @Test func thePriceIsRoundedUp() {
    #expect(CallWords.money(1_230_001) == CallWords.money(1_240_000))
    #expect(CallWords.money(1_230_000) != CallWords.money(1_240_000))
    #expect(CallWords.lookUps(CallLookUps(count: 0, micro: 0)) == nil)
  }

  /// Nobody may read that a call took place, or that it did not, where the Mac cannot say it.
  @Test func whatNobodyKnowsIsSaidSo() {
    let words = "Nobody can say whether this call took place"
    #expect(CallWords.over(.unknown("unknown")) == words)
    #expect(CallWords.over(.unknown("new")) == words && CallWords.over(nil) == words)
    #expect(Set(CallOutcome.known.map(CallWords.over)).count == CallOutcome.known.count)
  }
}

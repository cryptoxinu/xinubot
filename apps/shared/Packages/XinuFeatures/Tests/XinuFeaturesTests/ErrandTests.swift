import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuSync
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures

/// A form that a bot fills in: read line by line, signed once, and nothing in it but what was read (L46a).
@MainActor @Suite struct ErrandTests {
  private let samples = Samples()

  private func model(_ body: CardRecord.Body, _ request: SigningRequest? = nil) async throws
    -> (demo: Demo, model: SigningModel)
  {
    let (demo, workspace) = try await open(.empty)
    let card = samples.card(body)
    await demo.daemon.add(card: card)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    let model = SigningModel(
      SigningItem(request: try request ?? .errand(try verify(errand: card)), card: card),
      workspace: workspace
    ) {}
    await model.load()
    return (demo, model)
  }

  private func ids(_ body: CardRecord.Body, by creator: CardFields.CreatedBy = .engine) -> [String]
  {
    Catalog(registrations).actions(samples.card(body, by: creator), CardStatus()).map(\.id)
  }

  @Test func oneFaceSignsTheLinesThatWereRead() async throws {
    let (demo, model) = try await model(samples.errandToSign())
    #expect(!model.canSign, "it was not read yet")
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil && model.isDone)
    #expect(demo.vault.state.withLock { $0.prompts } == ["Fill in this form and send it"])
    let request = try #require(
      try await demo.daemon.seen.last { $0.path == "/mandates/confirm" }.map {
        try JSONDecoder().decode(MandateConfirmRequest.self, from: $0.body)
      })
    let digest = sha256Hex(try canonicalJson(samples.errandRecord()))
    let terms = try request.selections[0].terms.map { term -> GrantBody in
      guard case .grant(let body) = try parseSignedBody(term.body, expected: [.grant]) else {
        throw CancellationError()
      }
      return body
    }
    #expect(terms.map(\.operation) == ["fill", "operate", "submit"])
    #expect(terms.allSatisfy { $0.errand?.digest == digest && $0.coversTainted })
  }

  @Test func anotherLineIsReadAgainAndAForgedOneIsRefused() async throws {
    let (demo, model) = try await model(samples.errandToSign())
    let task = Task { await model.run() }
    defer { task.cancel() }
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    let id = try #require(model.item.card?.id)
    let other = samples.errandToSign {
      $0.rev = 2
      $0.lines[0].shown = "Lake Ferries Ltd"
    }
    await demo.daemon.update(id) { $0.body = other }
    try await eventually("the new lines are shown") {
      if case .errand(let errand) = model.content { errand.record.rev == 2 } else { false }
    }
    #expect(!model.canSign, "nobody has read these")
    let forged = samples.errands[3]
    await demo.daemon.update(id) { $0.body = forged }
    try await eventually("refused") { if case .refused = model.content { true } else { false } }
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
  }

  /// The number of a record tells a reader nothing, so its permission is signed beside the lines alone.
  @Test func thePermissionIsNotSignedWithoutItsLines() async throws {
    let offer = try verify(samples.errandOffer(samples.errandRecord()))
    let (_, model) = try await model(samples.errandToSign(), .mandate([offer]))
    guard case .refused = model.content else { return #expect(Bool(false)) }
    model.end(of: model.reading, isVisible: true)
    #expect(!model.canSign)
  }

  @Test func anAddressThatLooksLikeAnotherStopsTheSheet() async throws {
    let (_, model) = try await model(
      samples.errandToSign { $0.receives = ["https://xn--pple-43d.example"] })
    #expect(model.isStopped)
    model.end(of: model.reading, isVisible: true)
    #expect(!model.canSign)
  }

  @Test func theCardOffersWhatItsStepAllows() {
    #expect(ids(samples.errandToSign()) == ["review", "fill", "close"])
    #expect(ids(samples.errand(record: samples.errandRecord())) == ["fill", "close"])
    #expect(ids(samples.errands[3]) == ["fill", "close"], "it does not hold what it says")
    #expect(ids(samples.errand(.proposed)) == ["start", "close"])
    #expect(ids(samples.errands[4]) == ["goes_on", "sends", "close"])
    #expect(ids(samples.errand(.working)) == ["close"])
    #expect(ids(samples.errand(.handedOver)) == ["address", "close"])
    #expect(ids(samples.errand(.unconfirmed)).isEmpty)
    #expect(ids(samples.errandToSign(), by: .bot).isEmpty)
  }

  @Test func anAnswerIsWrittenAsTheMacReadsIt() {
    let edit = ErrandAnswer.edit(
      ErrandEdit(rev: 3, values: [ErrandValue(field: "f1", text: "Ferries")], submit: true))
    #expect(
      edit.json
        == .object([
          "kind": .string("edit"), "rev": .integer(3), "submit": .bool(true),
          "values": .array([.object(["field": .string("f1"), "text": .string("Ferries")])]),
        ]))
    #expect(
      ErrandAnswer.class(ErrandClass(ref: "e4", is: .goesOn)).json
        == .object(["kind": .string("class"), "ref": .string("e4"), "is": .string("goes_on")]))
  }

  @Test func theWordsSayWhatIsSigned() throws {
    let sends = try verify(errand: samples.card(samples.errandToSign()))
    #expect(sends.sends && ErrandWords.act(sends) == "Fill in and send")
    let record = samples.errandRecord { $0.releases.submit = false }
    let fills = try verify(
      errand: samples.card(
        samples.errand(record: record, offer: samples.errandOffer(record, sends: false))))
    #expect(!fills.sends && ErrandWords.act(fills) == "Fill in")
    #expect(ErrandWords.obligation(.unknown("new")) != nil)
  }
}

import Foundation
import Look
import SwiftUI
import Testing
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuSync
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures

/// An address whose letters can pass for others stands in the way of the signature, wherever it is.
@MainActor @Suite struct StrangeAddressTests {
  private let samples = Samples()
  /// The first "a" is a Cyrillic one.
  private nonisolated static let fake = "p\u{0430}ypal.example"

  private func found(_ target: JSONObject, tool: String = "draft_message", payload: String? = nil)
    -> [String]
  {
    StrangeAddress.all(in: samples.action(tool: tool, target: target), payload: payload)
      .map(\.address)
  }

  @Test(arguments: [
    (fake, StrangeAddress.Mark.mixed), ("xn--pypal-4ve.example", .mixed),
    ("\u{0440}\u{0430}\u{0443}.example", .otherLetters), ("m\u{00FC}ller.example", .otherLetters),
    ("pay\u{200B}pal.example", .hidden),
  ]) func eachIsMarkedAsTheMacMarksIt(address: String, mark: StrangeAddress.Mark) throws {
    #expect(try #require(StrangeAddress(address)).mark == mark)
  }

  @Test func aPlainOneIsNoQuestion() {
    for plain in ["shop.example", "mara.o-neil@mail.example.com", "192.0.2.1", ""] {
      #expect(StrangeAddress(plain) == nil, "\(plain)")
    }
  }

  /// What stands behind the code is shown, with the letters marked that are no plain ones.
  @Test func theLettersAreMarked() throws {
    let one = try #require(StrangeAddress(Self.fake))
    let marked = one.marked.runs.filter { $0.backgroundColor != nil }
      .map { String(one.marked[$0.range].characters) }
    #expect(marked == ["\u{0430}"] && String(one.marked.characters) == Self.fake)
    #expect(one.code == nil)
    let coded = try #require(StrangeAddress("xn--pypal-4ve.example"))
    #expect(coded.shown == Self.fake && coded.code == "xn--pypal-4ve.example")
  }

  @Test func itIsFoundWhereverTheActGoes() {
    let mail = "mara@\(Self.fake)"
    for key in ["to", "cc", "bcc", "participants", "attendees"] {
      #expect(found([key: .array([.string(mail)])]) == [mail], "\(key)")
    }
    #expect(found(["to": .array([.string("Mara \u{00D6}st <mara@one.example>")])]).isEmpty)
    #expect(found(["url": .string("https://\(Self.fake)/pay")], tool: "web_fetch") == [Self.fake])
    #expect(found(["origin": .string("https://\(Self.fake):8443")], tool: "browser") == [Self.fake])
    #expect(found(["host": .string(Self.fake)], tool: "mcp:tasks:add") == [Self.fake])
    #expect(
      found(["command": .string("curl https://\(Self.fake)/x")], tool: "shell") == [Self.fake])
    #expect(found([:], tool: "mcp:tasks:add", payload: #"{"send":"\#(mail)"}"#) == [mail])
  }

  /// Words of any language, names of files and the text of a mail are no address that one agrees to.
  @Test func otherWordsAreLeftAlone() {
    #expect(
      found(
        [
          "to": .array([.string("mara@one.example")]), "subject": .string("Caf\u{00E9}.Bar"),
          "path": .string("/Users/me/M\u{00FC}ller.pdf"),
        ], payload: "See https://\(Self.fake)"
      ).isEmpty)
    #expect(StrangeAddress.all(in: "Sch\u{00F6}n.Gut und 1.5").isEmpty)
    #expect(StrangeAddress.all(in: "+ allow \(Self.fake)").map(\.address) == [Self.fake])
  }

  /// Each address stands with the reason why it stopped the sheet, in words that need no knowledge of letters.
  @Test func eachAddressSaysWhyItIsStrange() throws {
    let one = try #require(StrangeAddress.all(in: "+ allow \(Self.fake)").first)
    #expect(!one.why.isEmpty && !one.why.contains("script") && !one.why.contains("Unicode"))
  }

  // MARK: The sheet

  private func sheet(to address: String, _ decision: ApprovalDecision = .once) async throws
    -> (demo: Demo, model: SigningModel)
  {
    let (demo, workspace) = try await open(.empty)
    let content = samples.action(target: [
      "to": .array([.string(address)]), "subject": .string("Room"),
      "account": .string("me@example.com"),
    ])
    let subject = Subject.contact(ContactSubject(account: "me@example.com", handle: address))
    let card = samples.card(
      samples.approval(
        "act_1", content, payload: Samples.draftText, rule: "Ask", floor: false,
        choices: [.once, .task, .always, .never, .deny], grant: samples.grant(content, subject),
        // Without the sheet that it signs, "Always" is offered for no address.
        selection: samples.everyday(content, subject, []), expiresIn: 5))
    await demo.daemon.add(card: card)
    await demo.daemon.run(Samples.run, .needsOwner, needs: .approval, in: card.threadId)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    let model = SigningModel(
      SigningItem(request: .decision(try verify(card), decision), card: card),
      workspace: workspace
    ) {}
    await model.load()
    return (demo, model)
  }

  private func decisions(_ demo: Demo) async -> Int {
    await demo.daemon.seen.count { $0.path.hasSuffix("/decision") }
  }

  @Test func nobodySignsPastItUnseen() async throws {
    let (demo, model) = try await sheet(to: "mara@\(Self.fake)", .always)
    #expect(model.isStopped)
    model.end(of: model.reading, isVisible: true)
    #expect(!model.canSign)
    await model.sign()
    await model.never()
    #expect(await decisions(demo) == 0)
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
  }

  /// "It is the right address" leads to the ordinary sheet, for this once and without "Always".
  @Test func itCanBeCalledRightForOnce() async throws {
    let (demo, model) = try await sheet(to: "mara@\(Self.fake)")
    model.insist()
    #expect(!model.isStopped && !model.canSign, "the sheet itself is still to be read")
    #expect(model.standingChoices == [.once])
    model.end(of: model.reading, isVisible: true)
    model.choice = .always
    model.end(of: model.reading, isVisible: true)
    #expect(!model.canSign)
    model.choice = .once
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil)
    try await eventually("one decision") { await decisions(demo) == 1 }
  }

  @Test func aPlainAddressIsAskedAsBefore() async throws {
    let (_, model) = try await sheet(to: "mara@one.example")
    #expect(!model.isStopped && model.standingChoices == [.once, .task, .always])
  }

  @Test func aRenewalLeavesItOut() async throws {
    let (demo, workspace) = try await open(.empty)
    guard case .grantRenewal(var body) = samples.renewal(2) else { return }
    body.grants[1].body.subject = .site(SiteSubject(origin: "https://\(Self.fake)"))
    let card = samples.card(.grantRenewal(body))
    await demo.daemon.add(card: card)
    let model = SigningModel(
      SigningItem(request: .renewal(card), card: nil), workspace: workspace
    ) {}
    await model.load()
    guard case .renewal(let shown, let leftOut) = model.content else {
      Issue.record("not shown")
      return
    }
    #expect(shown == [body.grants[0]] && leftOut == 1)

    body.grants.removeFirst()
    let only = SigningModel(
      SigningItem(request: .renewal(samples.card(.grantRenewal(body))), card: nil),
      workspace: workspace
    ) {}
    await only.load()
    guard case .refused = only.content else {
      Issue.record("it can be renewed")
      return
    }
  }

  /// What stands on a sheet lasts, so a new term for one is refused, and the other sheets of its card are signed.
  @Test func aSheetNeverGivesOneForGood() async throws {
    let (_, workspace) = try await open(.empty)
    func term(_ subject: Subject) -> GrantBody {
      samples.grant(samples.action(tool: "browser", operation: "act"), subject)
    }
    func content(_ sheets: [MandateOffer]) async throws -> SigningModel.Content {
      let model = SigningModel(
        SigningItem(request: .mandate(try sheets.map { try verify($0) }), card: nil),
        workspace: workspace
      ) {}
      await model.load()
      return model.content
    }
    let fake = term(.site(SiteSubject(origin: "https://\(Self.fake)")))
    let plain = term(.site(SiteSubject(origin: "https://shop.example")))
    let others = [
      fake, term(.domain(DomainClass(account: "acc_1", domain: Self.fake))),
      term(
        .people(PeopleClass(account: "acc_1", handles: ["kim@one.example", "mara@\(Self.fake)"]))),
      term(.recipients(RecipientsSubject(account: "acc_1", handles: ["mara@\(Self.fake)"]))),
    ]
    for other in others {
      guard case .refused = try await content([samples.sheet([plain, other])]) else {
        Issue.record("it can be given: \(other.subject)")
        continue
      }
    }
    guard
      case .mandate(let shown, let leftOut) = try await content([
        samples.sheet([plain]), samples.sheet([fake], number: 3),
      ])
    else {
      Issue.record("a plain one is refused")
      return
    }
    #expect(shown.map { $0.offer.sheet.mandateId } == [samples.sheet([plain]).sheet.mandateId])
    #expect(leftOut == 1)
    // It gives nothing new for what was signed before.
    guard case .mandate = try await content([samples.sheet([fake, plain], staying: 1)]) else {
      Issue.record("a sheet that has one from before is refused")
      return
    }
  }

  // MARK: Pictures

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  @Test(arguments: Self.sizes) func itLooksAsDrawn(size: DynamicTypeSize) {
    let strange = ["mara@xn--pypal-4ve.example", "m\u{00FC}ller.example", "pay\u{200B}pal.example"]
      .compactMap(StrangeAddress.init)
    let sheet = LookAlikeSheet(strange) {
    } insist: {
    }
    let problems = LookPicture.check(
      VStack(alignment: .leading, spacing: 0) {
        sheet.warning
        sheet.foot
      }
      .foregroundStyle(Tint.ink).padding(Space.l),
      "strange-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}

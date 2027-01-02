import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// What waits for a yes, and an answer that can be taken back until it is sent.
@MainActor @Suite("phone.suggestions") struct SuggestionTests {
  /// Holds the time to take an answer back until the test lets it end.
  private actor Gate {
    private var isOpen = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    func wait() async {
      if !isOpen { await withCheckedContinuation { waiting.append($0) } }
    }
    func open() {
      isOpen = true
      for one in waiting { one.resume() }
      waiting = []
    }
  }

  private static func fact(
    _ id: String = "prp_a", _ value: String = "walnuts", contradicts: FactId? = nil,
    scope: String = "bot:atlas@personal", tainted: Bool = false, source: JSONObject = [:]
  ) -> ProposalRecord {
    ProposalRecord(
      id: id, kind: .fact,
      target:
        #"{"scope":"\#(scope)","space":"personal","subject":"owner","predicate":"allergic_to"}"#,
      diff: value, origin: tainted ? .untrusted : .agent, source: .object(source), tainted: tainted,
      contradicts: contradicts, state: .open, createdAt: Date().millis)
  }

  private func opened(
    _ proposals: [ProposalRecord], known: String? = nil
  ) async throws -> (demo: Demo, stage: Stage, model: Suggestions, gate: Gate) {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn { daemon in
      for proposal in proposals { daemon.suggest(proposal, against: known) }
    }
    let gate = Gate()
    let model = Suggestions(workspace: workspace) { await gate.wait() }
    await model.load()
    #expect(model.all.map(\.id) == proposals.map(\.id))
    return (demo, Stage(host: workspace, catalog: Catalog(registrations)), model, gate)
  }

  @Test func anAnswerIsSentOnlyWhenTheTimeToTakeItBackIsOver() async throws {
    let proposal = Self.fact()
    let (demo, stage, model, gate) = try await opened([proposal])
    model.decide(proposal, ProposalAnswer(keeps: true), on: stage)
    #expect(model.decided["prp_a"] != nil)
    #expect(await demo.daemon.suggestions.first?.state == .open, "nothing was sent yet")
    await gate.open()
    try await eventually("it was sent") { model.all.isEmpty && model.decided.isEmpty }
    #expect(await demo.daemon.suggestions.first?.state == .accepted)
    #expect(stage.problem == nil)
  }

  @Test func whatWasTakenBackIsNeverSent() async throws {
    let (first, second) = (Self.fact("prp_a"), Self.fact("prp_b", "plums"))
    let (demo, stage, model, gate) = try await opened([first, second])
    model.decide(first, ProposalAnswer(keeps: false), on: stage)
    model.decide(second, ProposalAnswer(keeps: false), on: stage)
    model.takeBack("prp_a")
    await gate.open()
    try await eventually("the other one was sent") { model.all.map(\.id) == ["prp_a"] }
    #expect(await demo.daemon.suggestions.map(\.state) == [.open, .rejected])
  }

  /// Both stand side by side before the owner says "Replace", and only that goes out with the mark.
  @Test func whatStandsAgainstAFactIsReplacedInAStepOfItsOwn() async throws {
    let proposal = Self.fact(contradicts: "fct_1")
    let (demo, stage, model, gate) = try await opened([proposal], known: "nothing")
    #expect(model.needsLook(proposal))
    await model.look(at: proposal, ProposalAnswer(keeps: true), on: stage)
    #expect(model.known["prp_a"] == "nothing" && !model.needsLook(proposal))
    #expect(await demo.daemon.suggestionAnswers.isEmpty)
    var answer = ProposalAnswer(keeps: true)
    answer.replaces = true
    answer.text = "walnuts and pecans"
    model.decide(proposal, answer, on: stage)
    await gate.open()
    try await eventually("it was replaced") { model.all.isEmpty }
    let said = try #require(await demo.daemon.suggestionAnswers.first)
    #expect(said["confirmReplace"] == .bool(true))
    #expect(said["editedText"] == .string("walnuts and pecans"))
  }

  /// A skill with a script: the app cannot know, the daemon says so, and then it is signed.
  @Test func whatTakesASignatureIsSignedWithItsOwnText() async throws {
    var proposal = Self.fact()
    (proposal.kind, proposal.target) = (.skill, "bots/atlas/skills/trip/scripts/run.sh")
    proposal.diff = "+ echo hello\n"
    let (demo, stage, model, gate) = try await opened([proposal])
    await demo.daemon.turn { $0.signedProposals = ["prp_a"] }
    #expect(!model.isSigned(proposal))
    model.decide(proposal, ProposalAnswer(keeps: true), on: stage)
    await gate.open()
    try await eventually("it is to be signed") { model.isSigned(proposal) }
    #expect(await demo.daemon.suggestions.first?.state == .open)

    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    let body = OwnerProposal(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", proposalId: "prp_a",
      diffDigest: sha256Hex(proposal.diff), confirmReplace: false)
    let sheet = SigningModel(
      SigningItem(request: .owner(.proposal(body)), card: nil), workspace: workspace
    ) {}
    await sheet.load()
    sheet.end(of: sheet.reading, isVisible: true)
    await sheet.sign()
    #expect(sheet.problem == nil && sheet.isDone)
    #expect(await demo.daemon.suggestions.first?.state == .accepted)
  }

  /// The text on the sheet is the one whose digest gets signed, or nothing can be signed.
  @Test func anotherTextIsNotSigned() async throws {
    let (demo, _, _, _) = try await opened([Self.fact()])
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    let body = OwnerProposal(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", proposalId: "prp_a",
      diffDigest: sha256Hex("another"), confirmReplace: false)
    let sheet = SigningModel(
      SigningItem(request: .owner(.proposal(body)), card: nil), workspace: workspace
    ) {}
    await sheet.load()
    sheet.end(of: sheet.reading, isVisible: true)
    #expect(!sheet.canSign)
  }

  @Test func theListHasEveryPageAndOnlyWhatNoCardShowsStandsApart() async throws {
    let many = (100..<175).map { Self.fact("prp_\($0)", "thing \($0)") }
    let (_, _, model, _) = try await opened(many)
    var card = Samples().card(Samples.proposal())
    card.body = .proposal(ProposalCard(proposalId: "prp_100", diff: "thing 100"))
    #expect(model.alone(beside: [card]).count == 74)
    #expect(model.record(of: card)?.id == "prp_100")
    let other = Samples().card(card.body, by: .bot)
    #expect(model.record(of: other) == nil && model.alone(beside: [other]).count == 75)
    card.body = .proposal(ProposalCard(proposalId: "prp_100", diff: "thing 100", fullAccess: true))
    #expect(model.match(card)?.id == "prp_100")
    #expect(model.record(of: card) == nil, "only the card offers to turn on full access")
    card.body = .proposal(ProposalCard(proposalId: "prp_100", diff: "thing 100", items: []))
    #expect(model.match(card)?.id == "prp_100")
    #expect(model.record(of: card) == nil, "the card lets the owner pick individual rows")
    card.body = .proposal(ProposalCard(proposalId: "prp_100", diff: "something else"))
    #expect(model.record(of: card) == nil, "the card shows another text")
    #expect(model.alone(beside: [card]).count == 75)
  }

  @Test func theMostWantedComeFirstAcrossPagesAndOnlyAmongProposals() async throws {
    let (demo, workspace) = try await open(.empty)
    let counts: [Int: Int64] = [172: 2, 173: 2, 174: 5]
    let many = (100..<175).map { n in
      Self.fact("prp_\(n)", source: ["wantedCount": .integer(counts[n] ?? 0)])
    }
    await demo.daemon.turn { daemon in
      for proposal in many { daemon.suggest(proposal) }
    }
    let roster = RosterModel(workspace: workspace)
    await roster.suggestions.load()
    let ids = roster.suggestions.all.map(\.id)
    #expect(ids.count == many.count)
    #expect(Array(ids.prefix(4)) == ["prp_174", "prp_172", "prp_173", "prp_100"])

    let samples = Samples()
    var content = RosterContent()
    content.waiting = [
      samples.card(Samples.notice(), id: "notice"),
      samples.card(samples.renewal(2), id: "renewal"),
      samples.card(samples.approval(expiresIn: 50), id: "a"),
      samples.card(samples.approval(expiresIn: 5), id: "b"),
      samples.card(samples.digest(), id: "digest"),
    ]
    roster.take(content)
    let model = roster.suggestions
    #expect(model.inbox(roster.needs).map(\.id) == ["b", "a", "digest", nil, "renewal", "notice"])
    for id in ["prp_100", "prp_174"] {
      let body = ProposalCard(proposalId: id, diff: "walnuts")
      content.waiting.append(samples.card(.proposal(body), id: id))
    }
    roster.take(content)
    let rows = model.inbox(roster.needs)
    #expect(rows.map(\.id) == ["b", "a", "digest", "prp_174", nil, "prp_100", "renewal", "notice"])
    guard case .suggestions(let count) = rows.first(where: { $0.id == nil }) else {
      Issue.record("The suggestions that have no card are missing")
      return
    }
    #expect(count == 73)
  }

  #if os(macOS)
    @Test func theInboxReadsTheSourceAndWarningBeforeItOffersToKeep() async throws {
      let (demo, workspace) = try await open(.empty)
      let proposal = Self.fact(
        tainted: true,
        source: [
          "sourceId": .string("msg_0123456789ABCDEF"), "bot": .string("atlas"),
          "threadId": .string("thr_1"), "kind": .string("fact"),
        ])
      await demo.daemon.suggest(proposal)
      let roster = RosterModel(workspace: workspace)
      let stage = Stage(host: workspace, catalog: Catalog(registrations))
      var content = RosterContent()
      let body = ProposalCard(proposalId: proposal.id, diff: proposal.diff)
      content.waiting = [Samples().card(.proposal(body))]
      roster.take(content)
      await roster.suggestions.load()
      let inbox = Heard(InboxScreen(model: roster, stage: stage) { _ in })
      let words = inbox.words
      let outside = "Drawn from content you did not write"
      let warning = try #require(words.firstIndex { $0.contains(outside) })
      #expect(words[warning].contains("message ending in ABCDEF"))
      let origin = SuggestionWords.origin(proposal, now: workspace.now()) { roster.name(of: $0) }
      let source = try #require(words.firstIndex { $0.contains(origin) })
      let keep = try #require(words.firstIndex { $0.contains("Keep") })
      #expect(warning < keep && source < keep)
      #expect(words.contains { $0.contains("Decline") })

      content.waiting[0].body = .proposal(ProposalCard(proposalId: proposal.id, diff: "other"))
      roster.take(content)
      let changed = Heard(InboxScreen(model: roster, stage: stage) { _ in })
      #expect(changed.words.contains { $0.contains("The source of this suggestion") })
      #expect(!changed.words.contains { $0.contains("Keep") || $0.contains(origin) })
    }
  #endif

  @Test func theWordsSayWhereItComesFrom() {
    let name = { (bot: Slug) in Words.space(bot) }
    let now = Date()
    let plain = Self.fact(source: ["bot": .string("atlas"), "threadId": .string("thr_1")])
    #expect(SuggestionWords.question(plain, name: name) == "Remember this?")
    #expect(SuggestionWords.about(plain) == "Allergic to")
    #expect(SuggestionWords.origin(plain, now: now, name: name).hasPrefix("From Atlas, "))
    #expect(SuggestionWords.tainted(plain) == nil)
    let outside = Self.fact(tainted: true, source: ["url": .string("https://blog.example/a")])
    #expect(
      SuggestionWords.tainted(outside)
        == "Drawn from content you did not write: https://blog.example/a")
    let message = Self.fact(tainted: true, source: ["sourceId": .string("msg_0123456789ABCDEF")])
    #expect(
      SuggestionWords.tainted(message, talk: "Weekend plans")?.contains("Weekend plans") == true)
    let unknown = Self.fact(tainted: true, source: ["sourceId": .string("private/path/to/file")])
    #expect(SuggestionWords.tainted(unknown) == "Drawn from content you did not write.")
    var edit = Self.fact()
    (edit.kind, edit.target) = (.homeEdit, "bots/atlas/SOUL.md")
    #expect(SuggestionWords.origin(edit, now: now, name: name).hasPrefix("Changed on disk, "))
    edit.kind = .soul
    #expect(SuggestionWords.question(edit, name: name) == "Change who Atlas is?")
    // Not one of them shows a path.
    for kind in ProposalKind.known {
      edit.kind = kind
      #expect(!SuggestionWords.question(edit, name: name).contains("/"))
    }
  }

  /// The record has only the files, so what they mean comes from the card of the same suggestion.
  @Test func aWayOfDoingSomethingIsReadFromItsCard() async throws {
    let (_, workspace) = try await open(.empty)
    let roster = RosterModel(workspace: workspace)
    var content = RosterContent()
    let card = Samples().card(Samples.betterWay(becomes: .off))
    content.waiting = [card]
    roster.take(content)
    let shown = try ProposalModule.model(card)
    var skill = Self.fact(shown.proposalId, shown.diff)
    skill.kind = .skill
    let task = try #require(roster.task(of: skill))
    #expect(task.becomes == .off)
    #expect(SuggestionWords.decided(ProposalAnswer(keeps: true), task: task) == "Stop using it.")
    #expect(SuggestionWords.decided(ProposalAnswer(keeps: false), task: task) == "Keep using it.")
    skill.diff = "another change"
    #expect(roster.task(of: skill) == nil)
    #expect(roster.task(of: Self.fact()) == nil)
  }

  @Test func aFactCanBelongToItsBotOrToTheSpace() {
    let name = { (bot: Slug) in Words.space(bot) }
    let own = SuggestionWords.homes(Self.fact(), name: name)
    #expect(own.map(\.scope) == [nil, "space:personal"])
    #expect(own.map(\.words) == ["only Atlas", "every bot in Personal"])
    let wide = Self.fact(scope: "space:personal")
    #expect(SuggestionWords.homes(wide, name: name).map(\.scope) == [nil, "owner"])
    let sensitive = Self.fact(scope: "space:personal", source: ["sensitive": .bool(true)])
    #expect(SuggestionWords.homes(sensitive, name: name).count == 1)
  }

  @Test func samplesAndPeopleAreReadFromTheText() {
    var samples = Self.fact()
    samples.kind = .exemplar
    samples.diff =
      "exm_1 (mail, 2026-11-02)\nHi Jo,\n\nsee you at (noon).\n\nexm_2 (chat, 2026-11-03)\nOn my way\n"
    let all = SuggestionWords.samples(samples)
    #expect(all.map(\.id) == ["exm_1", "exm_2"])
    #expect(all.first?.text == "Hi Jo,\n\nsee you at (noon).")
    var person = Self.fact(source: ["choices": .array([.string("colleague"), .string("friend")])])
    person.kind = .audience
    person.diff = "Jo, jo@example.com\n12 messages from you in a year\nLooks like: colleague\n"
    #expect(SuggestionWords.choices(person) == ["colleague", "friend"])
    #expect(SuggestionWords.guess(person) == "colleague")
    person.diff = "Looks like: stranger"
    #expect(SuggestionWords.guess(person) == nil, "it is none of the choices")
  }
}

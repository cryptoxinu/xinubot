import Foundation
import Look
import SwiftUI
import Synchronization
import Testing
import XinuDemo
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuSync
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures

@MainActor @Suite struct SigningTests {
  /// An approval that the daemon holds, and the sheet for it.
  private func sheet(_ make: (Samples) -> CardRecord.Body) async throws -> (
    demo: Demo, model: SigningModel, isClosed: () -> Bool
  ) {
    let (demo, workspace) = try await open(.empty)
    let card = Samples().card(make(Samples()))
    await demo.daemon.add(card: card)
    await demo.daemon.run(Samples.run, .needsOwner, needs: .approval, in: card.threadId)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    final class Closed { var value = false }
    let closed = Closed()
    let model = SigningModel(
      SigningItem(request: .decision(try verify(card), .once), card: card), workspace: workspace
    ) { closed.value = true }
    await model.load()
    return (demo, model, { closed.value })
  }

  private func decisions(_ demo: Demo) async throws -> [DecisionRequest] {
    try await demo.daemon.seen.filter { $0.path.hasSuffix("/decision") }
      .map { try JSONDecoder().decode(DecisionRequest.self, from: $0.body) }
  }

  @Test func approveWaitsForTheEnd() async throws {
    let (demo, model, isClosed) = try await sheet { $0.floorApproval() }
    #expect(!model.canSign)
    await model.sign()
    #expect(try await decisions(demo).isEmpty)
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    await model.sign()
    #expect(isClosed())
    try await eventually("one decision") { try await decisions(demo).count == 1 }
    let sent = try await decisions(demo)[0]
    #expect(sent.decision == .once)
    #expect(sent.grant == nil)
    #expect(demo.vault.state.withLock { $0.prompts } == ["Send a mail: mara@pension-alder.example"])
  }

  /// The Mac whose code was scanned is let in with one look at the face, and only by a page that was read (L35, rule 3).
  @Test func aMacIsLetInOnce() async throws {
    let (demo, workspace) = try await open(.empty)
    let code = try #require(OfferCode(scanned: Demo.macCode()))
    let request = SigningItem(request: .device(code), card: nil)
    let model = SigningModel(request, workspace: workspace) {}
    await model.load()
    guard case .owner(let body, _, _, _) = model.content else {
      Issue.record("\(model.content)")
      return
    }
    #expect(OwnerWords.title(body) == "Let “Desk Mac” use Xinu Bot")
    #expect(
      OwnerWords.fields(body).map(\.value) == ["Desk Mac", "Mac", "Yes, with its own Touch ID"])
    #expect(!model.canSign)
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.isDone && model.problem == nil)
    #expect(demo.vault.state.withLock { $0.prompts } == ["Let “Desk Mac” use Xinu Bot"])
    #expect(await demo.daemon.seen.count { $0.path == "/devices/enrol" } == 1)
    #expect(workspace.newDevices.isEmpty)

    let again = SigningModel(request, workspace: workspace) {}
    await again.load()
    again.end(of: again.reading, isVisible: true)
    await again.sign()
    #expect(again.problem == "That code no longer counts. Show a new one on the Mac and scan it.")
  }

  /// What is refused about another Mac is never told as if it were about this device.
  @Test func aRefusedMacIsNotThisDevice() throws {
    func words(_ code: ErrorCode, _ reason: String? = nil) -> String {
      AddMac.problem(
        DaemonError.refused(
          ErrorBody(
            code: code, message: "", retryable: false,
            details: reason.map { ["reason": .string($0)] })))
    }
    #expect(words(.deviceRevoked).hasPrefix("That Mac was removed before."))
    #expect(words(.approvalExpired) == words(.conflict))
    #expect(words(.conflict, "link_off") != words(.conflict))
    #expect(words(.unreachable) == Words.refusal(.unreachable))
    let code = try #require(OfferCode(scanned: Demo.macCode(hostInstalled: true)))
    #expect(
      OwnerWords.warning(code.asked, now: .now)?.contains("Xinu Host runs on that Mac") == true)
    #expect(OwnerWords.fields(code.asked).last?.value == "No")
  }

  /// The end of an empty sheet is not the end of what will stand on it.
  @Test func whatWasNotThereYetWasNotRead() async throws {
    let (_, workspace) = try await open(.empty)
    let card = Samples().card(Samples().floorApproval())
    let model = SigningModel(
      SigningItem(request: .decision(try verify(card), .once), card: card), workspace: workspace
    ) {}
    model.end(of: model.reading, isVisible: true)
    await model.load()
    #expect(!model.wasReadToTheEnd && !model.canSign)
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
  }

  /// A rule for the time to come is read before it is signed, also one that only refuses. "Not now" needs nothing.
  @Test func neverWaitsForTheEnd() async throws {
    let (demo, model, isClosed) = try await sheet { $0.approval(covers: [.tainted]) }
    #expect(model.approval?.choices.contains(.never) == true)
    await model.never()
    #expect(demo.vault.state.withLock { $0.prompts }.isEmpty && !isClosed())
    model.end(of: model.reading, isVisible: true)
    await model.never()
    #expect(demo.vault.state.withLock { $0.prompts } == ["Never allow this"])
    try await eventually("one decision") { try await decisions(demo).map(\.decision) == [.never] }
  }

  @Test func aFloorCardOffersNoStandingPermission() async throws {
    let (_, model, _) = try await sheet { $0.floorApproval() }
    #expect(model.standingChoices == [.once])
    model.choice = .always
    #expect(model.grant == nil)
    model.end(of: model.reading, isVisible: true)
    #expect(!model.canSign)
  }

  @Test func alwaysSignsBothWithOneFace() async throws {
    let (demo, model, _) = try await sheet { $0.approval(covers: [.tainted]) }
    model.end(of: model.reading, isVisible: true)
    let once = model.reading
    model.choice = .always
    #expect(!model.canSign, "there is more to read now")
    model.end(of: once, isVisible: true)
    #expect(!model.canSign, "the end of the smaller sheet is not the end of this one")
    #expect(model.covering.isEmpty)
    model.end(of: model.reading, isVisible: true)
    model.changeLimits()
    #expect(!model.canSign, "the switches are to be read too")
    model.set(.disclosure, true)
    #expect(model.covering.isEmpty, "it was not offered")
    model.set(.tainted, true)
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil)
    try await eventually("one decision") { try await decisions(demo).count == 1 }
    let sent = try await decisions(demo)[0]
    #expect(sent.grant == nil)
    let selection = try #require(sent.selection)
    #expect(selection.terms.count == 1)
    guard case .grant(let body) = try parseSignedBody(selection.terms[0].body, expected: [.grant])
    else {
      Issue.record("no grant")
      return
    }
    #expect(body.coversTainted)
    #expect(!body.coversDisclosure)
    #expect(body.scope == .standing)
    #expect(demo.vault.state.withLock { $0.prompts.count } == 1)
    // The daemon took the sheet, with what was on it before.
    #expect(await demo.daemon.mandates.first?.terms.count == 2)
  }

  @Test func forThisTaskNamesTheTask() async throws {
    let (demo, model, isClosed) = try await sheet { $0.approval() }
    model.choice = .task
    let shown = try #require(model.grant)
    #expect(shown.scope == .task && shown.runId == Samples.run)
    let outside =
      "It also works after the bot has read outside text, such as email or a web page."
    #expect(
      GrantWords.fields(shown, bot: nil, now: Date(), saysCovers: true).contains {
        $0.name == "Text from outside" && $0.value == outside
      }, "the page says what it lets in")
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil && isClosed())
    try await eventually("one decision") { try await decisions(demo).count == 1 }
    let sent = try await decisions(demo)[0]
    #expect(sent.decision == .task)
    guard
      case .grant(let body)? = try sent.grant.map({
        try parseSignedBody($0.body, expected: [.grant])
      })
    else {
      Issue.record("no grant")
      return
    }
    #expect(body.scope == .task && body.runId == Samples.run)
  }

  /// "Always" was said already and does not reach a chat that has read something, so one answer counts for the task.
  @Test func theTaskComesFirstWhereAlwaysIsNotEnough() async throws {
    let (demo, model, _) = try await sheet {
      guard case .approval(var body) = $0.approval(covers: [.tainted]) else { return $0.approval() }
      body.choices = [.task, .once, .always, .never, .deny]
      return .approval(body)
    }
    #expect(model.standingChoices == [.task, .once, .always] && model.startsWithTask)
    #expect(model.choice == .once && model.covering.isEmpty, "the whole act is read first")
    model.choice = .always
    #expect(model.covering.isEmpty)
    model.choice = .task
    #expect(model.covering == [.tainted])
    let shown = try #require(model.grant)
    #expect(
      GrantWords.fields(shown, bot: nil, now: Date(), saysCovers: true).contains {
        $0.name == "Text from outside"
          && $0.value == "It also works after the bot has read outside text, such as email or a web page."
      }, "the page says what it lets in")
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    try await eventually("one decision") { try await decisions(demo).count == 1 }
    let grant = try #require(try await decisions(demo)[0].grant)
    guard case .grant(let body) = try parseSignedBody(grant.body, expected: [.grant]) else {
      Issue.record("no grant")
      return
    }
    #expect(body.scope == .task && body.coversTainted && !body.coversDisclosure)
  }

  // MARK: What happens to the card while the sheet is open

  private func follow(_ model: SigningModel, _ demo: Demo) async throws -> Task<Void, Never> {
    guard case .open(let workspace) = demo.client.phase, let id = model.item.card?.id else {
      throw CancellationError()
    }
    try await eventually("the card is here") {
      for await card in workspace.store.observeCard(id) { return card != nil }
      return false
    }
    return Task { await model.run() }
  }

  @Test func theSheetEndsWithItsCard() async throws {
    let (demo, model, isClosed) = try await sheet { $0.approval() }
    let task = try await follow(model, demo)
    defer { task.cancel() }
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    await demo.daemon.update(model.item.card!.id) { $0.state = .resolved }
    try await eventually("it says so") {
      if case .refused = model.content { true } else { false }
    }
    #expect(!model.canSign && !isClosed())
    await model.sign()
    #expect(try await decisions(demo).isEmpty)
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
  }

  /// The answer of another device, or another action on the same card, comes while the face is asked.
  @Test(arguments: [true, false])
  func theCardIsReadAgainAfterTheFace(isAnswered: Bool) async throws {
    let (demo, model, isClosed) = try await sheet { $0.approval() }
    let task = try await follow(model, demo)
    defer { task.cancel() }
    model.end(of: model.reading, isVisible: true)
    let id = try #require(model.item.card?.id)
    let other = Samples().floorApproval("act_01JZ0000000000000000000001")
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    demo.vault.state.withLock {
      $0.whileAsked = {
        await demo.daemon.update(id) {
          if isAnswered { $0.state = .resolved } else { $0.body = other }
        }
        for await card in workspace.store.observeCard(id)
        where card?.state != .open || card?.body == other { break }
      }
    }
    await model.sign()
    #expect(demo.vault.state.withLock { $0.prompts.count } == 1)
    #expect(!isClosed() && !model.isDone && !model.canSign && model.problem == nil)
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(try await decisions(demo).isEmpty)
    if case .refused = model.content { #expect(isAnswered) } else { #expect(!isAnswered) }
  }

  @Test func aChangedCardIsCheckedAndReadAgain() async throws {
    let (demo, model, _) = try await sheet { $0.approval() }
    let task = try await follow(model, demo)
    defer { task.cancel() }
    model.choice = .always
    model.changeLimits()
    model.set(.tainted, true)
    model.end(of: model.reading, isVisible: true)
    let other = Samples().floorApproval("act_01JZ0000000000000000000001")
    await demo.daemon.update(model.item.card!.id) { $0.body = other }
    try await eventually("the new one is shown") { model.approval?.floor == true }
    #expect(model.choice == .once && model.covering.isEmpty && !model.canSign)
    #expect(!model.changesLimits)
    // One that does not hold what it says is not shown at all.
    await demo.daemon.update(model.item.card!.id) {
      guard case .approval(var body) = $0.body else { return }
      body.payload = "Something else"
      $0.body = .approval(body)
    }
    try await eventually("refused") { if case .refused = model.content { true } else { false } }
  }

  @Test func renewalLabelsDistinguishRecipientsOfTheSameAct() {
    let samples = Samples()
    func label(_ handle: String, bot: String?) -> String {
      let subject = ContactSubject(account: "me@example.org", handle: handle)
      let grant = samples.grant(samples.action(), .contact(subject))
      return GrantWords.renewalLabel(grant, bot: bot)
    }
    let first = label("kim@example.org", bot: "Poppy")
    let second = label("sam@example.org", bot: "Poppy")
    #expect(first.contains("Poppy") && first.contains("send a message"))
    #expect(first.contains("kim@example.org") && second.contains("sam@example.org"))
    #expect(first.contains("me@example.org") && first != second)
    #expect(label("kim@example.org", bot: nil).contains("poppy"))
  }

  @Test func aRenewalSignsWhatItShows() async throws {
    let (demo, workspace) = try await open(.empty)
    let card = Samples().card(Samples().renewal(1))
    await demo.daemon.add(card: card)
    let model = SigningModel(
      SigningItem(request: .renewal(card), card: nil), workspace: workspace
    ) {}
    try await eventually("the card is here") {
      for await card in workspace.store.observeCard(card.id) { return card != nil }
      return false
    }
    let task = Task { await model.run() }
    defer { task.cancel() }
    try await eventually("one") {
      if case .renewal(let all, _) = model.content { all.count == 1 } else { false }
    }
    model.end(of: model.reading, isVisible: true)
    await demo.daemon.update(card.id) { $0.body = Samples().renewal(2) }
    try await eventually("two") {
      if case .renewal(let all, _) = model.content { all.count == 2 } else { false }
    }
    #expect(!model.canSign)
    // One of them loses its tick: it stays on the card, and ends on its date.
    model.end(of: model.reading, isVisible: true)
    guard case .renewal(let all, _) = model.content else { return }
    let ids = all.map(\.body.grantId)
    #expect(Set(ids).count == 2)
    for id in ids { model.take(id, false) }
    #expect(!model.canSign, "nothing is left to sign")
    model.take(ids[0], true)
    #expect(model.canSign)
    await model.sign()
    #expect(model.problem == nil)
    let left = await demo.daemon.cards.first { $0.id == card.id }
    guard case .grantRenewal(let rest)? = left?.body else {
      Issue.record("no card")
      return
    }
    #expect(rest.grants.map(\.body.grantId) == [ids[1]])
  }

  /// A change of a bot changes what its automations may do. Only those with a tick go on under the new rule.
  @Test func anAutomationCanBeLeftOutOfAChange() async throws {
    let (demo, workspace) = try await open(.empty)
    let refs = ["morning", "evening"].map {
      AutomationRef(
        bot: "poppy", slug: $0, version: 2,
        digest: String(repeating: $0 == "morning" ? "a" : "b", count: 64))
    }
    let diff = "bot_permission poppy.mode: ask -> run_everything (loosens)"
    await demo.daemon.set { $0.waiting = [.init(id: "prp_1", diff: diff, automations: refs)] }
    let rules: WaitingChanges = try await workspace.load("/policy")
    let ask = SigningRequest.owner(
      OwnerAsk.confirm(try #require(rules.pending.first), version: rules.policyVersion))
    let model = SigningModel(SigningItem(request: ask, card: nil), workspace: workspace) {}
    await model.load()
    guard case .owner(let body, _, _, _) = model.content else {
      Issue.record("not shown")
      return
    }
    #expect(OwnerWords.automations(body) == refs && OwnerWords.offersTicks(body))
    #expect(refs.allSatisfy { model.takes(SigningModel.id($0)) }, "each starts with a tick")
    model.take(SigningModel.id(refs[1]), false)
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil)
    #expect(await demo.daemon.settings.signedAutomations == [refs[0]])
    #expect(await demo.daemon.settings.waiting.isEmpty)
  }

  // MARK: The whole of what is signed

  @Test func aPermissionSaysAllThatItCovers() {
    let samples = Samples()
    let content = samples.action(tool: "slack", operation: "react")
    var grant = samples.grant(
      content,
      .conversation(
        ConversationSubject(
          account: "me@example.com", conversation: "C0123", recipients: ["mara", "tom"])))
    func lines() -> [String] {
      GrantWords.fields(grant, bot: "Sage", now: samples.now, saysCovers: true).map(\.value)
    }
    let narrow = lines()
    #expect(narrow.contains { $0.contains("C0123") && $0.contains("mara, tom") })
    #expect(narrow.contains { $0.hasPrefix("It asks you first once the bot has read") })
    #expect(narrow.contains { $0.hasPrefix("It asks you first before private") })
    grant.coversTainted = true
    grant.coversDisclosure = true
    #expect(lines().contains { $0.hasPrefix("It also works after the bot has read outside text") })
    #expect(lines().contains("It may send private information along."))
  }

  @Test func aFileIsShownAsItIsSigned() throws {
    func file(_ name: String, _ size: Int?) -> JSONValue {
      var fields: JSONObject = ["name": .string(name), "sha256": .string(sha256Hex("a"))]
      if let size { fields["size"] = .integer(Int64(size)) }
      return .object(fields)
    }
    let long = "a/folder/" + String(repeating: "long ", count: 40) + "contract.pdf"
    let target: JSONObject = ["attachments": .array([file(long, 2_000_000), file("b.pdf", nil)])]
    let files = ActionWords.attachments(target).map { ShownFile($0) }
    #expect(files.map(\.fullName) == [long, "b.pdf"] && files.allSatisfy(\.isSigned))
    #expect(files[0].facts.contains("2 MB"))
    #expect(files[1].facts.contains("Size unknown"))
    #expect(!files[0].name.contains("/"))
    #expect(ActionWords.fields(target).isEmpty)
  }

  /// What this version cannot draw as a file is still signed, so it is shown as it is.
  @Test func noAttachmentIsLeftOut() {
    let good: JSONValue = .object(["name": .string("a.pdf"), "sha256": .string("aa")])
    for odd: JSONValue in [
      .string("b.pdf"), .object(["name": .string("b.pdf")]),
      .object(["name": .string("b.pdf"), "sha256": .string("bb"), "size": .string("small")]),
      .object(["name": .string("b.pdf"), "sha256": .string("bb"), "from": .string("b")]),
    ] {
      let target: JSONObject = ["attachments": .array([good, odd])]
      #expect(ActionWords.attachments(target).isEmpty)
      let shown = ActionWords.fields(target).first { $0.id == "attachments" }?.value
      #expect(shown?.contains("a.pdf") == true && shown?.contains("b.pdf") == true)
    }
  }

  @Test func aClosedFaceChangesNothing() async throws {
    let (demo, model, isClosed) = try await sheet { $0.floorApproval() }
    model.end(of: model.reading, isVisible: true)
    demo.vault.state.withLock { $0.nextPrompt = .cancel }
    await model.sign()
    #expect(!isClosed())
    #expect(model.problem == nil)
    #expect(model.canSign)
    #expect(try await decisions(demo).isEmpty)
  }

  @Test func denyNeedsNoFace() async throws {
    let (demo, model, isClosed) = try await sheet { $0.approval() }
    await model.deny()
    #expect(isClosed())
    try await eventually("denied") { try await decisions(demo).first?.decision == .deny }
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
  }

  @Test func theSheetSaysWhatIsSignedAndNotWhatTheCardSays() async throws {
    let (_, model, _) = try await sheet { $0.approval() }
    let approval = try #require(model.approval)
    #expect(ActionWords.title(approval.content) == "Create an event")
    #expect(!ActionWords.fields(approval.content.target).contains { $0.value.contains("harmless") })
  }

  @Test func aSuggestionIsSignedOnlyWithItsOwnText() async throws {
    let (_, workspace) = try await open(.empty)
    func model(digest: String) async -> SigningModel {
      let body = OwnerBody.proposal(
        OwnerProposal(
          expiresAt: 0, epoch: 1, deviceId: "", nonce: "", proposalId: "prp_1", diffDigest: digest,
          confirmReplace: false))
      let model = SigningModel(
        SigningItem(request: .owner(body), card: Samples().card(Samples.proposal())),
        workspace: workspace
      ) {}
      await model.load()
      model.end(of: model.reading, isVisible: true)
      return model
    }
    #expect(await model(digest: sha256Hex(Samples.diff)).canSign)
    #expect(await model(digest: sha256Hex("another text")).canSign == false)
  }

  /// A signature that Xinu Host has not heard of yet is no failure, and nobody reads that it holds already.
  @Test func whatCountsOnlyLaterSaysSo() async throws {
    let (demo, workspace) = try await open(.empty)
    let card = Samples().card(Samples.proposal())
    guard case .proposal(let shown) = card.body else {
      Issue.record("no suggestion")
      return
    }
    await demo.daemon.add(card: card)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    let requests: [(OwnerBody, CardRecord?)] = [
      (
        .proposal(
          OwnerProposal(
            expiresAt: 0, epoch: 1, deviceId: "", nonce: "", proposalId: shown.proposalId,
            diffDigest: sha256Hex(shown.diff), confirmReplace: false)), card
      ),
      (Samples.rules, nil),
    ]
    await demo.daemon.turn { $0.countsLater = true }
    for (body, card) in requests {
      var isClosed = false
      let model = SigningModel(
        SigningItem(request: .owner(body), card: card), workspace: workspace
      ) { isClosed = true }
      await model.load()
      model.end(of: model.reading, isVisible: true)
      await model.sign()
      #expect(model.note == "This counts as soon as Xinu Host answers.")
      #expect(model.problem == nil && !isClosed && !model.canSign && model.hint == nil)
      model.dismiss()
      #expect(isClosed)
    }
  }

  @Test func aChangeOfTheRulesIsDroppedWithoutAFace() async throws {
    let (demo, workspace) = try await open(.empty)
    var isClosed = false
    let model = SigningModel(
      SigningItem(request: .owner(Samples.rules), card: nil), workspace: workspace
    ) { isClosed = true }
    await model.load()
    await model.decline()
    #expect(isClosed && model.problem == nil)
    #expect(
      await demo.daemon.seen.last { $0.method == "POST" }?.path == "/policy/pending/prp_1/decline")
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
  }

  /// At the start of the app the sheet is there before the way to the Mac is.
  @Test func aChangeOfTheRulesWaitsForTheLink() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("the link is gone") { !workspace.link.isLive }
    let model = SigningModel(
      SigningItem(request: .owner(Samples.rules), card: nil), workspace: workspace
    ) {}
    await model.load()
    guard case .loading = model.content else {
      Issue.record("it gave up without a link")
      return
    }
    await demo.daemon.turn { $0.unreachable = nil }
    try await eventually("the link is back") { workspace.link.isLive }
    await model.linkChanged()
    guard case .owner(_, let change?, _, _) = model.content else {
      Issue.record("it does not show the change")
      return
    }
    #expect(change == Samples.ruleDiff)
  }

  @Test func automationsAreNamedWithTheirDigests() {
    let items = [
      AutomationRef(
        bot: "poppy", slug: "morning", version: 4, digest: String(repeating: "a", count: 64))
    ]
    let body = OwnerBody.automation(
      OwnerAutomation(
        expiresAt: 0, epoch: 1, deviceId: "", nonce: "", purpose: .enable, items: items))
    #expect(OwnerWords.automations(body) == items)
  }

  // MARK: Work that another program starts (R-351)

  /// Signs the word for one automation that two hooks start. The Mac makes the key of the first, and that of the
  /// second only when `isWell`.
  private func signHooks(isWell: Bool, hasKeys: Bool = false) async throws -> (
    model: SigningModel, asked: @Sendable () -> [String], isClosed: () -> Bool
  ) {
    let (demo, workspace) = try await open(.empty)
    let ref = AutomationRef(
      bot: "poppy", slug: "parcel", version: 1, digest: String(repeating: "a", count: 64))
    let parcel = AutomationView(
      bot: "poppy", slug: "parcel", name: "The parcel", space: "personal", version: 1,
      enabled: true,
      holds: [], provenance: "owner", priority: "normal", notify: "result", form: .model,
      cost: CostLine(
        form: .model, runsPerMonth: 1, modelRunsPerMonthMax: 1, monthMicroMax: 10_000,
        words: "About 1 cent"), when: "when a program calls",
      next: [], unread: 0,
      hooks: [HookView(hook: "door", hasKey: hasKeys), HookView(hook: "gate", hasKey: hasKeys)])
    let sheet = AutomationSheet(
      ref: ref, automation: [:], cost: parcel.cost, when: parcel.when, next: [], addresses: [],
      text: "Check the parcel when the door or gate calls.")
    var other = parcel
    other.bot = "another"
    let list = AutomationsAnswer(automations: [parcel, other], resting: [sheet])
    let asked = Mutex<[String]>([])
    await demo.daemon.turn {
      $0.beside = { method, path, _ in
        if (method, path) == ("GET", "/automations") {
          return try JSONEncoder().encode(list)
        }
        guard path.hasSuffix("/key") else { return nil }
        asked.withLock { $0.append(path) }
        let hook = path.contains("/door/") ? "door" : "gate"
        guard isWell || hook == "door" else { throw TransportError.unreachable }
        return try JSONEncoder().encode(
          HookKey(
            hook: hook, key: "the-key-of-\(hook)", address: "http://127.0.0.1:1/v1/hooks/\(hook)",
            headers: ["X-Time", "X-Name", "X-Sign"]))
      }
    }
    final class Closed { var value = false }
    let closed = Closed()
    let body = OwnerBody.automation(
      OwnerAutomation(
        expiresAt: 0, epoch: 1, deviceId: "", nonce: "", purpose: .enable, items: [ref]))
    let model = SigningModel(
      SigningItem(request: .owner(body), card: nil), workspace: workspace
    ) { closed.value = true }
    await model.load()
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil)
    return (model, { asked.withLock { $0 } }, { closed.value })
  }

  @Test func theKeyOfAHookIsToldOnceAfterTheSignature() async throws {
    let (model, asked, isClosed) = try await signHooks(isWell: true)
    guard case .keys(let keys) = model.content else {
      Issue.record("no key is told")
      return
    }
    #expect(keys.map(\.key) == ["the-key-of-door", "the-key-of-gate"])
    #expect(
      asked() == [
        "/automations/poppy/parcel/hooks/door/key", "/automations/poppy/parcel/hooks/gate/key",
      ])
    #expect(!isClosed(), "it stays until the owner has copied it")
    #expect(model.note == nil && !model.canSign)
    let all = HookKeyWords.all(keys[0])
    for part in [keys[0].address, keys[0].key, "X-Time", "X-Name", "X-Sign"] {
      #expect(all.contains(part))
    }
    model.dismiss()
    #expect(isClosed())
  }

  @Test func aKeyThatCouldNotBeMadeIsSaidAndTheOtherIsTold() async throws {
    let (model, _, isClosed) = try await signHooks(isWell: false)
    guard case .keys(let keys) = model.content else {
      Issue.record("the key that was made is lost")
      return
    }
    #expect(keys.map(\.hook) == ["door"])
    #expect(model.note == HookKeyWords.later && !isClosed())
  }

  @Test func whereEveryHookHasItsKeyTheSheetCloses() async throws {
    let (model, asked, isClosed) = try await signHooks(isWell: true, hasKeys: true)
    #expect(isClosed() && model.note == nil && asked().isEmpty)
  }

  // MARK: Drafts (rule 24)

  private func draft(_ demo: Demo, _ workspace: Workspace) async -> SigningModel {
    let model = SigningModel(
      SigningItem(
        request: .draft(
          draftId: "dft_1", rev: 3, target: .mail(Samples.mail), text: Samples.draftText), card: nil
      ),
      workspace: workspace
    ) {}
    await model.load()
    model.end(of: model.reading, isVisible: true)
    return model
  }

  @Test func aDraftIsFrozenCheckedAndSigned() async throws {
    let (demo, workspace) = try await open(.empty)
    let model = await draft(demo, workspace)
    guard case .decision(_, let differences) = model.content else {
      Issue.record("not prepared")
      return
    }
    #expect(differences.isEmpty)
    await model.sign()
    #expect(model.problem == nil)
    try await eventually("signed") { try await decisions(demo).count == 1 }
  }

  /// The end of the short sheet is on screen while the Mac still works on what is to be signed.
  @Test func nothingIsReadBeforeItIsThere() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn { $0.holds = "/drafts" }
    let model = SigningModel(
      SigningItem(
        request: .draft(
          draftId: "dft_1", rev: 3, target: .mail(Samples.mail), text: Samples.draftText), card: nil
      ),
      workspace: workspace
    ) {}
    let end = model.end
    let task = Task { await model.load() }
    try await eventually("asked") {
      await demo.daemon.seen.contains { $0.path.hasPrefix("/drafts") }
    }
    let reading = model.reading
    model.end(of: reading, isVisible: true)
    await demo.daemon.letGo()
    await task.value
    guard case .decision = model.content else {
      Issue.record("not prepared")
      return
    }
    // The sheet draws a new end, and what the old one says comes too late.
    #expect(model.end != end)
    model.end(of: reading, isVisible: true)
    #expect(!model.wasReadToTheEnd && !model.canSign)
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
  }

  /// Dispatch and an unconfirmed result both come back as "sending". Only confirmation says "sent".
  @Test(arguments: [ActionState.dispatched, .unconfirmed, .confirmed])
  func aStalePrepareAfterDispatchDoesNotSuggestAnotherSend(_ action: ActionState) async throws {
    let (demo, workspace) = try await open(.empty)
    let state: DraftState = action == .confirmed ? .sent : .sending
    await demo.daemon.turn {
      $0.refusals["/drafts/dft_1/prepare"] = ErrorBody(
        code: .conflict, message: "draft conflict", retryable: false,
        details: ["rev": .integer(4), "state": .string(state.rawValue)])
    }
    let model = await draft(demo, workspace)
    guard case .refused(let why) = model.content else {
      Issue.record("the stale send was offered")
      return
    }
    if action == .confirmed {
      #expect(why == "A message from this draft was already sent.")
    } else {
      #expect(why == "A message from this draft may already be on its way. Check the conversation.")
    }
    await model.sign()
    #expect(!model.canSign && demo.vault.state.withLock { $0.prompts.isEmpty })
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(try await decisions(demo).isEmpty)
  }

  @Test func aTargetThatChangedOnTheWayIsShown() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn { daemon in
      daemon.alterPrepared = { $0.target["to"] = .array([.string("someone@else.example")]) }
    }
    let model = await draft(demo, workspace)
    guard case .decision(let approval, let differences) = model.content else {
      Issue.record("not prepared")
      return
    }
    #expect(differences == [.recipients])
    #expect(!model.canSign)
    await model.sign()
    #expect(try await decisions(demo).isEmpty)
    #expect(approval.content.target["to"] == .array([.string("someone@else.example")]))
  }

  @Test func anotherSenderRequiresAnotherTapAndCannotBeSigned() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn { daemon in
      daemon.alterPrepared = {
        $0.target["from"] = .object(["address": .string("other@example.com")])
      }
    }
    let model = await draft(demo, workspace)
    await model.load()
    await model.sign()
    guard case .refused = model.content else {
      Issue.record("the sender changed")
      return
    }
    #expect(!model.canSign)
    #expect(await demo.daemon.seen.filter { $0.path.hasPrefix("/drafts") }.count == 1)
    #expect(try await decisions(demo).isEmpty)
  }

  @Test func aTextThatChangedOnTheWayIsRefused() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn { daemon in
      daemon.alterPrepared = { $0.payloadSha256 = sha256Hex("another text") }
    }
    let model = await draft(demo, workspace)
    guard case .refused = model.content else {
      Issue.record("it was shown")
      return
    }
    #expect(!model.canSign)
  }

  /// The block goes out with the words, so it is read and signed with them.
  @Test func theSignatureBlockIsSignedWithTheText() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn { $0.signsDraftsWith = "Robin Vale" }
    for (block, isTaken) in [("Robin Vale", true), ("Robin Val", false), (nil, false)] {
      let request = SigningRequest.draft(
        draftId: "dft_1", rev: 3, target: .mail(Samples.mail), text: "Friday works.",
        signature: block)
      let model = SigningModel(SigningItem(request: request, card: nil), workspace: workspace) {}
      await model.load()
      #expect(model.approval?.payloadText == (isTaken ? "Friday works.\n\nRobin Vale" : nil))
    }
  }

  @Test func oneEditorOnePrepareAndOneOwnerDecision() async throws {
    let (demo, workspace) = try await open(.empty)
    let card = Samples().card(Samples.draft(signature: "Robin Vale", mayHaveGone: "Check Sent."))
    await demo.daemon.add(card: card)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    await demo.daemon.turn { daemon in
      daemon.keepsDraftsQuiet = true
      daemon.signsDraftsWith = "Robin Vale"
      daemon.alterPrepareAnswer = {
        $0.mayHaveGone = "Check Sent."
        $0.warnings = ["An invisible letter."]
        $0.flags = [.youReplied]
        $0.notes = [DraftNote(flag: .youReplied, text: "You wrote yesterday.")]
        $0.earlier = [EarlierCopy(id: "many:1", state: "unknown", at: 1, count: 4)]
      }
    }
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let draft = try DraftModule.model(card).draft
    var typing = DraftTyping(draft)
    typing.now.hidden = "hidden@example.com"
    typing.now.text = "  Friday works.  "
    let actions = typing.actions(card, CardStatus(), catalog: stage.catalog)
    let action = try #require(actions.first)
    await stage.perform(action.effect, card: card)
    let item = try #require(stage.signing)
    await stage.perform(action.effect, card: card)
    #expect(stage.signing?.id == item.id)
    let model = SigningModel(item, workspace: workspace) {}
    let task = Task { await model.run() }
    defer { task.cancel() }
    try await eventually("the answer is here") { model.approval != nil }
    await model.load()
    let approval = try #require(model.approval)
    #expect(approval.payloadText == "Friday works.\n\nRobin Vale")
    #expect(approval.content.target["bcc"] == .array([.string("hidden@example.com")]))
    #expect(approval.mayHaveGone == "Check Sent." && approval.warnings == ["An invisible letter."])
    #expect(approval.draftNotes.first?.text == "You wrote yesterday.")
    #expect(approval.earlier.first?.count == 4 && !model.canSign)
    #expect(try await decisions(demo).isEmpty)
    let mine = approval.actionId
    model.end(of: model.reading, isVisible: true)
    #expect(!model.canSign)
    await model.sign()

    // Prepare saves the edit first. Let the sheet see that card before the action reaches it.
    let target = typing.target(of: draft)
    await demo.daemon.update(card.id) {
      $0.body = Samples.draft(
        "Friday works.", target: target, rev: 4, signature: "Robin Vale", mayHaveGone: "Check Sent."
      )
    }
    try await eventually("the sheet saw the edit") { model.draftProgress == .saved }
    #expect(model.approval?.actionId == mine && !model.canSign)
    await model.sign()
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
    #expect(try await decisions(demo).isEmpty)

    await demo.daemon.update(card.id) {
      $0.body = Samples.draft(
        "Friday works.", target: target, rev: 4, state: .prepared, action: mine,
        signature: "Robin Vale", mayHaveGone: "Check Sent.")
    }
    try await eventually("the sheet saw its action") { model.canSign }
    await model.sign()
    await model.sign()
    try await eventually("one decision") { try await decisions(demo).count == 1 }
    let posted = try await decisions(demo)
    let authority = try #require(posted.first?.authority)
    guard case .approval(let body) = try parseSignedBody(authority.body, expected: [.approval])
    else {
      Issue.record("Missing signed decision")
      return
    }
    #expect(body.despite == ["many:1"] && body.actionId == mine)
    #expect(await demo.daemon.seen.filter { $0.path.hasSuffix("/prepare") }.count == 1)
    #expect(demo.vault.state.withLock { $0.prompts }.count == 1)
  }

  private func editedDraft(_ card: CardRecord, in workspace: Workspace) throws -> SigningModel {
    let draft = try DraftModule.model(card).draft
    let request = SigningRequest.draft(
      draftId: draft.draftId, rev: draft.rev, target: draft.target, text: "Friday works.")
    return SigningModel(SigningItem(request: request, card: card), workspace: workspace) {}
  }

  @Test(arguments: [Samples.draftText, "Friday works."], [true, false])
  func aRepeatedSendWaitsThroughTheThreadRefresh(_ original: String, floor: Bool) async throws {
    let note =
      floor
      ? DraftNote(flag: .threadMoved, text: "A new message came in yesterday.")
      : DraftNote(flag: .youReplied, text: "You wrote yesterday.")
    try await expectRepeatedSend(original, floor: floor, note: note)
  }

  @Test(arguments: [Samples.draftText, "Friday works."], [true, false])
  func aRepeatedSendWaitsWhenAnotherDraftRulesOutAGrant(_ original: String, floor: Bool)
    async throws
  {
    let note = DraftNote(flag: .otherDraft, text: "Sage has written another draft for this")
    try await expectRepeatedSend(original, floor: floor, note: note)
  }

  private func expectRepeatedSend(_ original: String, floor: Bool, note: DraftNote) async throws {
    let (demo, workspace) = try await open(.empty)
    let flags: [DraftFlag] = floor ? [.firstContact] : []
    guard
      case .draft(var previous) = Samples.draft(
        original, state: .prepared, flags: flags, action: "act_previous")
    else { throw CancellationError() }
    previous.grantMaySend = note.flag == .otherDraft
    let card = Samples().card(.draft(previous))
    await demo.daemon.turn { daemon in
      daemon.keepsDraftsQuiet = true
      daemon.alterPrepareAnswer = {
        $0.floor = floor
        $0.choices = floor ? [.once, .deny] : [.once, .never, .deny]
        $0.flags = flags + [note.flag]
        $0.notes = [note]
      }
    }
    await demo.daemon.add(card: card)
    let model = try editedDraft(card, in: workspace)
    let task = try await follow(model, demo)
    defer { task.cancel() }
    try await eventually("the new answer is here") { model.approval != nil }
    let approval = try #require(model.approval)
    #expect(approval.actionId != "act_previous" && approval.draftNotes == [note])
    #expect(model.hint?.key == "Read to the end to go on.")
    #if os(macOS)
      #expect(heardOnPage(model, in: workspace).contains { $0.contains(note.text) })
    #endif
    model.end(of: model.reading, isVisible: true)

    // The Mac reads the thread before taking back the previous proposal.
    await demo.daemon.update(card.id) {
      guard case .draft(var draft) = $0.body else { return }
      draft.flags = approval.draftFlags
      draft.notes = [note]
      if note.flag == .otherDraft {
        draft.grantMaySend = false
        draft.noGrant = .otherDraft
      }
      $0.body = .draft(draft)
    }
    try await eventually("the sheet saw the old action with the new warning") {
      guard case .draft(let current)? = model.card?.body else { return false }
      return current.notes == [note]
    }
    #expect(model.draftProgress == .waiting)
    try await expectWaiting()

    await demo.daemon.append(
      .actionState(ActionStateChanged(actionId: "act_previous", state: .superseded)),
      in: card.threadId)
    await demo.daemon.update(card.id) {
      guard case .draft(var draft) = $0.body else { return }
      (draft.state, draft.actionId) = (.open, nil)
      $0.body = .draft(draft)
    }
    try await eventually("the previous proposal was taken back") {
      guard case .draft(let current)? = model.card?.body else { return false }
      return current.state == .open && current.actionId == nil
    }
    #expect(model.draftProgress == .waiting)
    try await expectWaiting()

    if original != "Friday works." {
      await demo.daemon.update(card.id) {
        guard case .draft(var draft) = $0.body else { return }
        (draft.text, draft.rev, draft.state, draft.actionId) = ("Friday works.", 4, .open, nil)
        $0.body = .draft(draft)
      }
      try await eventually("the edit reached the sheet") { model.draftProgress == .saved }
      try await expectWaiting()
    }

    await demo.daemon.update(card.id) {
      guard case .draft(var draft) = $0.body else { return }
      (draft.state, draft.actionId) = (.prepared, approval.actionId)
      $0.body = .draft(draft)
    }
    try await eventually("the replacement is ready") { model.draftProgress == .prepared }
    #expect(model.hint == nil && model.canSign)
    #expect(model.canSignNever(isLive: true) == !floor)
    #expect(!model.canSignNever(isLive: false))
    await model.sign()
    try await eventually("one decision") { try await decisions(demo).map(\.decision) == [.once] }
    let paths = await demo.daemon.seen.filter { $0.path.hasSuffix("/decision") }.map(\.path)
    #expect(paths == ["/actions/\(approval.actionId)/decision"])

    func expectWaiting() async throws {
      #expect(model.approval == approval && model.wasReadToTheEnd)
      #expect(model.hint?.key == "Waiting for your Mac to finish preparing this message.")
      #expect(!model.canSign && !model.canSignNever(isLive: true))
      await model.sign()
      await model.never()
      #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
      #expect(try await workspace.store.outbox().isEmpty)
      #expect(try await decisions(demo).isEmpty)
    }
  }

  #if os(macOS)
    private func heardOnPage(_ model: SigningModel, in workspace: Workspace) -> [String] {
      let stage = Stage(host: workspace, catalog: Catalog(registrations))
      return Heard(
        VStack(alignment: .leading, spacing: 0) {
          SigningPage(model: model, stage: stage, workspace: workspace, bots: [])
        }
      ).words
    }

    @Test(arguments: [true, false])
    func bothFootersExplainTheWaitForTheDraft(floor: Bool) async throws {
      let (demo, workspace) = try await open(.empty)
      let flags: [DraftFlag] = floor ? [.firstContact] : []
      let card = Samples().card(Samples.draft(flags: flags))
      await demo.daemon.turn { daemon in
        daemon.keepsDraftsQuiet = true
        daemon.alterPrepareAnswer = {
          $0.floor = floor
          $0.flags = flags
          $0.choices = floor ? [.once, .deny] : [.once, .never, .deny]
        }
      }
      await demo.daemon.add(card: card)
      let model = try editedDraft(card, in: workspace)
      await model.load()
      model.end(of: model.reading, isVisible: true)
      #expect(!model.canSign && !model.canSignNever(isLive: true))
      let phone = Heard(SigningFoot(model: model, isLive: true, turn: { _ in }, toEnd: {}))
      let mac = Heard(
        MacSigning(model: model, isLive: true, now: workspace.now, turn: { _ in }) {
          Text("Friday works.")
        })
      for words in [phone.words, mac.words] {
        #expect(
          words.contains { $0.contains("Waiting for your Mac to finish preparing this message.") })
        #expect(words.contains { $0.contains("Never allow this") } == !floor)
      }
    }
  #endif

  @Test(arguments: [
    Samples.draft("Saturday works.", rev: 4),
    Samples.draft("Friday works.", rev: 5),
    Samples.draft("Friday works.", rev: 4, signature: "Robin Vale"),
  ])
  func aDifferentEditEndsTheSheetBeforeTheActionArrives(_ other: CardRecord.Body) async throws {
    try await expectRefusal(from: Samples.draft(), to: other)
  }

  @Test(arguments: [
    Samples.draft("Changed.", state: .prepared, flags: [.youReplied], action: "act_previous"),
    Samples.draft(state: .prepared, flags: [.threadMoved], action: "act_other"),
    Samples.draft(state: .prepared, flags: [.threadMoved], action: "act_previous", held: true),
  ])
  func aThreadRefreshCannotHideAnotherChange(_ other: CardRecord.Body) async throws {
    try await expectRefusal(
      from: Samples.draft(state: .prepared, action: "act_previous"), to: other)
  }

  @Test func anotherDraftCannotHideAnUnrelatedGrantChange() async throws {
    guard case .draft(var previous) = Samples.draft(state: .prepared, action: "act_previous")
    else { throw CancellationError() }
    previous.grantMaySend = true
    var changed = previous
    changed.flags.append(.otherDraft)
    changed.grantMaySend = false
    changed.noGrant = .lint
    try await expectRefusal(from: .draft(previous), to: .draft(changed))
  }

  private func expectRefusal(from original: CardRecord.Body, to other: CardRecord.Body) async throws
  {
    let (demo, workspace) = try await open(.empty)
    let card = Samples().card(original)
    await demo.daemon.turn { $0.keepsDraftsQuiet = true }
    await demo.daemon.add(card: card)
    let model = try editedDraft(card, in: workspace)
    let task = try await follow(model, demo)
    defer { task.cancel() }
    try await eventually("made ready") { model.approval != nil }
    await demo.daemon.update(card.id) { $0.body = other }
    try await eventually("another edit ends this send") {
      if case .refused = model.content { true } else { false }
    }
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
    #expect(try await decisions(demo).isEmpty)
  }

  @Test func aDifferentPrepareEvenAtTheSameRevisionEndsTheSheet() async throws {
    let (demo, workspace) = try await open(.empty)
    let card = Samples().card(Samples.draft())
    await demo.daemon.add(card: card)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    let actions = Catalog(registrations).actions(card, CardStatus())
    guard case .sign(let request)? = actions.first(where: { $0.id == "send" })?.effect else {
      Issue.record("No Send")
      return
    }
    let model = SigningModel(SigningItem(request: request, card: card), workspace: workspace) {}
    let task = Task { await model.run() }
    defer { task.cancel() }
    try await eventually("this action reached the sheet") { model.draftProgress == .prepared }
    await demo.daemon.update(card.id) {
      $0.body = Samples.draft(state: .prepared, action: "act_other")
    }
    try await eventually("the other device replaced this send") {
      if case .refused = model.content { true } else { false }
    }
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(try await decisions(demo).isEmpty)
  }

  @Test(arguments: [false, true])
  func anEditCanKeepThePreviousWriterUntilPreparationFinishes(repeated: Bool) async throws {
    let (demo, workspace) = try await open(.empty)
    let old = DraftNote(flag: .otherDraft, text: "Sage has written another draft for this")
    let final = DraftNote(flag: .otherDraft, text: "Poppy has written another draft for this")
    guard
      case .draft(var original) = Samples.draft(
        state: repeated ? .prepared : .open, flags: [.otherDraft],
        action: repeated ? "act_previous" : nil)
    else { throw CancellationError() }
    original.notes = [old]
    let card = Samples().card(.draft(original))
    await demo.daemon.turn { daemon in
      daemon.keepsDraftsQuiet = true
      daemon.alterPrepareAnswer = {
        $0.floor = false
        $0.choices = [.once, .never, .deny]
        $0.flags = [.otherDraft]
        $0.notes = [final]
      }
    }
    await demo.daemon.add(card: card)
    let model = try editedDraft(card, in: workspace)
    let task = try await follow(model, demo)
    defer { task.cancel() }
    try await eventually("the proposal was returned") { model.approval != nil }
    let approval = try #require(model.approval)
    model.end(of: model.reading, isVisible: true)
    await demo.daemon.update(card.id) {
      guard case .draft(var draft) = $0.body else { return }
      (draft.text, draft.rev, draft.state, draft.actionId) = ("Friday works.", 4, .open, nil)
      $0.body = .draft(draft)
    }
    try await eventually("the edit with the old writer arrived") { model.draftProgress == .saved }
    #expect(model.approval == approval && approval.draftNotes == [final])
    #expect(!model.canSign && !model.canSignNever(isLive: true))
    await model.sign()
    await model.never()
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
    #expect(try await workspace.store.outbox().isEmpty)

    await demo.daemon.update(card.id) {
      guard case .draft(var draft) = $0.body else { return }
      (draft.state, draft.actionId, draft.notes) = (.prepared, approval.actionId, [final])
      $0.body = .draft(draft)
    }
    try await eventually("only the final proposal can be signed") { model.canSign }
    #expect(model.approval == approval && model.canSignNever(isLive: true))
  }

  @Test(arguments: [false, true], [false, true])
  func aSnapshotSettlesAMissingPreparedEcho(edited: Bool, stillPrepared: Bool) async throws {
    let (demo, workspace) = try await open(.empty)
    let card = Samples().card(
      Samples.draft(edited ? Samples.draftText : "Friday works.", flags: []))
    await demo.daemon.turn { daemon in
      daemon.keepsDraftsQuiet = true
      daemon.alterPrepareAnswer = {
        $0.floor = false
        $0.choices = [.once, .never, .deny]
      }
    }
    await demo.daemon.add(card: card)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    let model = try editedDraft(card, in: workspace)
    await model.load()
    let approval = try #require(model.approval)
    model.end(of: model.reading, isVisible: true)
    var task: Task<Void, Never>?
    defer { task?.cancel() }
    if edited {
      task = Task { await model.run() }
      await demo.daemon.update(card.id) {
        $0.body = Samples.draft("Friday works.", rev: 4, flags: [])
      }
      try await eventually("the sheet saw the edit") { model.draftProgress == .saved }
    }
    #expect(!model.canSign && !model.canSignNever(isLive: true))

    // The snapshot can arrive before observation starts, or while the sheet waits on the
    // identical saved edit. It contains no history of the competitor or the supersession.
    var latest = card
    latest.body = Samples.draft(
      "Friday works.", rev: edited ? 4 : 3, state: stillPrepared ? .prepared : .open,
      flags: [], action: stillPrepared ? approval.actionId : nil)
    let link = try await workspace.store.link()
    let snapshot = Snapshot(
      epoch: link.epoch, seq: link.lastSeq + 10, stateSeq: link.stateSeq, ledgerN: link.ledgerN,
      missed: [], nextExpectedAt: .null, threads: await demo.daemon.threads, messages: [], bots: [],
      inbox: InboxChanged(counts: [:], badge: 0), cards: [latest], runs: [], state: [], next: .null)
    try await workspace.store.replace(with: snapshot)
    if !edited { task = Task { await model.run() } }
    if stillPrepared {
      try await eventually("the snapshot confirms the proposal") { model.canSign }
      #expect(model.approval == approval && model.canSignNever(isLive: true))
    } else {
      try await eventually("the snapshot ends the wait") { model.draftProgress == .withdrawn }
      guard case .refused = model.content else {
        Issue.record("Still waiting for Send")
        return
      }
      #expect(!model.canSign && !model.canSignNever(isLive: true))
      await model.sign()
      await model.never()
      #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
      #expect(try await workspace.store.outbox().isEmpty)
      #expect(try await decisions(demo).isEmpty)
    }
  }

  @Test(arguments: [false, true], [false, true])
  func aReopenedDraftRequiresReviewWithOrWithoutThePreparedEcho(echo: Bool, edited: Bool)
    async throws
  {
    let (demo, workspace) = try await open(.empty)
    let first = DraftNote(flag: .otherDraft, text: "Sage has written another draft for this")
    let next = DraftNote(flag: .otherDraft, text: "Poppy has written another draft for this")
    guard case .draft(var original) = Samples.draft(edited ? Samples.draftText : "Friday works.")
    else { throw CancellationError() }
    if edited {
      original.flags.append(.otherDraft)
      original.notes = [first]
    }
    let card = Samples().card(.draft(original))
    await demo.daemon.turn { [original] daemon in
      daemon.keepsDraftsQuiet = !echo
      daemon.alterPrepareAnswer = {
        $0.floor = false
        $0.choices = [.once, .never, .deny]
        $0.flags = original.flags
        $0.notes = original.notes
      }
    }
    await demo.daemon.add(card: card)
    let model = try editedDraft(card, in: workspace)
    let task = try await follow(model, demo)
    defer { task.cancel() }
    try await eventually("the proposal was returned") { model.approval != nil }
    if echo {
      try await eventually("the prepared card arrived") { model.draftProgress == .prepared }
    }
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign == echo && model.canSignNever(isLive: true) == echo)

    // Only the final card may survive coalescing. Neither an action event nor an edit is needed.
    await demo.daemon.update(card.id) {
      guard case .draft(var draft) = $0.body else { return }
      (draft.state, draft.actionId) = (.open, nil)
      (draft.text, draft.rev) = ("Friday works.", edited ? 4 : 3)
      if !edited { draft.flags.append(.otherDraft) }
      draft.notes = [next]
      $0.body = .draft(draft)
    }
    try await eventually("the sheet asks for fresh review") {
      if case .refused(let why) = model.content {
        return why.contains("another draft for this conversation")
          && why.contains("check the draft again")
      }
      return false
    }
    model.end(of: model.reading, isVisible: true)
    #expect(!model.canSign && !model.canSignNever(isLive: true))
    await model.sign()
    await model.never()
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(try await decisions(demo).isEmpty)
  }

  @Test(arguments: [false, true])
  func withdrawingOnlyTheReturnedActionEndsTheSheet(duringPrompt: Bool) async throws {
    let (demo, workspace) = try await open(.empty)
    let first = DraftNote(flag: .otherDraft, text: "Sage has written another draft for this")
    let next = DraftNote(flag: .otherDraft, text: "Poppy has written another draft for this")
    guard
      case .draft(var previous) = Samples.draft(
        "Friday works.", state: .prepared, flags: [.otherDraft], action: "act_previous")
    else { throw CancellationError() }
    previous.notes = [first]
    let card = Samples().card(.draft(previous))
    await demo.daemon.turn { daemon in
      daemon.keepsDraftsQuiet = true
      daemon.alterPrepareAnswer = {
        $0.flags = [.otherDraft]
        $0.notes = [next]
      }
    }
    await demo.daemon.add(card: card)
    let model = try editedDraft(card, in: workspace)
    let task = try await follow(model, demo)
    defer { task.cancel() }
    try await eventually("the proposal was returned") { model.approval != nil }
    let action = try #require(model.approval?.actionId)
    let withdrawn = ActionStateChanged(actionId: action, state: .superseded)
    // The previous proposal can reopen with its old note before the new name arrives.
    await demo.daemon.update(card.id) {
      guard case .draft(var draft) = $0.body else { return }
      (draft.state, draft.actionId) = (.open, nil)
      $0.body = .draft(draft)
    }
    try await eventually("the old proposal reopened") {
      guard case .draft(let current)? = model.card?.body else { return false }
      return current.state == .open
    }
    #expect(model.approval?.draftNotes == [next] && model.draftProgress == .waiting)
    if duringPrompt {
      await demo.daemon.update(card.id) {
        guard case .draft(var draft) = $0.body else { return }
        (draft.state, draft.actionId, draft.notes) = (.prepared, action, [next])
        $0.body = .draft(draft)
      }
      try await eventually("the prepared card arrived") { model.draftProgress == .prepared }
      model.end(of: model.reading, isVisible: true)
      demo.vault.state.withLock {
        $0.whileAsked = {
          let event = await demo.daemon.append(.actionState(withdrawn), in: card.threadId)
          for await link in workspace.store.observeLink() where link.lastSeq >= event.seq { break }
        }
      }
      await model.sign()
    } else {
      await demo.daemon.append(.actionState(withdrawn), in: card.threadId)
    }
    try await eventually("the proposal ended without a card change") {
      if case .refused(let why) = model.content {
        why.contains("check the draft again")
      } else {
        false
      }
    }
    #expect(!model.canSign && !model.isDone)
    #expect(demo.vault.state.withLock { $0.prompts.count } == (duringPrompt ? 1 : 0))
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(try await decisions(demo).isEmpty)
  }

  @Test(arguments: [false, true], [false, true])
  func anotherDraftRequiresFreshReview(duringPrompt: Bool, replacingNote: Bool) async throws {
    let (demo, workspace) = try await open(.empty)
    let first = DraftNote(flag: .otherDraft, text: "Sage has written another draft for this")
    let next = DraftNote(flag: .otherDraft, text: "Poppy has written another draft for this")
    func prepareWithWarnings(from draft: DraftCard) async {
      await demo.daemon.turn { daemon in
        daemon.alterPrepareAnswer = {
          $0.flags = draft.flags
          $0.notes = draft.notes
        }
      }
    }
    guard case .draft(var original) = Samples.draft() else { throw CancellationError() }
    if replacingNote {
      original.flags.append(.otherDraft)
      original.notes = [first]
    }
    let card = Samples().card(.draft(original))
    await prepareWithWarnings(from: original)
    await demo.daemon.add(card: card)
    let model = try editedDraft(card, in: workspace)
    let task = try await follow(model, demo)
    defer { task.cancel() }
    try await eventually("the draft is ready") { model.draftProgress == .prepared }
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    let prepared = try #require(model.card)
    var changed = try DraftModule.model(prepared).draft
    if !replacingNote { changed.flags.append(.otherDraft) }
    changed.notes = [next]
    let body = CardRecord.Body.draft(changed)
    if duringPrompt {
      demo.vault.state.withLock {
        $0.whileAsked = {
          await demo.daemon.update(card.id) { $0.body = body }
          for await now in workspace.store.observeCard(card.id) where now?.body == body { break }
        }
      }
    } else {
      await demo.daemon.update(card.id) { $0.body = body }
      try await eventually("the sheet saw the competing draft") { model.card?.body == body }
    }
    await model.sign()
    guard case .refused(let why) = model.content else {
      Issue.record("the previous confirmation still stands")
      return
    }
    #expect(why.contains("another draft for this conversation"))
    #if os(macOS)
      #expect(heardOnPage(model, in: workspace).contains { $0.contains(why) })
    #endif
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(!model.canSign && !model.isDone)
    #expect(demo.vault.state.withLock { $0.prompts.count } == (duringPrompt ? 1 : 0))
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(try await decisions(demo).isEmpty)

    // Only a fresh preparation shows the new warning and can be signed after another reading.
    await prepareWithWarnings(from: changed)
    let updated = try #require(model.card)
    let fresh = try editedDraft(updated, in: workspace)
    let again = try await follow(fresh, demo)
    defer { again.cancel() }
    try await eventually("the new draft is ready") { fresh.draftProgress == .prepared }
    #expect(fresh.approval?.draftNotes == [next] && !fresh.canSign)
    #if os(macOS)
      let words = heardOnPage(fresh, in: workspace)
      #expect(words.contains { $0.contains(next.text) })
    #endif
    fresh.end(of: fresh.reading, isVisible: true)
    #expect(fresh.canSign)
    await fresh.sign()
    try await eventually("only the new approval was submitted") {
      try await decisions(demo).count == 1
    }
    let action = try #require(fresh.approval?.actionId)
    #expect(action != changed.actionId)
    #expect(await demo.daemon.seen.contains { $0.path == "/actions/\(action)/decision" })
  }

  @Test(arguments: [false, true])
  func aCancellationOrNewThreadWarningDuringThePromptStopsTheSend(_ newWarning: Bool) async throws {
    let (demo, workspace) = try await open(.empty)
    let card = Samples().card(Samples.draft())
    await demo.daemon.add(card: card)
    let model = try editedDraft(card, in: workspace)
    let task = try await follow(model, demo)
    defer { task.cancel() }
    try await eventually("the edit has its action") { model.draftProgress == .prepared }
    model.end(of: model.reading, isVisible: true)
    let action = try #require(model.approval?.actionId)
    let changed =
      newWarning
      ? Samples.draft(
        "Friday works.", rev: 4, state: .prepared, flags: [.youReplied], action: action)
      : Samples.draft("Friday works.", rev: 4)
    demo.vault.state.withLock {
      $0.whileAsked = {
        await demo.daemon.update(card.id) { $0.body = changed }
        for await now in workspace.store.observeCard(card.id) where now?.body == changed { break }
      }
    }
    await model.sign()
    guard case .refused = model.content else {
      Issue.record("the changed send is still offered")
      return
    }
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(try await decisions(demo).isEmpty)
  }
}

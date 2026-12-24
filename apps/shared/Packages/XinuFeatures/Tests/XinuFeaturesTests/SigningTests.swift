import Foundation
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
    model.end(isVisible: true)
    #expect(model.canSign)
    await model.sign()
    #expect(isClosed())
    try await eventually("one decision") { try await decisions(demo).count == 1 }
    let sent = try await decisions(demo)[0]
    #expect(sent.decision == .once)
    #expect(sent.grant == nil)
    #expect(demo.vault.state.withLock { $0.prompts } == ["Send a mail"])
  }

  @Test func aFloorCardOffersNoStandingPermission() async throws {
    let (_, model, _) = try await sheet { $0.floorApproval() }
    #expect(model.standingChoices == [.once])
    model.choice = .always
    #expect(model.grant == nil)
    model.end(isVisible: true)
    #expect(!model.canSign)
  }

  @Test func alwaysSignsBothWithOneFace() async throws {
    let (demo, model, _) = try await sheet { $0.approval(covers: [.tainted]) }
    model.end(isVisible: true)
    model.end(isVisible: false)
    model.choice = .always
    #expect(!model.canSign, "there is more to read now")
    #expect(model.covering.isEmpty)
    model.set(.disclosure, true)
    #expect(model.covering.isEmpty, "it was not offered")
    model.set(.tainted, true)
    model.end(isVisible: true)
    await model.sign()
    #expect(model.problem == nil)
    try await eventually("one decision") { try await decisions(demo).count == 1 }
    let grant = try #require(try await decisions(demo)[0].grant)
    guard case .grant(let body) = try parseSignedBody(grant.body, expected: [.grant]) else {
      Issue.record("no grant")
      return
    }
    #expect(body.coversTainted)
    #expect(!body.coversDisclosure)
    #expect(body.scope == .standing)
    #expect(demo.vault.state.withLock { $0.prompts.count } == 1)
  }

  @Test func aClosedFaceChangesNothing() async throws {
    let (demo, model, isClosed) = try await sheet { $0.floorApproval() }
    model.end(isVisible: true)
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
      model.end(isVisible: true)
      return model
    }
    #expect(await model(digest: sha256Hex(Samples.diff)).canSign)
    #expect(await model(digest: sha256Hex("another text")).canSign == false)
  }

  @Test func aChangeOfTheRulesIsDroppedWithoutAFace() async throws {
    let (demo, workspace) = try await open(.empty)
    var isClosed = false
    let body = OwnerBody.policy(
      OwnerPolicy(
        expiresAt: 0, epoch: 1, deviceId: "", nonce: "", pendingId: "prp_1",
        diffDigest: sha256Hex(Samples.diff), policyVersion: 3))
    let model = SigningModel(
      SigningItem(request: .owner(body), card: nil), workspace: workspace
    ) { isClosed = true }
    await model.load()
    await model.decline()
    #expect(isClosed && model.problem == nil)
    #expect(
      await demo.daemon.seen.last { $0.method == "POST" }?.path == "/policy/pending/prp_1/decline")
    #expect(demo.vault.state.withLock { $0.prompts.isEmpty })
  }

  @Test func automationsAreNamedWithTheirDigests() {
    let items = [
      AutomationRef(
        bot: "sage", slug: "morning", version: 4, digest: String(repeating: "a", count: 64))
    ]
    let body = OwnerBody.automation(
      OwnerAutomation(
        expiresAt: 0, epoch: 1, deviceId: "", nonce: "", purpose: .enable, items: items))
    #expect(OwnerWords.automations(body) == items)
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
    model.end(isVisible: true)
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
    #expect(approval.content.target["to"] == .array([.string("someone@else.example")]))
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
}

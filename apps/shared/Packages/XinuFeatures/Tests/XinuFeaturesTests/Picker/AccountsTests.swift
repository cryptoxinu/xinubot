import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// Several accounts at one company: what each has left, and who goes on when one is at its limit (R-148).
@MainActor @Suite struct AccountsTests {
  private func use(
    _ status: ModelAccountStatus = .available, _ change: (inout ModelAccountUse) -> Void = { _ in }
  ) -> ModelAccountUse {
    var use = ModelAccountUse(
      status: status, words: "82% left", requests: 0, inputTokens: 0, outputTokens: 0, costMicro: 0)
    change(&use)
    return use
  }

  private func body(_ seen: Seen) throws -> JSONObject {
    try JSONDecoder().decode(JSONObject.self, from: seen.body)
  }

  // MARK: Words

  @Test func whatWasUsedThisMonth() {
    #expect(PickerWords.month(use()) == "Not used this month.")
    let plan = use {
      ($0.requests, $0.inputTokens, $0.outputTokens) = (1, 900, 100)
    }
    #expect(PickerWords.month(plan) == "This month: 1 request, 900 tokens read and 100 written.")
    let key = use {
      ($0.requests, $0.inputTokens, $0.outputTokens, $0.costMicro) = (42, 900, 100, 3_100_000)
    }
    #expect(
      PickerWords.month(key) == "This month: 42 requests, 900 tokens read and 100 written, $3.10.")
  }

  @Test func whenASignInEnds() {
    let now = Date(millis: 1_800_000_000_000)
    #expect(PickerWords.ends(use(), now: now) == nil)
    #expect(PickerWords.ends(use { $0.authExpiresAt = now.millis }, now: now) == nil)
    let later = now.addingTimeInterval(3 * 86_400)
    #expect(
      PickerWords.ends(use { $0.authExpiresAt = later.millis }, now: now)
        == "Its sign-in ends \(ConnectionWords.day(later)).")
  }

  @Test func theCardSaysHowItSwitches() async throws {
    #expect(PickerWords.signIns(nil) == "Your plans and keys")
    let model = try await PickerScene("models_accounts").signIn().model
    #expect(PickerWords.signIns(model.answer?.accounts) == "4 accounts, manual switching")
    await model.choose(.automatic)
    #expect(PickerWords.signIns(model.answer?.accounts) == "4 accounts, automatic switching")
  }

  // MARK: Manual and Automatic

  /// A Mac from before it, and one account at each company, look as they always did.
  @Test func withoutAccountsNothingIsAdded() async throws {
    let model = try await PickerScene().signIn().model
    #expect(model.answer?.accounts == nil && model.loose.isEmpty)
    #expect(model.answer?.newDoors == model.answer?.doors)
  }

  @Test func theOwnerPicksHowItSwitches() async throws {
    let scene = try await PickerScene("models_accounts")
    let model = await scene.signIn().model
    #expect(model.answer?.accounts?.switching == .manual)
    // The one that is picked already asks the Mac nothing.
    await model.choose(.manual)
    #expect(await scene.asked("/models/automatic").isEmpty)
    await model.choose(.automatic)
    let sent = try #require(await scene.asked("/models/automatic").first)
    #expect(try body(sent)["switching"] == .string("automatic"))
    #expect(model.answer?.accounts?.switching == .automatic && model.problem == nil)
    await model.choose(.manual)
    #expect(model.answer?.accounts?.switching == .manual)
  }

  @Test func whileOneRestsTheOwnerIsOfferedTheOther() async throws {
    let scene = try await PickerScene("models_accounts")
    let model = await scene.signIn().model
    let claude = try #require(model.answer?.accounts?.groups.first)
    #expect(model.signIns(of: claude).map(\.label) == ["Claude Personal", "Claude Backup"])
    #expect(model.next(in: claude)?.id == "acc_backup")
    // With Automatic there is nothing to tap.
    await model.choose(.automatic)
    #expect(model.next(in: claude) == nil)
    await model.choose(.manual)
    await model.use("acc_backup")
    let sent = try #require(await scene.asked("/models/automatic").last)
    #expect(try body(sent)["firstAccount"] == .string("acc_backup"))
    #expect(model.signIn("acc_backup")?.account?.role == .active)
    #expect(model.signIn("acc_personal")?.account?.role == .backup)
    #expect(model.next(in: claude) == nil)
  }

  /// One that the owner has not allowed anywhere is no offer, as it would answer nobody.
  @Test func oneThatNobodyMayUseIsNotOffered() async throws {
    let scene = try await PickerScene("models_accounts")
    scene.demo.models.turn { $0.signIns[1].spaces = [] }
    let model = await scene.signIn().model
    let claude = try #require(model.answer?.accounts?.groups.first)
    #expect(model.next(in: claude) == nil)
  }

  // MARK: One of them

  @Test func anotherAccountHasANameOfItsOwn() async throws {
    let scene = try await PickerScene("models_accounts")
    let flow = await scene.signIn(through: "claude-plan")
    #expect(flow.isAnother)
    #expect(flow.model.answer?.newDoors.contains { $0.id == "claude-plan" } == false)
    flow.name = " Claude Work "
    await flow.open()
    let sent = try #require(await scene.asked("/models/doors/claude-plan").first)
    #expect(try body(sent)["label"] == .string("Claude Work"))
    #expect(flow.model.answer?.signIns.count == 5)
    #expect(flow.model.loose.map(\.label) == ["Claude Work"])
    let first = await scene.signIn(through: "antigravity-plan")
    #expect(!first.isAnother)
  }

  @Test func aNewNameLeavesTheOthersAlone() async throws {
    let scene = try await PickerScene("models_accounts")
    let flow = await scene.signIn("acc_backup")
    flow.beginRename()
    #expect(flow.page == .name && flow.name == "Claude Backup")
    flow.name = "claude personal"
    await flow.rename()
    #expect(flow.problem == "Another sign-in has this name already.")
    #expect(await scene.asked("/models/sign-ins/acc_backup").isEmpty)
    flow.name = "Claude Evening"
    await flow.rename()
    #expect(flow.page == .start && flow.problem == nil)
    #expect(flow.signIn?.label == "Claude Evening")
    #expect(flow.model.signIn("acc_personal")?.label == "Claude Personal")
  }

  /// A pause takes a tap, and its end a signature. The other account goes on meanwhile.
  @Test func aPauseIsForOneAndEndsWithASignature() async throws {
    let scene = try await PickerScene("models_accounts")
    let flow = await scene.signIn("acc_personal")
    await flow.pause()
    #expect(flow.signIn?.state == .paused && flow.signIn?.account?.status == .paused)
    #expect(flow.model.signIn("acc_backup")?.account?.status == .available)
    await flow.resume()
    #expect(flow.isDone && flow.problem == nil)
    flow.closed()
    let policy = try await scene.policy()
    try await scene.workspace.submit(.policy(policy), reason: "Confirm")
    await flow.model.load()
    #expect(flow.signIn?.state == .works)
  }

  @Test func oneIsTakenAwayAndTheOtherStays() async throws {
    let scene = try await PickerScene("models_accounts")
    let flow = await scene.signIn("acc_backup")
    await flow.remove()
    #expect(flow.isDone)
    #expect(flow.model.answer?.accounts?.groups.first?.accounts == ["acc_personal"])
    #expect(flow.model.signIn("acc_personal")?.label == "Claude Personal")
  }
}

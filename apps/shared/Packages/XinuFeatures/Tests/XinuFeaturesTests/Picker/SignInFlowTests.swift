import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// A sign-in at the company of a model, from its door to its end.
@MainActor @Suite struct SignInFlowTests {
  // MARK: A key

  @Test func aKeyGoesToTheMacAndStaysNowhere() async throws {
    let scene = try await PickerScene("models_none")
    let flow = await scene.signIn(through: "claude-key")
    #expect(!flow.canOpen)
    flow.key = "  good-key\n"
    #expect(flow.canOpen)
    await flow.open()
    #expect(flow.key.isEmpty && flow.problem == nil)
    let signIn = try #require(flow.signIn)
    #expect(signIn.state == .works && flow.page == .allow)
    let place = try #require(signIn.keyName)
    let sent = try #require(await scene.asked("/secrets/\(place)").first)
    let body = try JSONDecoder().decode(JSONObject.self, from: sent.body)
    #expect(body["value"] == .string("good-key"))
    // The door hears nothing of the key.
    let opened = try #require(await scene.asked("/models/doors/claude-key").first)
    #expect(!String(decoding: opened.body, as: UTF8.self).contains("good-key"))
  }

  /// The sign-in is there already, so another key goes to the same one.
  @Test func aRefusedKeyIsReplacedInTheSameSignIn() async throws {
    let scene = try await PickerScene("models_none")
    let flow = await scene.signIn(through: "openai-key")
    flow.key = "worn-out"
    await flow.open()
    #expect(flow.page == .key && flow.signIn?.state == .needsKey)
    #expect(flow.problem?.hasPrefix("OpenAI did not take this key.") == true)
    // The same key again would bring the same answer.
    #expect(flow.key.isEmpty)
    flow.key = "good-key"
    #expect(flow.problem == nil)
    await flow.handOver()
    #expect(flow.page == .allow)
    #expect(await scene.asked("/models/doors/openai-key").count == 1)
    #expect(flow.model.answer?.signIns.count == 1)
  }

  /// A company shows its key only once, so it stays in the field when it could not be tried.
  @Test func aKeyThatCouldNotBeTriedStaysInTheField() async throws {
    let scene = try await PickerScene()
    scene.demo.models.turn { $0.isSilent = true }
    let flow = await scene.signIn("acc_claude")
    flow.show(.key)
    flow.key = "good-key"
    await flow.handOver()
    #expect(flow.page == .key && flow.key == "good-key")
    #expect(flow.problem?.hasPrefix("Claude did not answer, so this key was not tried") == true)
    #expect(flow.signIn?.state == .works)
    scene.demo.models.turn { $0.isSilent = false }
    await flow.handOver()
    #expect(flow.problem == nil && flow.key.isEmpty)
  }

  @Test func aKeyIsForgottenByItself() async throws {
    let scene = try await PickerScene()
    let flow = SignInFlow(
      "acc_claude", model: SignInsModel(host: scene.workspace), stage: scene.stage,
      forget: .milliseconds(5))
    flow.key = "left behind"
    try await eventually("gone") { flow.key.isEmpty }
  }

  /// From a Mac where nothing is signed in to bots that can answer: one key and one signature.
  @Test func aNewMacCanAnswerAfterOneSignature() async throws {
    let (demo, workspace) = try await open(.fresh)
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let setUp = SetUpModel()
    await setUp.read(from: workspace)
    #expect(!setUp.isDone(.modelKey))
    let flow = SignInFlow(
      door: "claude-key", model: SignInsModel(host: workspace), stage: stage)
    await flow.model.load()
    flow.key = "good-key"
    await flow.open()
    flow.doesNotTrain = true
    await flow.allow()
    #expect(flow.isDone && flow.problem == nil)
    #expect(await demo.daemon.settings.answers.isEmpty)
    flow.closed()
    try await eventually("the sheet of the signature") { stage.signing != nil }
    guard case .owner(.policy(let policy))? = stage.signing?.request else {
      Issue.record("not a change of the rules")
      return
    }
    try await workspace.submit(.policy(policy), reason: "Confirm")
    await setUp.read(from: workspace)
    #expect(setUp.isDone(.modelKey))
    let answer = try await workspace.modelPicker(PickerPlace.everyone.query)
    #expect(PickerWords.short(answer) == "Automatic")
  }

  @Test func aKeyThatIsKeptAsideSaysSo() async throws {
    let scene = try await PickerScene("models_none")
    scene.demo.models.turn { $0.keepsAside = true }
    let flow = await scene.signIn(through: "claude-key")
    flow.key = "good-key"
    await flow.open()
    #expect(flow.page == .aside && flow.key.isEmpty)
  }

  /// A key that is typed does not outlive the look at its page.
  @Test func aTypedKeyGoesWithItsPage() async throws {
    let scene = try await PickerScene()
    let flow = await scene.signIn("acc_claude")
    for leave in [{ flow.show(.start) }, { flow.drop() }, { flow.closed() }] {
      flow.show(.key)
      flow.key = "good-key"
      leave()
      #expect(flow.key.isEmpty)
    }
    #expect(await scene.asked("/secrets/provider.anthropic.acc_claude").isEmpty)
  }

  // MARK: An address

  @Test func anotherAddressNeedsNoKeyAndSaysWhatIsWrong() async throws {
    let scene = try await PickerScene("models_none")
    let flow = await scene.signIn(through: "address")
    #expect(flow.mayHaveNoKey)
    (flow.name, flow.address, flow.hasKey) = ("Kitchen", "http://models.example.com", false)
    await flow.open()
    #expect(flow.problem == "Your Mac did not take this: an address begins with https.")
    #expect(flow.signIn == nil)
    flow.address = "https://models.example.com/v1"
    await flow.open()
    #expect(flow.problem == nil && flow.signIn?.label == "Kitchen")
    let sent = try #require(await scene.asked("/models/doors/address").last)
    let body = try JSONDecoder().decode(JSONObject.self, from: sent.body)
    #expect(body["withoutKey"] == .bool(true))
  }

  // MARK: A plan

  @Test func aPlanIsSignedInElsewhereAndThenAllowed() async throws {
    let scene = try await PickerScene("models_none")
    let flow = await scene.signIn(through: "openai-plan")
    await flow.open()
    #expect(flow.signIn?.state == .waiting && flow.signIn?.userCode != nil)
    let follow = Task { await flow.follow() }
    defer { follow.cancel() }
    try await eventually("somebody has signed in") { flow.page == .allow }
    #expect(flow.signIn?.state == .works && flow.signIn?.userCode == nil)

    // Neither of its two questions can be left without a yes.
    #expect(!flow.canAllow)
    flow.doesNotTrain = true
    #expect(!flow.canAllow)
    flow.hasNoExtraUse = true
    #expect(flow.canAllow)
    await flow.allow()
    #expect(flow.isDone && scene.stage.signing == nil)
    flow.closed()
    let policy = try await scene.policy()
    let asked = try #require(scene.demo.models.turn { $0.asked[policy.pendingId] })
    #expect(asked.every == true && asked.trainsNot == true && asked.noExtraUse == true)
    #expect(asked.models == nil && asked.spaces == ["personal"])

    #expect(flow.signIn?.spaces?.isEmpty == true)
    try await scene.workspace.submit(.policy(policy), reason: "Confirm")
    await flow.model.load()
    #expect(flow.signIn?.spaces == ["personal"])
  }

  /// The page of this plan shows a code, which goes to the Mac and stays nowhere here.
  @Test func aPlanTakesTheCodeOfItsPage() async throws {
    let scene = try await PickerScene("models_none")
    let flow = await scene.signIn(through: "claude-plan")
    await flow.open()
    #expect(flow.signIn?.takesCode == true && flow.signIn?.userCode == nil)
    let id = try #require(flow.signIn?.id)
    await flow.handIn()
    #expect(await scene.asked("/models/sign-ins/\(id)").count == 1)

    flow.code = "good"
    await flow.handIn()
    #expect(flow.code.isEmpty && flow.signIn?.state == .waiting)
    #expect(flow.signIn?.text == "That code did not fit. Copy all of it from the page once more")

    flow.code = " good#code\n"
    await flow.handIn()
    #expect(flow.code.isEmpty && flow.problem == nil && flow.signIn?.takesCode == nil)
    let sent = try #require(await scene.asked("/models/sign-ins/\(id)").last)
    let body = try JSONDecoder().decode(JSONObject.self, from: sent.body)
    #expect(body["act"] == .string("code") && body["code"] == .string("good#code"))

    let follow = Task { await flow.follow() }
    defer { follow.cancel() }
    try await eventually("the code was looked at") { flow.page == .allow }
    #expect(flow.signIn?.state == .works)
  }

  @Test func aTypedCodeGoesWithItsPage() async throws {
    let scene = try await PickerScene("models_none")
    let flow = await scene.signIn(through: "claude-plan")
    await flow.open()
    for leave in [{ flow.show(.removal) }, { flow.drop() }, { flow.closed() }] {
      flow.show(.start)
      flow.code = "good#code"
      leave()
      #expect(flow.code.isEmpty)
    }
  }

  @Test func aPlanCanBeGivenUp() async throws {
    let scene = try await PickerScene("models_none")
    let flow = await scene.signIn(through: "claude-plan")
    await flow.open()
    #expect(flow.signIn?.state == .waiting)
    await flow.giveUp()
    #expect(flow.signIn?.state == .signedOut && flow.signIn?.verificationUrl == nil)
  }

  /// With a key the answer about training only decides what may go there, so it may stay open.
  @Test func aKeyIsAllowedWithoutTheAnswerAboutTraining() async throws {
    let scene = try await PickerScene()
    let flow = await scene.signIn("acc_ambient")
    flow.show(.allow)
    #expect(flow.canAllow)
    flow.spaces = []
    #expect(!flow.canAllow)
    flow.spaces = ["work", "personal"]
    await flow.allow()
    flow.closed()
    let policy = try await scene.policy()
    let asked = try #require(scene.demo.models.turn { $0.asked[policy.pendingId] })
    #expect(asked.trainsNot == nil && asked.noExtraUse == nil)
    #expect(asked.spaces == ["personal", "work"])
  }

  // MARK: The end

  @Test func aSignInIsTakenAway() async throws {
    let scene = try await PickerScene()
    let flow = await scene.signIn("acc_claude")
    let signIn = try #require(flow.signIn)
    #expect(
      PickerWords.removal(signIn)
        == "Your Mac deletes the key. Mara has chosen a model of it and goes on with another one.")
    flow.show(.removal)
    #expect(await scene.asked("/models/sign-ins/acc_claude").isEmpty)
    await flow.remove()
    #expect(flow.isDone && flow.signIn == nil)
    #expect(await scene.asked("/models/sign-ins/acc_claude").map(\.method) == ["DELETE"])
  }
}

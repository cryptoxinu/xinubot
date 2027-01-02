import Foundation
import SwiftUI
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

  /// A key that was allowed without the statement about training answers nobody, so "Set up" asks for the statement.
  @Test func setUpAsksForTheStatementAboutTrainingThatWasLeftOpen() async throws {
    let (demo, workspace) = try await open(.fresh)
    await demo.daemon.set { $0.limits = ["day": .init(10), "month": .init(100)] }
    let setUp = SetUpModel()
    await setUp.read(from: workspace)
    #expect(setUp.next?.name == .modelKey && setUp.unconfirmed == nil)

    func sign(_ flow: SignInFlow, on stage: Stage) async throws {
      await flow.allow()
      flow.closed()
      try await eventually("the sheet of the signature") { stage.signing != nil }
      guard case .owner(.policy(let policy))? = stage.signing?.request else {
        Issue.record("not a change of the rules")
        return
      }
      try await workspace.submit(.policy(policy), reason: "Confirm")
      await setUp.read(from: workspace)
    }
    let first = Stage(host: workspace, catalog: Catalog(registrations))
    let flow = SignInFlow(
      door: "claude-key", model: SignInsModel(host: workspace), stage: first)
    await flow.model.load()
    flow.key = "good-key"
    await flow.open()
    try await sign(flow, on: first)
    #expect(setUp.next?.name == .modelKey)
    let asked = try #require(setUp.unconfirmed)
    #expect(asked.id == flow.id)
    #expect(
      SetUpModel.ask(asked)
        == "Confirm that Claude does not train on what you send, under “Change what may use it”. Until then it gets only what is public from Personal."
    )

    // The page opens this one sign-in, and the statement alone was missing.
    let second = Stage(host: workspace, catalog: Catalog(registrations))
    let again = SignInFlow(asked.id, model: SignInsModel(host: workspace), stage: second)
    await again.model.load()
    again.show(.allow)
    #expect(again.spaces == ["personal"] && !again.doesNotTrain)
    again.doesNotTrain = true
    try await sign(again, on: second)
    #expect(setUp.isDone(.modelKey) && setUp.unconfirmed == nil)
  }

  /// The statement is named only where it is what keeps the bots from answering.
  @Test func setUpAsksForNoStatementThatWouldNotHelp() async throws {
    let scene = try await PickerScene()
    let all = try await scene.workspace.modelDoors().signIns
    var claude = try #require(all.first { $0.id == "acc_claude" })
    var plan = try #require(all.first { $0.id == "acc_openai" })
    var other = try #require(all.first { $0.id == "acc_ambient" })
    let asks = { SetUpModel.unconfirmed(in: [claude, plan, other])?.id }
    #expect(asks() == nil, "nobody has allowed it yet, and the list of the sign-ins says so")
    other.spaces = ["personal"]
    #expect(asks() == nil, "another one has the statement there")
    other.spaces = ["personal", "work"]
    #expect(asks() == "acc_ambient", "nothing has it for work")
    other.state = .lost
    #expect(asks() == nil, "it needs another key first")
    other.spaces = []
    (claude.spaces, plan.trainsNot) = ([], nil)
    #expect(asks() == nil, "a plan asks for both of its statements itself")
    other = claude
    (other.spaces, other.trainsNot, other.address) = (["work"], nil, "models.example.com")
    #expect(asks() == other.id)
    #expect(SetUpModel.ask(other).hasPrefix("Confirm that models.example.com does not train"))
  }

  /// One yes can have the statement for one space and not for another. Only the other is named.
  @Test func setUpNamesTheSpaceThatTheStatementIsMissingFor() async throws {
    let scene = try await PickerScene()
    let all = try await scene.workspace.modelDoors().signIns
    var key = try #require(all.first { $0.id == "acc_ambient" })
    (key.spaces, key.trainsNot, key.onlyPublic) = (["personal", "work"], nil, ["work"])
    #expect(SetUpModel.unconfirmed(in: [key])?.id == key.id)
    #expect(SetUpModel.ask(key).hasSuffix("Until then it gets only what is public from Work."))
    var other = key
    (other.id, other.spaces, other.onlyPublic) = ("acc_other", ["work"], nil)
    other.trainsNot = true
    #expect(SetUpModel.unconfirmed(in: [key, other]) == nil, "another one has it for Work")
    (other.spaces, other.trainsNot) = (["personal"], nil)
    #expect(SetUpModel.unconfirmed(in: [other, key])?.id == key.id, "Personal has it already")
  }

  /// A sign-in that answers nobody now helps no space, whatever the owner said of it once.
  @Test(arguments: [ModelSignIn.State.paused, .failed, .lost, .needsKey])
  func setUpCountsNoSignInThatDoesNotAnswer(state: ModelSignIn.State) async throws {
    let scene = try await PickerScene()
    let all = try await scene.workspace.modelDoors().signIns
    var open = try #require(all.first { $0.id == "acc_ambient" })
    (open.spaces, open.trainsNot, open.onlyPublic) = (["work"], nil, ["work"])
    var other = open
    (other.id, other.trainsNot, other.onlyPublic) = ("acc_other", true, nil)
    #expect(SetUpModel.unconfirmed(in: [open, other]) == nil)
    other.state = state
    #expect(SetUpModel.unconfirmed(in: [open, other])?.id == open.id)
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

  @Test func switchingFromASocketToHTTPSRequiresTheProxyKeyAgain() async throws {
    let scene = try await PickerScene("models_none")
    let flow = await scene.signIn(through: "claude-proxy")
    flow.address = "/private/own/claude.sock"
    #expect(flow.mayHaveNoKey)
    flow.hasKey = false
    flow.address = "https://models.example.com/v1"
    #expect(flow.hasKey && !flow.mayHaveNoKey)
  }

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

  @Test func planAccessIdentifiesTheAccountAndKeepsEveryBillingCondition() async throws {
    let flow = try await PickerScene().signIn("acc_openai")
    flow.show(.allow)
    let plan = try #require(flow.signIn)
    #expect(PickerWords.accessTitle(plan) == "Where can bots use your ChatGPT plan?")
    #expect(flow.accessAction == "Allow bots in Personal")
    let ask = try #require(plan.extraUseAsk)
    let shown = PickerWords.billing(ask)
    #expect(shown.title == "Credit auto-reload is off and I have no paid credits left.")
    #expect(shown.line == "I pay only the plan price. Check Settings, then Usage.")
  }

  @Test func newOrDifferentBillingTermsStayIntact() async throws {
    let flow = try await PickerScene().signIn("acc_openai")
    let current = try #require(flow.signIn?.extraUseAsk)
    for ask in [current + ", and I have checked my team’s account", "A different plan’s terms"] {
      let shown = PickerWords.billing(ask)
      #expect(shown.title == ask)
      #expect(shown.line == nil)
    }
  }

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
    #expect(flow.missing == "Check both statements about training and paid extra use.")
    flow.hasNoExtraUse = true
    #expect(!flow.canAllow && flow.missing == "Check the statement about training.")
    flow.hasNoExtraUse = false
    flow.doesNotTrain = true
    #expect(!flow.canAllow && flow.missing == "Check the statement about paid extra use.")
    flow.hasNoExtraUse = true
    #expect(flow.canAllow && flow.missing == nil)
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

  @Test func aMissingPlanQuestionBlocksConsentButNotTurningItOff() async throws {
    let scene = try await PickerScene()
    let flow = await scene.signIn("acc_openai")
    flow.show(.allow)
    var plan = try #require(flow.signIn)
    plan.extraUseAsk = nil
    flow.model.take(plan)
    #expect(flow.doesNotTrain && flow.hasNoExtraUse)
    #expect(!flow.canAllow)
    #expect(
      flow.missing == "The question about extra use is missing. You can’t allow this plan yet.")
    await flow.allow()
    #expect(!flow.isDone)
    flow.hasNoExtraUse = false
    #expect(!flow.canAllow && flow.missing?.contains("extra use") == true)
    flow.spaces = []
    #expect(flow.turnsOff && flow.canAllow && flow.missing == nil)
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

  /// The daemon may have looked at the code before it answers. Nothing waits then, and the sheet goes on all the same.
  @Test func aGoodCodeLeadsStraightOnToWhoMayUseIt() async throws {
    let scene = try await PickerScene("models_none")
    scene.demo.models.turn { $0.looksAtOnce = true }
    let flow = await scene.signIn(through: "claude-plan")
    await flow.open()
    flow.code = "not this one"
    await flow.handIn()
    #expect(flow.page == .start && flow.signIn?.state == .waiting)
    flow.code = "good#code"
    await flow.handIn()
    #expect(flow.signIn?.state == .works && flow.page == .allow && !flow.isDone)
    #expect(flow.spaces == ["personal"] && !flow.doesNotTrain && !flow.hasNoExtraUse)
  }

  /// What was said of one account is not said of the next one, so it is asked again.
  @Test func anotherAccountIsAskedAnew() async throws {
    let scene = try await PickerScene("models_out")
    scene.demo.models.turn { ($0.looksAtOnce, $0.looksUntilSignedIn) = (true, 0) }
    let flow = await scene.signIn("acc_openai")
    flow.show(.allow)
    #expect(flow.doesNotTrain && flow.hasNoExtraUse)
    flow.show(.start)
    await flow.start()
    let follow = Task { await flow.follow() }
    defer { follow.cancel() }
    try await eventually("somebody has signed in") { flow.page == .allow }
    #expect(flow.signIn?.mayBeUsed == false && flow.signIn?.spaces == ["personal"])
    #expect(!flow.doesNotTrain && !flow.hasNoExtraUse && !flow.canAllow)
  }

  /// What was picked and never signed was picked for the account before.
  @Test func whatWasPickedAndNotSignedGoesWithItsAccount() async throws {
    let scene = try await PickerScene("models_out")
    scene.demo.models.turn {
      ($0.signIns[1].trainsNot, $0.signIns[1].noExtraUse, $0.signIns[1].spaces) = (nil, nil, [])
      $0.looksUntilSignedIn = 0
    }
    let flow = await scene.signIn("acc_openai")
    flow.show(.allow)
    (flow.spaces, flow.doesNotTrain, flow.hasNoExtraUse) = (["work"], true, true)
    flow.show(.start)
    await flow.start()
    await flow.again()
    #expect(flow.signIn?.state == .works && flow.page == .allow)
    #expect(flow.spaces == ["personal"] && !flow.doesNotTrain && !flow.hasNoExtraUse)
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

  // MARK: What is signed already

  private func asked(_ scene: PickerScene) async throws -> ModelAllowRequest {
    let policy = try await scene.policy()
    return try #require(scene.demo.models.turn { $0.asked[policy.pendingId] })
  }

  /// The page opens as it is in force, and only what the owner changes there is said.
  @Test func thePageBeginsWithWhatIsSigned() async throws {
    let scene = try await PickerScene()
    scene.demo.models.turn { $0.signIns[0].spaces = ["work"] }
    let flow = await scene.signIn("acc_claude")
    flow.show(.allow)
    #expect(flow.spaces == ["work"] && flow.doesNotTrain)
    flow.spaces = ["work", "personal"]
    flow.doesNotTrain = false
    // A link that comes back does not undo what was picked.
    let follow = Task { await flow.follow() }
    try await eventually("another look") {
      await scene.demo.daemon.seen.count { $0.path.hasSuffix("/models/doors") } > 1
    }
    follow.cancel()
    // The one that was cancelled may not have come to its end, and this one has.
    await flow.again()
    #expect(flow.spaces == ["work", "personal"] && !flow.doesNotTrain)
    await flow.allow()
    flow.closed()
    let asked = try await asked(scene)
    #expect(asked.spaces == ["personal", "work"] && asked.without == nil && asked.every == true)
    #expect(asked.trainsNot == false && asked.noExtraUse == nil)
  }

  /// Personal has the word on training and Work has not. The page shows it so, and what is said for Work says nothing else.
  @Test func eachSpaceShowsTheWordOnTrainingThatIsStoredForIt() async throws {
    let scene = try await PickerScene()
    scene.demo.models.turn {
      $0.signIns[0].spaces = ["personal", "work"]
      ($0.signIns[0].trainsNot, $0.signIns[0].onlyPublic) = (nil, ["work"])
    }
    let flow = await scene.signIn("acc_claude")
    flow.show(.allow)
    #expect(flow.picked == ["personal", "work"])
    #expect(flow.confirmed == ["personal"] && !flow.doesNotTrain)
    let signIn = try #require(flow.signIn)
    #expect(
      SignInParts.trainingAsk(signIn, from: "work")
        == "Claude does not train on what I send from Work")

    // The one that is there is taken back, and the other one said, with one signature.
    flow.confirmed = ["work"]
    await flow.allow()
    flow.closed()
    let first = try await asked(scene)
    #expect(first.trainsNotIn == ["work"] && first.trainsNot == nil)
    #expect(first.spaces == ["personal", "work"])
    try await scene.workspace.submit(.policy(scene.policy()), reason: "Confirm")
    // The sheet goes once it is signed. While it stands there, the next question is not the one on it.
    scene.stage.endSigning()

    let next = await scene.signIn("acc_claude")
    next.show(.allow)
    #expect(next.confirmed == ["work"])
    next.confirmed.insert("personal")
    await next.allow()
    next.closed()
    let second = try await asked(scene)
    #expect(second.trainsNot == true && second.trainsNotIn == nil)
  }

  #if os(macOS)
    @Test func theSheetHasALineForEachSpaceThatIsPicked() async throws {
      let scene = try await PickerScene()
      let flow = await scene.signIn("acc_claude")
      flow.show(.allow)
      flow.spaces = ["personal"]
      func heard() -> String {
        Heard(VStack { SignInParts(flow: flow).words }).words.joined(separator: "\n")
      }
      #expect(heard().contains("does not train on what I send"))
      #expect(!heard().contains("what I send from"))
      flow.spaces = ["personal", "work"]
      for space in ["Personal", "Work"] {
        #expect(heard().contains("does not train on what I send from \(space)"))
        #expect(heard().contains("your bots in \(space) send it only what is public"))
      }
    }
  #endif

  /// What was said of the terms of one company is not said of the next.
  @Test func anotherCompanyIsAskedForItself() async throws {
    let scene = try await PickerScene()
    let first = await scene.signIn("acc_claude")
    first.show(.allow)
    #expect(first.doesNotTrain)
    let next = await scene.signIn(through: "openai-key")
    next.key = "good-key"
    await next.open()
    #expect(next.page == .allow && !next.doesNotTrain && next.spaces == ["personal"])
    await next.allow()
    next.closed()
    let asked = try await asked(scene)
    #expect(asked.profile == next.id && asked.trainsNot == nil && asked.noExtraUse == nil)
  }

  /// Another rule was signed while this one waited, so it is put down anew and nothing of the first is in force.
  @Test func aChangeThatWentStaleIsPutDownAnew() async throws {
    let scene = try await PickerScene()
    scene.demo.models.turn { $0.signIns[0].spaces = ["work"] }
    let flow = await scene.signIn("acc_claude")
    flow.show(.allow)
    flow.spaces = ["work", "personal"]
    await flow.allow()
    flow.closed()
    let stale = try await scene.policy()
    await scene.demo.daemon.set { $0.policyVersion += 1 }
    await #expect(throws: (any Error).self) {
      try await scene.workspace.submit(.policy(stale), reason: "Confirm")
    }
    await flow.model.load()
    #expect(flow.signIn?.spaces == ["work"])

    let again = await scene.signIn("acc_claude")
    again.show(.allow)
    again.spaces = ["work", "personal"]
    await again.allow()
    scene.stage.endSigning()
    again.closed()
    let policy = try await scene.policy()
    #expect(policy.pendingId != stale.pendingId && policy.policyVersion == stale.policyVersion + 1)
    try await scene.workspace.submit(.policy(policy), reason: "Confirm")
    await again.model.load()
    #expect(again.signIn?.spaces == ["work", "personal"])
  }

  @Test func oneSpaceIsTurnedOff() async throws {
    let scene = try await PickerScene()
    scene.demo.models.turn { $0.signIns[1].spaces = ["personal", "work"] }
    let flow = await scene.signIn("acc_openai")
    flow.show(.allow)
    flow.spaces = ["personal"]
    #expect(flow.canAllow && !flow.turnsOff)
    #expect(flow.accessAction == "Change bot access")
    #expect(flow.losingAccess == "Bots in Work will lose access.")
    await flow.allow()
    flow.closed()
    let policy = try await scene.policy()
    let asked = try #require(scene.demo.models.turn { $0.asked[policy.pendingId] })
    #expect(asked.spaces == ["personal"] && asked.without == ["work"])
    try await scene.workspace.submit(.policy(policy), reason: "Confirm")
    await flow.model.load()
    #expect(flow.signIn?.spaces == ["personal"] && flow.signIn?.mayBeUsed == true)
  }

  /// To turn it off for all is one signature too, and asks nothing about the account.
  @Test func allOfThemAreTurnedOff() async throws {
    let scene = try await PickerScene()
    scene.demo.models.turn { ($0.signIns[1].trainsNot, $0.signIns[1].noExtraUse) = (nil, nil) }
    let flow = await scene.signIn("acc_openai")
    flow.show(.allow)
    #expect(!flow.canAllow)
    flow.spaces = []
    #expect(flow.turnsOff && flow.canAllow)
    #expect(flow.accessAction == "Turn off access for all bots")
    #expect(flow.losingAccess == "Bots in Personal will lose access.")
    await flow.allow()
    flow.closed()
    let asked = try await asked(scene)
    #expect(asked.spaces.isEmpty && asked.without == ["personal"])
    #expect(asked.every == nil && asked.trainsNot == nil && asked.noExtraUse == nil)
  }

  /// A space that this app does not know by itself is on the page when it may use the sign-in, and can be turned off.
  @Test func aSpaceOfTheOwnersCanBeTurnedOff() async throws {
    let scene = try await PickerScene()
    scene.demo.models.turn { $0.signIns[0].spaces = ["personal", "garden"] }
    let flow = await scene.signIn("acc_claude")
    flow.show(.allow)
    #expect(flow.allSpaces == ["personal", "work", "garden"])
    #expect(flow.spaces == ["personal", "garden"])
    #expect(flow.losingAccess == nil)
    #expect(flow.accessAction == "Allow bots in Personal and Garden")
    flow.spaces.insert("work")
    #expect(flow.accessAction == "Allow bots in 3 spaces")
    flow.spaces = ["personal"]
    #expect(flow.losingAccess == "Bots in Garden will lose access.")
    await flow.allow()
    flow.closed()
    #expect(try await asked(scene).without == ["garden"])
  }

  // MARK: An address that somebody gave a name

  /// It is told by its host, and what is said of training is said of that and not of a company it is named after.
  @Test func anAddressIsToldByItsHost() async throws {
    let scene = try await PickerScene("models_none")
    let flow = await scene.signIn(through: "address")
    (flow.name, flow.address, flow.key) = ("Anthropic", "https://models.example.com/v1", "good-key")
    await flow.open()
    #expect(flow.page == .allow && flow.signIn?.address == "models.example.com")
    #expect(
      SignInParts.trainingAsk(try #require(flow.signIn))
        == "models.example.com does not train on what I send")
  }

  // MARK: The face of a company

  @Test(arguments: ["claude-plan", "claude-key", "openai-plan", "openai-key", "ambient-key"])
  func aSignInLooksLikeTheDoorThatMadeIt(id: String) async throws {
    let flow = try await PickerScene("models_none").signIn(through: id)
    let door = try #require(flow.door)
    // The sheet writes the address that the door knows into its field.
    (flow.key, flow.address) = ("good-key", door.address ?? "")
    await flow.open()
    let made = try #require(flow.signIn)
    #expect(CompanyFace(made) == CompanyFace(door))
  }

  @Test func noTwoCompaniesHaveOneColour() {
    let plans = [
      ("claude-plan", "Claude"), ("codex-plan", "ChatGPT"), ("antigravity-plan", "Google"),
    ].map { CompanyFace(ModelDoor(id: $0.0, name: $0.1, asks: [.plan])) }
    #expect(plans.map(\.letter) == ["C", "C", "G"])
    #expect(plans[0].colour != plans[1].colour)
    #expect(plans[1].colour == CompanyFace.colours["openai"])
    #expect(plans[2].colour == CompanyFace.colours["google"])
    let all = Array(CompanyFace.colours.values) + [CompanyFace.anyOther]
    #expect(Set(all).count == all.count)
  }

  /// The name is the owner's, and says nothing of who is at the address.
  @Test func anAddressLooksLikeNoCompany() {
    let door = CompanyFace(
      ModelDoor(id: "address", name: "Another address", asks: [.address, .name, .key]))
    let named = CompanyFace(
      ModelSignIn(
        id: "acc_1", label: "Claude", vendor: "claude", vendorName: "Claude", paid: .use,
        state: .works, text: "Works", address: "models.example.com"))
    #expect(named.colour == door.colour && door.colour == CompanyFace.anyOther)
  }

  // MARK: What is out of order

  /// A key whose company does not answer can be tried again, and replaced.
  @Test func aKeyThatDoesNotWorkCanBeLookedAtAgain() async throws {
    let scene = try await PickerScene()
    scene.demo.models.turn {
      ($0.signIns[0].state, $0.signIns[0].text) = (.failed, "Claude does not answer")
    }
    let flow = await scene.signIn("acc_claude")
    #expect(flow.signIn?.state == .failed)
    scene.demo.models.turn { ($0.signIns[0].state, $0.signIns[0].text) = (.works, "Works") }
    await flow.again()
    #expect(flow.signIn?.state == .works && flow.problem == nil && flow.page == .start)
  }

  /// It was taken away from another device while a link to it was still about.
  @Test func aSignInThatIsGoneSaysSo() async throws {
    let scene = try await PickerScene()
    let unread = SignInFlow(
      "acc_gone", model: SignInsModel(host: scene.workspace), stage: scene.stage)
    #expect(!unread.isGone, "nobody knows yet")
    let flow = await scene.signIn("acc_gone")
    #expect(flow.isGone && flow.model.problem == nil)
    #expect(await !scene.signIn("acc_claude").isGone)
    #expect(await !scene.signIn(through: "claude-key").isGone)
  }

  // MARK: The end

  @Test func removalNamesOnlyAffectedBotsAndDistinguishesKeysFromOtherSignIns() async throws {
    let flow = try await PickerScene().signIn("acc_claude")
    var key = try #require(flow.signIn)
    key.usedBy = []
    #expect(PickerWords.removal(key) == "Your Mac deletes the key.")
    key.usedBy = ["Mara", "Poppy"]
    #expect(
      PickerWords.removal(key)
        == "Your Mac deletes the key. Mara and Poppy use this key and will switch to another allowed model if available. Without one, they can’t answer."
    )
    key.keyName = nil
    #expect(PickerWords.removal(key).contains("Mara and Poppy use this sign-in"))
    #expect(!PickerWords.removal(key).contains("key"))
    var plan = try #require(flow.model.signIn("acc_openai"))
    plan.usedBy = ["Poppy"]
    let text = PickerWords.removal(plan)
    #expect(text.contains("tries for a day"))
    #expect(text.contains("Poppy uses this plan"))
    #expect(!text.contains("key"))
  }

  @Test func aSignInIsTakenAway() async throws {
    let scene = try await PickerScene()
    let flow = await scene.signIn("acc_claude")
    let signIn = try #require(flow.signIn)
    #expect(
      PickerWords.removal(signIn)
        == "Your Mac deletes the key. Mara uses this key and will switch to another allowed model if available. Without one, the bot can’t answer."
    )
    // Of a plan no more is promised than is known: its company may not answer.
    let plan = try #require(flow.model.signIn("acc_openai"))
    #expect(
      PickerWords.removal(plan)
        == "It is not used any more. Your Mac signs out at OpenAI, and tries for a day if nobody answers there."
    )
    flow.show(.removal)
    #expect(await scene.asked("/models/sign-ins/acc_claude").isEmpty)
    await flow.remove()
    #expect(flow.isDone && flow.signIn == nil)
    #expect(await scene.asked("/models/sign-ins/acc_claude").map(\.method) == ["DELETE"])
  }
}

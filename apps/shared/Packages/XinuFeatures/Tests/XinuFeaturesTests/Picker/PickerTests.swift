import Foundation
import Look
import Testing
import XinuCards
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

/// The picker on a whole app and a daemon that answers as the real one does.
@MainActor
struct PickerScene {
  let demo: Demo
  let workspace: Workspace
  let stage: Stage

  init(_ scene: String? = nil) async throws {
    (demo, workspace) = try await open(scene.map(Demo.Scenario.scene) ?? .empty)
    stage = Stage(host: workspace, catalog: Catalog(registrations))
  }

  func picker(_ places: PickerPlace...) async -> ModelPicker {
    let picker = ModelPicker(places, host: workspace, stage: stage)
    await picker.load()
    return picker
  }

  func spendingLine() async throws -> AnsweredLine {
    let thread = ThreadModel("thr_1", workspace: workspace)
    thread.models = try await workspace.modelPicker(PickerPlace.thread(thread.id).query)
    let answered = AnsweredBy(
      provider: "claude", model: "haiku-5.5", name: "Haiku 5.5",
      line: "Haiku 5.5, because today’s spending has reached $6.00", offer: .strongToday)
    return AnsweredLine(
      answered: answered, opens: PickerSurface.route(thread: thread.id), stage: stage,
      thread: thread)
  }

  func signIn(_ id: AccountId? = nil, through door: String? = nil) async -> SignInFlow {
    let flow = SignInFlow(
      id, door: door, model: SignInsModel(host: workspace), stage: stage, pace: .milliseconds(2))
    await flow.model.load()
    return flow
  }

  func asked(_ path: String) async -> [Seen] {
    await demo.daemon.seen.filter { $0.path.hasSuffix(path) && $0.method != "GET" }
  }

  /// What the owner would sign now.
  func policy() async throws -> OwnerPolicy {
    try await eventually("the sheet of the signature") { stage.signing != nil }
    guard case .owner(.policy(let policy))? = stage.signing?.request else {
      throw CancellationError()
    }
    return policy
  }
}

/// The one model of that name.
@MainActor
func model(_ name: String, of picker: ModelPicker) throws -> PickerModel {
  try #require((picker.answer?.groups ?? []).flatMap(\.models).first { $0.name == name })
}

@MainActor @Suite struct PickerTests {
  private static let talk = PickerPlace.thread("thr_1")

  // MARK: Words

  @Test func whatAnAnswerCosts() {
    #expect(
      [0, 1, 9_999, 10_000, 14_000, 55_000, 990_000, 1_000_000, 2_340_000].map(
        PickerWords.price(ofAnswer:)) == [
          "free", "less than a cent an answer", "less than a cent an answer",
          "about 1 cent an answer", "about 1 cent an answer", "about 6 cents an answer",
          "about 99 cents an answer", "about $1.00 an answer", "about $2.34 an answer",
        ])
  }

  /// Each model says what it is good for and how it is paid, and one that cannot be used says why instead.
  @Test func aRowSaysWhatItIsGoodForOrWhyNot() async throws {
    let picker = try await PickerScene("models_out").picker(Self.talk)
    #expect(
      PickerWords.line(try model("Sonnet 5.6", of: picker))
        == "Everyday work · about 3 cents an answer")
    #expect(PickerWords.line(try model("Luna 6.3", of: picker)) == "Quick questions · on your plan")
    #expect(PickerWords.line(try model("Opus 5.6", of: picker)) == "At its limit until 18:00")
    #expect(
      PickerWords.line(try model("Open Frontier 3", of: picker))
        == "About 1 cent an answer. Personal may not use it yet · cannot see pictures")
    #expect(
      (picker.answer?.groups ?? []).map(PickerWords.paid) == [
        "Paid by use", "On your plan", "Paid by use",
      ])
  }

  @Test func aLineForEveryoneSaysWhatChanges() {
    func line(_ from: String?, _ to: String?, keeps: String? = nil, blocked: String? = nil)
      -> EveryonePreview.Line
    {
      EveryonePreview.Line(
        bot: "mara", name: "Mara", space: "work", from: from, to: to, keeps: keeps,
        blocked: blocked)
    }
    #expect(PickerWords.line(line("A", "B"), isAlone: true) == "Mara: A → B")
    #expect(PickerWords.line(line("A", "B"), isAlone: false) == "Mara in work: A → B")
    #expect(PickerWords.line(line("A", "A"), isAlone: true) == "Mara has it already.")
    #expect(
      PickerWords.line(line("A", "A", keeps: "bot"), isAlone: true)
        == "Mara keeps A, its own choice.")
    #expect(
      PickerWords.line(line("A", "A", blocked: "work may not use it"), isAlone: true)
        == "Mara stays with A: work may not use it.")
    #expect(
      PickerWords.line(line("A", "C", blocked: "work may not use it"), isAlone: true)
        == "Mara gets C instead: work may not use it.")
    #expect([0, 1, 4].map(PickerWords.talks).map { $0?.prefix(7) } == [nil, "1 chat ", "4 chats"])
  }

  /// What a model costs has to be read before it is allowed.
  @Test func thePriceStandsBeforeAllow() async throws {
    let picker = await (try await PickerScene()).picker(Self.talk, .bot("no-such-bot"))
    let dear = try model("Fable 5.2", of: picker)
    #expect(dear.not?.help == .allow)
    #expect(PickerWords.line(dear).contains("About 9 cents an answer. One of the most expensive"))
    // Until the name of a bot is known, its short name is written like one.
    #expect(picker.title(.bot("no-such-bot")) == "No Such Bot")
  }

  // MARK: One place

  @Test func theEffortTravelsWithTheChosenModel() async throws {
    let scene = try await PickerScene()
    let picker = await scene.picker(Self.talk)
    var opus = try model("Opus 5.6", of: picker)
    opus.effort = .max
    await picker.choose(opus)
    let sent = try #require(await scene.asked("/models/choice").first)
    let change = try JSONDecoder().decode(ModelChoiceRequest.self, from: sent.body)
    #expect(change.choice?.refs == [opus.ref])
    #expect(change.choice?.effort == .max)
  }

  @Test func aTapChoosesForThisChatAndCanBeTakenBack() async throws {
    let scene = try await PickerScene()
    let picker = await scene.picker(Self.talk, .bot("poppy"), .everyone)
    #expect(picker.place == Self.talk && picker.answer?.automatic.isChosen == true)
    #expect(picker.title(.everyone) == "Default")

    await picker.choose(try model("Opus 5.6", of: picker))
    #expect(picker.isDone && picker.problem == nil)
    let done = try #require(scene.stage.done)
    #expect(done.words == "This chat uses Opus 5.6 from now on.")
    let sent = try #require(await scene.asked("/models/choice").first)
    let body = try JSONDecoder().decode(JSONObject.self, from: sent.body)
    #expect(body["scope"] == .string("thread") && body["id"] == .string("thr_1"))

    let after = await scene.picker(Self.talk)
    #expect(try model("Opus 5.6", of: after).isChosen && after.answer?.automatic.isChosen == false)

    await scene.stage.perform(.now(try #require(done.undo)), card: nil)
    #expect(scene.stage.problem == nil)
    await after.load()
    #expect(after.answer?.automatic.isChosen == true)
  }

  @Test func automaticIsAChoiceLikeTheOthers() async throws {
    let scene = try await PickerScene()
    let picker = await scene.picker(Self.talk)
    await picker.choose(try model("Haiku 5.5", of: picker))
    let again = await scene.picker(Self.talk)
    await again.choose(nil)
    #expect(scene.stage.done?.words == "This chat leaves it to Automatic from now on.")
    await again.load()
    #expect(again.answer?.automatic.isChosen == true)
  }

  /// A page that was read once stays, and says that it is from before.
  @Test func whatWasReadStaysWhenTheMacDoesNotAnswer() async throws {
    let scene = try await PickerScene()
    let picker = await scene.picker(Self.talk)
    await scene.demo.daemon.turn { $0.beside = { _, _, _ in throw Refusal(.timeout) } }
    await picker.load()
    #expect(picker.isOld && picker.hasModels && picker.problem == nil)
    let first = await scene.picker(Self.talk)
    #expect(first.answer == nil && first.problem != nil)
  }

  /// What was read for one place never stands under the name of another, where a tap would change that one.
  @Test func anotherPlaceBeginsEmpty() async throws {
    let scene = try await PickerScene()
    let picker = await scene.picker(Self.talk, .everyone)
    await scene.demo.daemon.turn { $0.beside = { _, _, _ in throw Refusal(.timeout) } }
    await picker.look(at: .everyone)
    #expect(picker.place == .everyone && picker.answer == nil && picker.problem != nil)
    #expect(!picker.isOld && !picker.hasModels)
  }

  @Test func withoutASignInItShowsTheWaysToOne() async throws {
    let scene = try await PickerScene("models_none")
    let picker = await scene.picker(.everyone)
    #expect(!picker.hasModels && picker.doors.count == DemoModels.doors.count)
    picker.leave(for: SignInsSurface.route(through: "claude-plan"))
    #expect(picker.isDone && scene.stage.surface == nil)
    // One sheet at a time: the next one comes when this one is gone.
    picker.closed()
    try await eventually("the sheet of the sign-in") {
      scene.stage.surface == SignInsSurface.route(through: "claude-plan")
    }
  }

  // MARK: Everyone

  @Test func forEveryoneNothingHoldsBeforeItWasSeen() async throws {
    let scene = try await PickerScene()
    let picker = await scene.picker(.everyone)
    await picker.choose(try model("Opus 5.6", of: picker))
    #expect(picker.page == .everyone && !picker.isDone)
    #expect(await scene.asked("/models/everyone/apply").isEmpty)
    #expect(picker.preview?.lines.map(\.keeps) == [nil, "bot"])
    #expect(picker.canResetBots && picker.preview?.talks == 3)

    await picker.keepOwn(false)
    #expect(picker.preview?.lines.map(\.keeps) == [nil, nil])
    #expect(!picker.canResetBots && picker.preview?.talks == 3)

    await picker.applyToEveryone()
    #expect(picker.isDone)
    #expect(scene.stage.done?.words == "Opus 5.6 is now the default. Bot choices were reset.")
    #expect(scene.stage.done?.undo != nil)
  }

  @Test func aSpaceChoiceCannotBeResetByChangingTheDefault() async throws {
    let scene = try await PickerScene()
    scene.demo.models.turn {
      $0.lines = [
        .object([
          "bot": .string("mara"), "name": .string("Mara"), "space": .string("work"),
          "keeps": .string("space"), "from": .string("A"), "to": .string("A"),
        ])
      ]
    }
    let picker = await scene.picker(.everyone)
    await picker.choose(nil)
    #expect(!picker.canResetBots)
    await picker.applyToEveryone()
    #expect(scene.stage.done?.words == "Automatic is now the default.")
  }

  @Test func aFailedPreviewKeepsTheScopeOfTheVisibleChange() async throws {
    let scene = try await PickerScene()
    let picker = await scene.picker(.everyone)
    await picker.choose(try model("Opus 5.6", of: picker))
    let first = try #require(picker.preview)
    await scene.demo.daemon.turn { $0.beside = { _, _, _ in throw Refusal(.timeout) } }
    await picker.keepOwn(false)
    #expect(picker.problem != nil && picker.preview == first)
    #expect(picker.keepsOwn && picker.canResetBots)
  }

  /// Another device was faster. What holds is what the owner sees, so they see it first.
  @Test func aLookThatIsOldIsShownAnew() async throws {
    let scene = try await PickerScene()
    let picker = await scene.picker(.everyone)
    await picker.choose(nil)
    let before = try #require(picker.preview)
    scene.demo.models.turn { $0.look += 1 }

    await picker.applyToEveryone()
    #expect(picker.hasChanged && !picker.isDone && picker.problem == nil)
    #expect(picker.preview?.digest != before.digest && scene.stage.done == nil)
    await picker.applyToEveryone()
    #expect(picker.isDone)
  }

  // MARK: What stands in the way

  /// The dearest needs a yes of its own: it is one signature, for this one model.
  @Test func aModelIsAllowedWithASignature() async throws {
    let scene = try await PickerScene()
    let picker = await scene.picker(Self.talk)
    await picker.help(try model("Fable 5.2", of: picker))
    #expect(picker.isDone && scene.stage.signing == nil)
    picker.closed()
    let policy = try await scene.policy()
    let asked = try #require(scene.demo.models.turn { $0.asked[policy.pendingId] })
    #expect(asked.models == ["fable-5.2"] && asked.every == nil && asked.automatic == nil)
    #expect(asked.spaces == ["personal"])
  }

  /// Where nothing of a sign-in is allowed, one signature for all of it is asked for, not one for each model.
  @Test func aSignInThatNobodyMayUseIsAllowedWhole() async throws {
    let scene = try await PickerScene()
    let picker = await scene.picker(Self.talk)
    await picker.help(try model("Open Frontier 3", of: picker))
    #expect(await scene.asked("/models/allow").isEmpty)
    picker.closed()
    try await eventually("its sheet") {
      scene.stage.surface == SignInsSurface.route(to: "acc_ambient")
    }
  }

  /// Its card says which one it is, and asks the Mac for that once for all places that show it.
  @Test func aSignInThatWasLostIsCalledByItsName() async throws {
    let scene = try await PickerScene()
    let names = SignInNames.on(scene.stage)
    await names.ask(scene.workspace)
    #expect(names.known["acc_openai"] == "ChatGPT plan")
    #expect(SignInNames.on(scene.stage) === names)
    // A host that cannot say it takes nothing away.
    await names.ask(HarnessHost())
    #expect(names.known["acc_openai"] == "ChatGPT plan")
  }

  @Test func aSignInThatWasLostLeadsToItsSheet() async throws {
    let scene = try await PickerScene("models_out")
    let picker = await scene.picker(Self.talk)
    await picker.help(try model("Astra 6.3", of: picker))
    picker.closed()
    try await eventually("its sheet") {
      scene.stage.surface == SignInsSurface.route(to: "acc_openai")
    }
  }

  /// Nothing may ask a model that costs an unknown amount, so its price is asked for where it is missed.
  @Test func aPriceIsToldInThePicker() async throws {
    let scene = try await PickerScene()
    scene.demo.models.turn {
      $0.groups[2].models[0].not = PickerModelNot(text: "Nobody knows its price", help: .price)
    }
    let picker = await scene.picker(Self.talk)
    let missing = try model("Open Frontier 3", of: picker)
    await picker.help(missing)
    #expect(picker.page == .price && picker.unpriced == missing && !picker.isDone)
    await picker.tell(price: 2_000_000, 8_000_000)
    #expect(picker.page == .models && picker.problem == nil)
    let entry = try #require(await scene.demo.daemon.settings.prices.first)
    #expect(entry["provider"] == .string("ambient") && entry["model"] == .string(missing.ref.model))
    #expect(entry["input"] == .integer(2_000_000) && entry["output"] == .integer(8_000_000))
  }

  // MARK: The bounds

  @Test func whatAutomaticMayTakeHoldsAtOnce() async throws {
    let scene = try await PickerScene()
    let picker = await scene.picker(Self.talk)
    func family(_ id: String) throws -> AutomaticFamily {
      try #require(picker.answer?.automatic.families.first { $0.id == id })
    }
    await picker.turn(try family("claude/opus"))
    #expect(try !family("claude/opus").isOn)
    await picker.turn(try family("claude/opus"))
    #expect(try family("claude/opus").isOn)

    await picker.ask(first: "openai")
    #expect(picker.answer?.automatic.askFirst == "openai")
    await picker.ask(first: nil)
    #expect(picker.answer?.automatic.askFirst == nil)

    await picker.careful(from: 4_000_000)
    let state = try #require(picker.answer?.automatic)
    #expect(
      PickerWords.careful(state) == "$4.00, 40% of the day’s limit" && !state.carefulIsPreset)
    await picker.careful(from: nil)
    #expect(picker.answer?.automatic.carefulIsPreset == true)
    #expect(!picker.isDone && picker.problem == nil && scene.stage.signing == nil)
  }

  @Test func theStrongOneCanBeHadForToday() async throws {
    let picker = try await PickerScene("models_careful").picker(Self.talk)
    #expect(picker.answer?.automatic.isCareful == true)
    await picker.strong(today: true)
    #expect(picker.answer?.automatic.strongToday == true)
    await picker.strong(today: false)
    #expect(picker.answer?.automatic.isCareful == true)
  }

  /// Automatic takes one of the dearest only after a signature.
  @Test func theDearestIsTurnedOnWithASignature() async throws {
    let scene = try await PickerScene()
    let picker = await scene.picker(Self.talk)
    let family = try #require(picker.answer?.automatic.families.first)
    #expect(family.needsSignature && PickerWords.line(family).hasSuffix("Off until you allow it"))
    await picker.turn(family)
    #expect(await scene.asked("/models/automatic").isEmpty)
    picker.closed()
    let policy = try await scene.policy()
    let asked = try #require(scene.demo.models.turn { $0.asked[policy.pendingId] })
    #expect(asked.automatic == true && asked.models == ["fable-5.2"])

    try await scene.workspace.submit(.policy(policy), reason: "Confirm")
    let after = await scene.picker(Self.talk)
    #expect(after.answer?.automatic.families.first?.isOn == true)
  }

  /// A plan before a key, so nothing here speaks of what costs least.
  @Test func whomAutomaticAsksFirst() async throws {
    let picker = try await PickerScene().picker(Self.talk)
    #expect(picker.hasPlan && PickerWords.first(hasPlan: true) == "your plans")
    let scene = try await PickerScene()
    scene.demo.models.turn { $0.groups.remove(at: 1) }
    #expect(await !scene.picker(Self.talk).hasPlan)
    #expect(PickerWords.first(hasPlan: false) == "the oldest sign-in")
  }

  /// What the pill in the talk says.
  @Test func aPlaceSaysInAWordWhatAnswers() async throws {
    #expect(PickerWords.short(nil) == "Model")
    let scene = try await PickerScene()
    let picker = await scene.picker(Self.talk)
    #expect(PickerWords.short(picker.answer) == "Automatic")
    await picker.choose(try model("Opus 5.6", of: picker))
    await picker.load()
    #expect(PickerWords.short(picker.answer) == "Opus 5.6")
    // The chosen one is out, so another one answers until it is back.
    var out = try #require(picker.answer)
    for at in out.groups[0].models.indices {
      out.groups[0].models[at].answersNow = out.groups[0].models[at].name == "Sonnet 5.6"
    }
    #expect(PickerWords.short(out) == "Sonnet 5.6")
    let none = try await PickerScene("models_none").picker(Self.talk)
    #expect(PickerWords.short(none.answer) == "No model yet")
  }

  /// What was typed in the talk changes the model too, and the Mac tells of it there.
  @Test func anotherModelIsNewsOfTheTalk() {
    let samples = Samples()
    func notice(_ id: CardId, _ code: String) -> CardRecord {
      samples.card(Samples.notice("This talk uses another model.", code: code, [.undo]), id: id)
    }
    #expect(ThreadModel.modelNews(in: []) == nil)
    #expect(ThreadModel.modelNews(in: [notice("c1", "backup_failed")]) == nil)
    let cards = [notice("c1", "model_changed"), samples.card(Samples.signIn, id: "c2")]
    #expect(ThreadModel.modelNews(in: cards) == "c1")
    #expect(ThreadModel.modelNews(in: cards + [notice("c3", "model_info")]) == "c3")
  }

  // MARK: Under an answer

  @Test func theOfferUnderAnAnswerOnlyChangesToday() async throws {
    let scene = try await PickerScene("models_careful")
    let line = try await scene.spendingLine()
    await line.strongToday()
    let done = try #require(scene.stage.done)
    #expect(done.words == "Strong models are back for today.")
    #expect(await scene.asked("/models/choice").isEmpty)
    #expect(scene.demo.models.turn { $0.automatic.strongToday })
    await scene.stage.perform(.now(try #require(done.undo)), card: nil)
    #expect(!scene.demo.models.turn { $0.automatic.strongToday })
  }

  @Test func anOldAnswerCannotOfferWhatIsAlreadyOn() async throws {
    let scene = try await PickerScene("models_careful")
    let line = try await scene.spendingLine()
    let stale = try await scene.spendingLine()
    #expect(line.offersStrong)
    await line.strongToday()
    let undo = try #require(scene.stage.done?.undo)
    #expect(!line.offersStrong)
    #expect(line.thread.models?.automatic.strongToday == true)

    // Even a talk whose last picker read predates the tap must not compete with Undo.
    #expect(!stale.offersStrong)
    await stale.strongToday()
    #expect(await scene.asked("/models/automatic").count == 1)
    scene.stage.done = nil
    #expect(!line.offersStrong)

    await scene.stage.perform(.now(undo), card: nil)
    line.thread.models = try await scene.workspace.modelPicker(Self.talk.query)
    #expect(line.offersStrong)
  }

  private func message(
    _ id: MessageId, _ role: MessageRecord.Role = .bot, run: RunId?, _ line: String?
  ) -> MessageRecord {
    MessageRecord(
      id: id, threadId: "thr_1", role: role, source: role == .bot ? .bot : .owner,
      blocks: [.text(TextBlock(text: "Good morning", inputKind: .typed))],
      runId: run, origin: .agent,
      answeredBy: line.map {
        AnsweredBy(provider: "claude", model: "opus-5.6", name: "Opus 5.6", line: $0)
      }, createdAt: 0)
  }

  /// One quiet line for a run, under its last message, and none where the owner chose the model.
  @Test func aRunHasOneLine() {
    let shown = AnsweredLine.shown(in: [
      message("m1", .owner, run: "r1", nil), message("m2", run: "r1", "Opus 5.6, hard work"),
      message("m3", run: "r1", "Opus 5.6, hard work"), message("m4", run: "r2", ""),
      message("m5", run: "r3", nil), message("m6", run: nil, "Opus 5.6"),
      message("m7", run: "r4", "Haiku 5.5, a short question"),
    ])
    #expect(shown.keys.sorted() == ["m3", "m7"])
    #expect(shown["m7"]?.line == "Haiku 5.5, a short question")
  }

  /// It stands under the message, belongs to it, and comes when the run is over.
  @Test func theLineStandsUnderItsMessage() {
    var content = ThreadContent()
    content.messages = [
      message("m1", .owner, run: nil, nil), message("m2", run: "r1", "Opus 5.6, hard work"),
      message("m3", .owner, run: nil, nil),
    ]
    let items = Timeline.spaced(Timeline.rows(content))
    #expect(items.map(\.id) == ["at 0", "m1", "m2", "answered m2", "m3"])
    #expect(items[3].space == Space.tight && items[4].space == Space.turn)
    #expect(AnsweredLine.shown(in: content.messages, during: "r1").isEmpty)
  }
}

import Foundation
import Testing
import XinuCards
import XinuCardsTesting
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// Every act carries what the owner saw. When something else is there by now, the Mac does nothing, and the page shows how
/// it is and lets the owner decide anew (CHANGES 1319).
@MainActor @Suite struct OwnerActTests {
  private static let file = ReadPath.path(
    "/home/file", ["path": "bots/poppy/automations/plants/automation.json"])

  private func show(_ views: [AutomationView], on host: HarnessHost) throws {
    host.answers["/automations"] = try JSONEncoder().encode(AutomationsAnswer(automations: views))
  }
  private func show(_ tasks: [TaskRecord], on host: HarnessHost) throws {
    for state in TaskBoardModel.states {
      host.answers[ReadPath.path("/tasks", ["state": state.rawValue])] = try JSONEncoder().encode(
        TasksPage(tasks: tasks.filter { $0.state == state }))
    }
  }
  private func changed(_ present: JSONObject) -> DaemonError {
    var details = present
    details["reason"] = .string("changed")
    return .refused(
      ErrorBody(code: .conflict, message: "", retryable: false, details: details))
  }
  private func opened() async throws -> (host: HarnessHost, stage: Stage, model: RoutineModel) {
    let host = HarnessHost()
    try show([Samples.routineView("plants", name: "Water the plants")], on: host)
    try write(Samples.routine("plants", name: "Water the plants"), on: host)
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let model = RoutineModel(bot: "poppy", slug: "plants", stage: stage)
    await model.load()
    #expect(model.draft != nil && model.problem == nil)
    return (host, stage, model)
  }
  private func write(_ fields: JSONObject, on host: HarnessHost) throws {
    let text = String(decoding: try JSONEncoder().encode(JSONValue.object(fields)), as: UTF8.self)
    host.answers[Self.file] = try JSONEncoder().encode(
      HomeFile(path: "automation.json", text: text, commit: "c1"))
  }
  /// What another device saved, and what waits for approval since then.
  private func theirs() -> AutomationView {
    var view = Samples.routineView("plants", name: "Water the plants")
    view.version = 2
    var sheet = Samples.routineSheet("plants", name: view.name, version: 2, digest: "c")
    sheet.automation["priority"] = .string("low")
    view.waiting = sheet
    return view
  }

  // MARK: What was seen

  @Test func everyActNamesTheRoutineOnTheScreen() async throws {
    let host = HarnessHost()
    try show(Samples.routines().automations, on: host)
    let model = RoutinesModel(bot: nil, stage: Stage(host: host, catalog: Catalog(registrations)))
    await model.load()
    let shop = try #require(model.routine("poppy", "shop"))
    #expect(shop.version == 2 && shop.approvedVersion == 1)
    await model.startNow(shop)
    await model.pause(shop)
    await model.turnOff(shop)
    let seen = JSONValue.object(["version": .integer(2), "approvedVersion": .integer(1)])
    #expect(host.sentNow.map { $0.body["seen"] } == [seen, seen, seen])
  }

  @Test func theOwnerTakesBackWhatItDoesWithoutAQuestion() async throws {
    let host = HarnessHost()
    try show([Samples.report()], on: host)
    let model = RoutinesModel(bot: nil, stage: Stage(host: host, catalog: Catalog(registrations)))
    await model.load()
    let report = try #require(model.routine("poppy", "report"))
    #expect(
      RoutineWords.acts(report.acts ?? []) == [
        "Each time, without asking you: Write to dana@firm.example from Work",
        "Asks you each time: Write to kim@other.example from Work",
      ])
    await model.askFirst(report)
    #expect(host.sentNow.map(\.route) == ["POST /automations/poppy/report/state"])
    #expect(host.sentNow.map { $0.body["state"] } == [.string("ask_first")])
  }

  /// One that was made anew has the same numbers, and one that was changed by hand can have them too.
  @Test func theTagGoesAlongWhereTheMacGaveOne() async throws {
    let (host, _, model) = try await opened()
    #expect(model.view?.seen == .object(["version": .integer(1), "approvedVersion": .integer(1)]))
    var anew = Samples.routineView("plants", name: "Water the plants")
    anew.tag = String(repeating: "1", count: 32)
    try show([anew], on: host)
    try write(Samples.routine("plants", name: "Water every plant"), on: host)
    await model.load()
    #expect(
      model.draft?["name"] == .string("Water every plant"), "it is another one, so it is read")
    await model.list.startNow(try #require(model.view))
    #expect(
      host.sentNow.last?.body["seen"]
        == .object([
          "version": .integer(1), "approvedVersion": .integer(1),
          "tag": .string(String(repeating: "1", count: 32)),
        ]))

    model.draft?.set(stopsAfter: 5)
    await model.save()
    #expect(host.sentNow.last?.body["baseTag"] == .string(String(repeating: "1", count: 32)))
    #expect(host.sentNow.last?.body["baseVersion"] == .integer(1))
  }

  /// Changed here while it was made anew there, under the same number.
  @Test func aChangeIsNotLaidOverOneThatWasMadeAnew() async throws {
    let (host, _, model) = try await opened()
    model.draft?.set(stopsAfter: 5)
    var anew = Samples.routineView("plants", name: "Water the plants")
    anew.tag = String(repeating: "2", count: 32)
    try show([anew], on: host)
    try write(Samples.routine("plants", name: "Water every plant"), on: host)
    await model.save()
    #expect(host.tries == 0 && model.theirs?["name"] == .string("Water every plant"))
    await model.keepMine()
    #expect(host.sentNow.last?.body["baseTag"] == .string(String(repeating: "2", count: 32)))
  }

  @Test func anotherVersionStartsNothingAndIsShown() async throws {
    let (host, stage, model) = try await opened()
    let before = try #require(model.view)
    host.refusal = changed(["version": .integer(2), "approvedVersion": .integer(1)])
    try show([theirs()], on: host)
    await model.list.startNow(before)
    #expect(host.tries == 1 && host.sentNow.isEmpty)
    #expect(model.list.refused[before.place]?.hasPrefix("It was changed on another device") == true)
    #expect(model.list.said[before.place] == nil)
    #expect(model.view?.version == 2 && stage.signing == nil)

    host.refusal = nil
    await model.list.startNow(try #require(model.view))
    #expect(
      host.sentNow.map { $0.body["seen"] } == [
        .object(["version": .integer(2), "approvedVersion": .integer(1)])
      ])
    #expect(model.list.refused.isEmpty)
  }

  @Test func stopNamesWhoHasTheTaskAndHowFarItIs() async throws {
    let host = HarnessHost()
    try show(Samples.board(), on: host)
    let model = TaskBoardModel(bot: nil, stage: Stage(host: host, catalog: Catalog(registrations)))
    await model.load()
    let task = try #require(model.groups.first?.tasks.first)
    host.refusal = changed([
      "toBot": .string("sage"), "state": .string("claimed"), "claimedBy": .string("run_2"),
    ])
    var after = Samples.board()
    (after[0].toBot, after[0].claimedBy) = ("sage", "run_2")
    try show(after, on: host)
    await model.stop(task)
    #expect(host.tries == 1 && host.sentNow.isEmpty)
    #expect(model.refused["tsk_1"]?.contains("nothing was stopped") == true)
    let now = try #require(model.groups.first?.tasks.first)
    #expect(now.toBot == "sage", "the owner sees who has it")

    host.refusal = nil
    await model.stop(now)
    #expect(
      host.sentNow.first?.body["seen"]
        == .object([
          "toBot": .string("sage"), "state": .string("claimed"), "claimedBy": .string("run_2"),
        ]))
  }

  @Test func oneThatIsForAnyBotSaysSoByItsSilence() {
    var task = Samples.boardTask("tsk_2", "Trains", .open)
    task.toBot = nil
    #expect(task.seen == .object(["state": .string("open")]))
  }

  // MARK: Saving

  /// Both devices began from the same version, and the other one was faster by a moment.
  @Test func theMacRefusesTheSecondSaveAndBothAreShown() async throws {
    let (host, _, model) = try await opened()
    model.draft?.set(stopsAfter: 5)
    host.refusal = changed(["version": .integer(2)])
    let list = try JSONEncoder().encode(AutomationsAnswer(automations: [theirs()]))
    host.whenAsked = { host.answers["/automations"] = list }
    await model.save()
    #expect(host.tries == 1 && host.sentNow.isEmpty)
    #expect(model.theirs?["priority"] == .string("low"))
    #expect(model.draft?.stopsAfter == 5 && model.saved == nil && !model.canSave)

    (host.refusal, host.whenAsked) = (nil, nil)
    await model.keepMine()
    #expect(host.sentNow.first?.body["baseVersion"] == .integer(2), "the one that was read")
  }

  /// The list cannot be read, or it can and the routine in it cannot.
  @Test(arguments: [true, false])
  func withoutTheNewestNothingIsSaved(isWholeListGone: Bool) async throws {
    let (host, _, model) = try await opened()
    model.draft?.set(stopsAfter: 5)
    let (list, file) = (host.answers["/automations"], host.answers[Self.file])
    if isWholeListGone {
      host.answers["/automations"] = nil
    } else {
      var newer = Samples.routineView("plants", name: "Water the plants")
      (newer.version, newer.approvedVersion) = (2, 2)
      try show([newer], on: host)
      host.answers[Self.file] = nil
    }
    await model.save()
    #expect(host.tries == 0 && model.saved == nil)
    #expect(model.isChanged && model.draft?.stopsAfter == 5)
    #expect(
      model.problem == RoutineModel.Problem(words: RoutineModel.notRead, canTryAgain: true))

    host.answers["/automations"] = list
    host.answers[Self.file] = file
    #expect(model.canSave, "it can be tried again")
    host.answer = try answer(2)
    await model.save()
    #expect(host.sentNow.count == 1 && !model.isChanged)
  }

  private func answer(_ version: Int, free: Bool = false) throws -> JSONValue {
    let ref = AutomationRef(
      bot: "poppy", slug: "plants", version: version, digest: String(repeating: "b", count: 64))
    return try JSONDecoder().decode(
      JSONValue.self, from: JSONEncoder().encode(AutomationPutAnswer(free: free, ref: ref)))
  }

  /// Also one that costs nothing: saving never switches on.
  @Test func savingSaysHowTheRoutineStands() throws {
    let answer = try answer(2, free: true).read(AutomationPutAnswer.self)
    var view = Samples.routineView("plants", name: "Water the plants")
    #expect(RoutineWords.saved(answer, view) == "Saved. It goes on with the change.")
    view.enabled = false
    #expect(RoutineWords.saved(answer, view) == "Saved. It stays off until you turn it on.")
    view.approvedVersion = nil
    view.waiting = Samples.routineSheet("plants", name: view.name, version: 2)
    #expect(RoutineWords.saved(answer, view) == "Saved. It starts once you approve it.")
    #expect(
      RoutineWords.saved(answer, Samples.held(view, ["owner"])) == "Saved. It is still held.")
  }

  // MARK: What really happened

  private struct Became: Sendable {
    let answer: JSONObject
    let words: String
  }
  private static let became = [
    Became(answer: ["fired": .string("created"), "state": .string("started")], words: "Started."),
    Became(
      answer: ["fired": .string("created"), "state": .string("soon")],
      words: "It starts in a moment."),
    Became(
      answer: ["fired": .string("created"), "state": .string("next")],
      words: "It is next, as soon as your Mac has room for it."),
    Became(
      answer: [
        "fired": .string("folded"), "state": .string("waits"), "joined": .bool(true),
        "why": .string("You have paused everything. It waits for that."),
      ],
      words:
        "One was waiting already, and this joins it. You have paused everything. It waits for that."
    ),
    Became(
      answer: ["fired": .string("created"), "state": .string("waits")],
      words: "It waits for its turn."),
    Became(
      answer: [
        "fired": .string("skipped"), "state": .string("not"),
        "why": .string("It has worked today already, and one like this works once a day."),
      ],
      words:
        "It did not start. It has worked today already, and one like this works once a day."),
    Became(
      answer: ["fired": .string("created"), "state": .string("moon")],
      words: "Your Mac was asked to start it."),
    Became(answer: [:], words: "Your Mac was asked to start it."),
  ]

  @Test func oneThatChangedSinceTheTapSaysWhyItDidNotStart() {
    var last = AutomationLast(at: Date.now.millis, state: "skipped")
    #expect(RoutineWords.last(last, now: .now).hasPrefix("Left out"))
    last.reason = "changed_since"
    let words = RoutineWords.last(last, now: .now)
    #expect(words.hasPrefix("Not started") && words.hasSuffix("since you tapped Run now"))
  }

  @Test(arguments: 0..<8) func runNowSaysWhatBecameOfIt(index: Int) async throws {
    let one = Self.became[index]
    let (host, _, model) = try await opened()
    host.answer = .object(one.answer)
    let view = try #require(model.view)
    await model.list.startNow(view)
    #expect(model.list.said[view.place] == one.words)
  }

  // MARK: Who is asked

  @Test func whoIsAskedStandsInOrderAndWithItsPlace() async throws {
    let far = AutomationModel(name: "Far", isCloud: true)
    let near = AutomationModel(name: "Near", isCloud: false)
    let open = AutomationModel(name: "Third", isCloud: true, byTask: true)
    #expect(RoutineWords.minds([far]) == "It asks Far in the cloud.")
    #expect(
      RoutineWords.minds([far, near]) == "It asks Far in the cloud first, then Near on your Mac.")
    #expect(
      RoutineWords.minds([near, far]) == "It asks Near on your Mac first, then Far in the cloud.")
    #expect(
      RoutineWords.minds([near, open])
        == "It asks Near on your Mac first, then whoever suits the task, now Third in the cloud.")
    #expect(RoutineWords.minds([]) == nil, "work that nobody thinks for")

    let (host, _, model) = try await opened()
    var view = Samples.routineView("plants", name: "Water the plants")
    view.models = [far, near]
    try show([view], on: host)
    await model.load()
    #expect(model.minds == RoutineWords.minds([far, near]))
    // What waits for the signature may ask others than what goes on.
    view.waiting = theirs().waiting
    view.waiting?.models = [near]
    view.version = 2
    try show([view], on: host)
    await model.load()
    #expect(model.minds == RoutineWords.minds([near]))
    model.draft?.set(mind: "primary")
    #expect(model.minds == RoutineWords.mindsChange, "only the Mac knows who that is")
  }
}

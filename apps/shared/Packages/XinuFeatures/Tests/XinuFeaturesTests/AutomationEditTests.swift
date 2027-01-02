import Foundation
import Testing
import XinuCards
import XinuCardsTesting
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// Changing a routine: saving starts nothing, the approved one goes on, and nobody's words are lost (L25, rules 3, 34
/// and 35).
@MainActor @Suite struct AutomationEditTests {
  private static let file = ReadPath.path(
    "/home/file", ["path": "bots/poppy/automations/plants/automation.json"])

  private func text(_ fields: JSONObject) throws -> Data {
    let json = String(decoding: try JSONEncoder().encode(JSONValue.object(fields)), as: UTF8.self)
    return try JSONEncoder().encode(HomeFile(path: "automation.json", text: json, commit: "c1"))
  }
  private func show(_ view: AutomationView, on host: HarnessHost) throws {
    host.answers["/automations"] = try JSONEncoder().encode(AutomationsAnswer(automations: [view]))
  }

  /// One that is on and asks for nothing. Only its file has all of it.
  private func opened(
    _ fields: JSONObject = Samples.routine("plants", name: "Water the plants")
  ) async throws -> (host: HarnessHost, stage: Stage, model: RoutineModel) {
    let host = HarnessHost()
    try show(Samples.routineView("plants", name: "Water the plants"), on: host)
    host.answers[Self.file] = try text(fields)
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let model = RoutineModel(bot: "poppy", slug: "plants", stage: stage)
    await model.load()
    #expect(model.draft != nil && model.problem == nil && !model.isChanged)
    return (host, stage, model)
  }

  private func answer(_ version: Int, free: Bool = false) throws -> JSONValue {
    let ref = AutomationRef(
      bot: "poppy", slug: "plants", version: version, digest: String(repeating: "b", count: 64))
    return try JSONDecoder().decode(
      JSONValue.self, from: JSONEncoder().encode(AutomationPutAnswer(free: free, ref: ref)))
  }

  /// What another device saved meanwhile.
  private func theirs(_ priority: String) -> AutomationView {
    var view = Samples.routineView("plants", name: "Water the plants")
    view.version = 2
    var sheet = Samples.routineSheet("plants", name: view.name, version: 2, digest: "c")
    sheet.automation["priority"] = .string(priority)
    view.waiting = sheet
    return view
  }

  @Test func costsAndPrioritySayWhichVersionTheyDescribe() throws {
    let fresh = try #require(Samples.routines().automations.first)
    #expect(fresh.waiting?.automation["priority"] == .string(fresh.priority))
    var proposal = fresh
    proposal.waiting?.automation["priority"] = .string("low")
    #expect(RoutineWords.cost(proposal).hasSuffix("Low priority."))
    #expect(RoutineWords.cost(proposal, isEditing: true).hasPrefix("Saved version\n"))
    let changed = theirs("low")
    #expect(
      RoutineWords.cost(changed)
        == "Approved version\nAbout 21 times a month, at most $1.05. High priority.")
  }

  @Test func savingSendsTheWholeRoutineAndStartsNothing() async throws {
    let (host, stage, model) = try await opened()
    model.draft?.set(stopsAfter: 5)
    host.answer = try answer(2)
    await model.save()
    #expect(host.sentNow.map(\.route) == ["PUT /automations/poppy/plants"])
    var wanted = Samples.routine("plants", name: "Water the plants")
    wanted["stopAfterResults"] = .integer(5)
    #expect(
      host.sentNow.first?.body == ["automation": .object(wanted), "baseVersion": .integer(1)])
    #expect(!model.isChanged && model.problem == nil)
    #expect(model.saved?.contains("goes on as you approved it") == true)
    #expect(stage.signing == nil, "approving it is an act of its own")
  }

  @Test func whatNeedsNoSignatureSaysThatItHolds() async throws {
    let (host, _, model) = try await opened()
    model.draft?.set(priority: "low")
    host.answer = try answer(2, free: true)
    await model.save()
    #expect(model.saved == "Saved. It goes on with the change.")
  }

  @Test func whatThisAppDoesNotKnowGoesBackAsItCame() async throws {
    var fields = Samples.routine("plants", name: "Water the plants")
    fields["moon"] = .object(["phase": .string("full")])
    let (host, _, model) = try await opened(fields)
    model.draft?.set(missed: "skip")
    host.answer = try answer(2)
    await model.save()
    guard case .object(let sent)? = host.sentNow.last?.body["automation"] else {
      Issue.record("nothing was sent")
      return
    }
    #expect(sent["moon"] == fields["moon"] && sent["missed"] == .string("skip"))
  }

  @Test func nothingIsSentWhileNothingHasChanged() async throws {
    let (host, _, model) = try await opened()
    await model.save()
    model.draft?.set(priority: "high")
    #expect(!model.isChanged, "it was that before")
    await model.save()
    #expect(host.tries == 0)
  }

  /// The Mac would put one over the other without a word, so it is asked before.
  @Test func aChangeOfAnotherDeviceShowsBothAndKeepsMine() async throws {
    let (host, _, model) = try await opened()
    model.draft?.set(stopsAfter: 5)
    try show(theirs("low"), on: host)
    await model.save()
    #expect(host.tries == 0)
    #expect(model.theirs?["priority"] == .string("low"))
    #expect(model.draft?.stopsAfter == 5 && model.isChanged)
    #expect(!model.canSave, "first the owner chooses")

    host.answer = try answer(3)
    await model.keepMine()
    #expect(model.theirs == nil && host.sentNow.count == 1)
    guard case .object(let sent)? = host.sentNow.first?.body["automation"] else {
      Issue.record("nothing was sent")
      return
    }
    #expect(sent["stopAfterResults"] == .integer(5) && sent["priority"] == .string("high"))
    #expect(host.sentNow.first?.body["baseVersion"] == .integer(2), "over the one that was shown")
  }

  @Test func theOtherOneCanBeTaken() async throws {
    let (host, _, model) = try await opened()
    model.draft?.set(stopsAfter: 5)
    try show(theirs("low"), on: host)
    await model.load()
    model.takeTheirs()
    #expect(model.theirs == nil && !model.isChanged)
    #expect(model.draft?["priority"] == .string("low") && model.draft?.stopsAfter == 3)
    #expect(host.tries == 0)
  }

  @Test func withoutAChangeHereTheNewerOneIsShownAtOnce() async throws {
    let (host, _, model) = try await opened()
    try show(theirs("low"), on: host)
    await model.load()
    #expect(model.theirs == nil && model.draft?["priority"] == .string("low"))
  }

  @Test(arguments: [true, false])
  func aRefusalKeepsTheChangeAndOffersAgainOnlyWhatCanHelp(canHelp: Bool) async throws {
    let (host, _, model) = try await opened()
    model.draft?.set(each: 1_000_000)
    host.refusal = DaemonError.refused(
      ErrorBody(
        code: canHelp ? .hostBusy : .invalidArgument, message: "", retryable: canHelp,
        details: canHelp ? nil : ["field": .string("budget")]))
    await model.save()
    #expect(model.isChanged && model.draft?.each == 1_000_000)
    #expect(model.problem?.canTryAgain == canHelp)
    #expect(model.saved == nil)
    model.draft?.set(each: 100_000)
    #expect(model.canSave && model.problem == nil, "another change can be tried")
  }

  /// The answer was lost, and the list says that the change has arrived.
  @Test func whatWasSavedAllTheSameIsNoProblem() async throws {
    let (host, _, model) = try await opened()
    model.draft?.set(priority: "low")
    host.refusal = TransportError.hostSilent
    // Its first look still finds the old version, as the change is not sent yet.
    await model.save()
    #expect(model.isChanged && model.problem != nil)
    try show(theirs("low"), on: host)
    await model.load()
    #expect(!model.isChanged && model.theirs == nil && model.problem == nil)
  }

  @Test func whoLeavesThePageFindsTheChangeAgain() async throws {
    let (_, stage, model) = try await opened()
    model.draft?.set(stopsAfter: 10)
    let again = RoutineModel(bot: "poppy", slug: "plants", stage: stage)
    #expect(again.isChanged && again.draft?.stopsAfter == 10)
    again.drop()
    #expect(!RoutineModel(bot: "poppy", slug: "plants", stage: stage).isChanged)
  }

  @Test func withoutTheMacNothingIsSentAndTheChangeStays() async throws {
    let (host, _, model) = try await opened()
    model.draft?.set(stopsAfter: 5)
    host.link = .unreachable
    await model.save()
    #expect(!model.canSave && model.isChanged && host.tries == 0)
  }
}

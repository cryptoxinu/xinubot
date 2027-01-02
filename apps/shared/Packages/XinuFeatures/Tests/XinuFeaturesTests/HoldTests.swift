import Foundation
import Testing
import XinuCards
import XinuCardsTesting
import XinuProtocol
import XinuSigning
import XinuSync

@testable import XinuFeatures

/// Each reason why a routine stands still is named with what ends it, and nothing starts while one is left (L25, rules
/// 33, 35 and 36).
@MainActor @Suite struct HoldTests {
  private func opened(_ all: AutomationsAnswer = Samples.routines()) async throws -> (
    host: HarnessHost, stage: Stage, model: RoutinesModel
  ) {
    let host = HarnessHost()
    host.answers["/automations"] = try JSONEncoder().encode(all)
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let model = RoutinesModel(bot: nil, stage: stage)
    await model.load()
    #expect(model.isLoaded && model.problem == nil)
    return (host, stage, model)
  }
  private func signed(_ stage: Stage) throws -> [AutomationRef] {
    let item = try #require(stage.signing)
    guard case .owner(.automation(let body)) = item.request else {
      Issue.record("it asks for something else")
      return []
    }
    #expect(body.purpose == .enable)
    return body.items
  }

  @Test func everyCauseSaysWhatEndsIt() {
    let ends: [(String, RoutineHold.End)] = [
      ("owner", .approval), ("budget", .approval), ("restore", .approval),
      ("failures", .approval), ("mandate", .approval), ("check_failed", .approval),
      ("model", .approval), ("device", .approval), ("unread", .result),
      ("account:acc_1", .connection("acc_1")),
    ]
    let view = Samples.held(Samples.routineView("shop", name: "The shop"), ends.map(\.0))
    #expect(view.reasons.map(\.end) == ends.map(\.1))
    let words = view.reasons.map(\.words)
    #expect(Set(words).count == ends.count, "each has words of its own")
    for word in words { #expect(word.split(separator: ". ").count == 2, "cause and end: \(word)") }
  }

  /// The list of causes is open: a newer Mac says its own words.
  @Test func anUnknownCauseIsSaidInTheWordsOfTheMac() {
    let view = Samples.held(
      Samples.routineView("shop", name: "The shop"), ["owner", "moon"],
      said: ["You paused it.", "The moon is not full."])
    #expect(view.reasons[1].words == "The moon is not full." && view.reasons[1].end == .unknown)
    #expect(view.reasons[0].words == RoutineWords.hold("owner"))
    let silent = Samples.held(view, ["moon"])
    #expect(!silent.reasons[0].words.isEmpty)
    #expect(view.state == .held && silent.state == .held)
  }

  @Test func theStatesOfTheList() async throws {
    let (_, _, model) = try await opened()
    func state(_ slug: Slug) -> RoutineState? { model.routine("poppy", slug)?.state }
    #expect(state("plants") == .on && state("shop") == .on)
    #expect(state("letters") == .needsApproval, "it never began")
    #expect(state("news") == .needsApproval, "what would happen has changed")
    #expect(RoutineWords.state(.needsApproval) == "Needs your approval")
    #expect(state("rent") == .held && state("sport") == .held && state("birds") == .held)
    #expect(state("week-ahead") == .off, "what came with a new bot asks for nothing")
    #expect(model.routine("poppy", "shop")?.hasChangeWaiting == true)
  }

  @Test func onlyWhatWasApprovedAndIsFreeCanStartNow() async throws {
    let (host, _, model) = try await opened()
    #expect(Set(model.routines.filter(\.canStartNow).map(\.slug)) == ["plants", "shop"])
    for view in model.routines { await model.startNow(view) }
    #expect(
      Set(host.sentNow.map(\.route)) == [
        "POST /automations/poppy/plants/run", "POST /automations/poppy/shop/run",
      ])
  }

  @Test func eachHoldLeadsToItsEnd() async throws {
    let (host, stage, model) = try await opened()
    let rent = try #require(model.routine("poppy", "rent"))
    await model.end(rent.reasons[0], of: rent)
    let opens = stage.surface ?? stage.pageSurface
    #expect(opens?.surface == ConnectionsSurface.id && opens?.parameters["account"] == "acc_1")
    #expect(stage.signing == nil)
    await model.end(rent.reasons[1], of: rent)
    #expect(try signed(stage) == [try #require(rent.again).ref])

    let birds = try #require(model.routine("poppy", "birds"))
    await model.end(birds.reasons[0], of: birds)
    #expect(stage.talk == birds.threadId)
    #expect(host.sentNow.isEmpty)
  }

  @Test func pausingNeedsNoSignature() async throws {
    let (host, stage, model) = try await opened()
    let plants = try #require(model.routine("poppy", "plants"))
    await model.pause(plants)
    await model.turnOff(plants)
    #expect(
      host.sentNow.map(\.route)
        == Array(repeating: "POST /automations/poppy/plants/state", count: 2))
    #expect(host.sentNow.map { $0.body["state"] } == [.string("pause"), .string("disable")])
    #expect(stage.signing == nil)
  }

  @Test func oneSignatureNamesTheVersionAndTheNumberOfEach() async throws {
    let (_, stage, model) = try await opened()
    #expect(Set(model.asking.map(\.slug)) == ["letters", "news", "rent", "shop"])
    #expect(model.picked == model.asking)
    model.pick(try #require(model.routine("poppy", "news")), false)
    await model.approve(model.picked)
    let items = try signed(stage)
    #expect(Set(items.map(\.slug)) == ["letters", "rent", "shop"])
    let shop = try #require(items.first { $0.slug == "shop" })
    #expect(shop.version == 2, "the change that waits, and not what goes on already")
    #expect(shop.digest == String(repeating: "c", count: 64))
  }

  /// What opens a door goes with the signature on its own text, and never with one on a list.
  @Test func oneThatOpensSomethingIsSignedByItself() async throws {
    var all = Samples.routines()
    let place = try #require(all.automations.firstIndex { $0.slug == "letters" })
    all.automations[place].proposal = "prp_door"
    all.automations[place].waits =
      "Does not unlock the front door yet: that waits for your signature."
    let (host, stage, model) = try await opened(all)
    let door = try #require(model.routine("poppy", "letters"))
    #expect(Set(model.asking.map(\.slug)) == ["news", "rent", "shop"])
    #expect(door.state == .needsApproval && !door.canStartNow)

    await model.approve([door])
    #expect(stage.signing == nil, "it was answered elsewhere, so there is nothing to sign")
    let waits = ProposalRecord(
      id: "prp_door", kind: .automation, target: "bots/poppy/automations/letters/automation.json",
      diff: "Coming home", origin: .agent, source: .object([:]), tainted: false, state: .open,
      createdAt: 1)
    host.suggestions = [waits]
    await model.approve([door])
    let item = try #require(stage.signing)
    guard case .owner(.proposal(let body)) = item.request else {
      Issue.record("it asks for something else")
      return
    }
    #expect(body.proposalId == waits.id && body.diffDigest == sha256Hex(waits.diff))
  }

  /// What the owner read is what they sign. The sheet reads the list anew and refuses a number that is gone.
  @Test func aNumberThatChangedNeedsANewSignature() async throws {
    let (demo, workspace) = try await open(.empty)
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let model = RoutinesModel(bot: nil, stage: stage)
    let before = try JSONEncoder().encode(Samples.routines())
    await demo.daemon.turn {
      $0.beside = { method, path, _ in (method, path) == ("GET", "/automations") ? before : nil }
    }
    await model.load()
    await model.approve([try #require(model.routine("poppy", "letters"))])
    let sheet = try #require(stage.signing)
    let first = SigningModel(sheet, workspace: workspace) {}
    await first.load()
    guard case .owner = first.content else {
      Issue.record("the sheet does not show what waits")
      return
    }

    var all = Samples.routines()
    all.automations[0].waiting?.ref.digest = String(repeating: "9", count: 64)
    let after = try JSONEncoder().encode(all)
    await demo.daemon.turn {
      $0.beside = { method, path, _ in (method, path) == ("GET", "/automations") ? after : nil }
    }
    let second = SigningModel(sheet, workspace: workspace) {}
    await second.load()
    second.end(of: second.reading, isVisible: true)
    #expect(!second.canSign)
    guard case .refused = second.content else {
      Issue.record("the old number can still be signed")
      return
    }
  }

  @Test func withoutTheMacTheListStaysAndNothingIsSent() async throws {
    let (host, stage, model) = try await opened()
    host.link = .unreachable
    host.failure = TransportError.unreachable
    // Another page of the same app shows it at once, too.
    let again = RoutinesModel(bot: "poppy", stage: stage)
    #expect(again.isLoaded && again.routines.count == model.routines.count)
    await again.load()
    #expect(again.isLoaded && again.problem != nil)
    let plants = try #require(again.routine("poppy", "plants"))
    await again.startNow(plants)
    await again.pause(plants)
    await again.approve(again.picked)
    #expect(host.tries == 0 && stage.signing == nil)
  }

  /// What the pages say of an act, of who is asked, of the cost and of a copy.
  private func said() -> [String] {
    let changed = DaemonError.refused(
      ErrorBody(
        code: .conflict, message: "", retryable: false,
        details: ["reason": .string("changed"), "state": .string("open")]))
    let states: [AutomationRunAnswer.State] = [
      .started, .soon, .next, .waits, .not, .unknown("new"),
    ]
    let views = Samples.routines().automations
    let ref = AutomationRef(bot: "poppy", slug: "shop", version: 2, digest: "d")
    var all = [
      RoutineWords.begun(nil), RoutineWords.minds(Samples.minds) ?? "", RoutineWords.mindsChange,
      RoutineWords.problem(changed), TaskBoardWords.problem(changed), RoutineModel.notRead,
      RoutineModel.dropped,
    ]
    for state in states {
      let answer = AutomationRunAnswer(fired: .folded, state: state, joined: true)
      all.append(RoutineWords.begun(answer))
    }
    for view in views {
      all.append(RoutineWords.saved(AutomationPutAnswer(free: false, ref: ref), view))
    }
    for task in Samples.board() { all.append(TaskBoardWords.cost(task)) }
    for isLive in [true, false] {
      let age = ListAge(readAt: .now)
      all.append(age.words(isLive: isLive, lastSeen: nil, problem: nil, now: .now) ?? "")
    }
    return all
  }

  @Test func theWordsOfThePagesAreNoneOfOurs() {
    let causes = [
      "owner", "budget", "restore", "unread", "failures", "mandate", "check_failed", "model",
      "device", "account:acc_1", "moon",
    ]
    let last = ["running", "done", "nothing_to_do", "gated_out", "failed", "skipped", "new"].map {
      RoutineWords.last(AutomationLast(at: 0, state: $0), now: .now)
    }
    let shown =
      causes.map { RoutineWords.hold($0) } + last + [
        RoutineWords.title, RoutineWords.card, RoutineWords.card("Poppy"), RoutineWords.sayIt,
        RoutineWords.tryCheck, RoutineWords.startAgain, RoutineWords.approve,
        RoutineWords.changeWaits, RoutineWords.approve(2), RoutineWords.asking(1),
        RoutineWords.asking(2), RoutineWords.checkAsk, TaskBoardWords.title, TaskBoardWords.card,
        TaskBoardWords.stopQuestion, TaskBoardWords.stopLine,
        RoutineDraft(Samples.routine(), version: 1, when: "every day").plain,
      ]
    // "Run now" is what the plan calls that act, and the only one.
    let ours = /\b(automations?|runs?|triggers?|cron|models?|versions?|digests?)\b/.ignoresCase()
    for words in shown + said() {
      #expect(words.firstMatch(of: ours) == nil, "“\(words)” has a word of ours")
    }
  }
}

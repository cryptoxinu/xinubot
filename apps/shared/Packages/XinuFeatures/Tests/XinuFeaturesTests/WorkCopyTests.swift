import Foundation
import Testing
import XinuCards
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuStore

@testable import XinuFeatures
@testable import XinuSync

/// Without the Mac the routines and the tasks stand as they were read last, with their age, and nothing is done by them
/// (L25, rule 1).
@MainActor @Suite struct WorkCopyTests {
  private let then = Date(timeIntervalSince1970: 1_800_000_000)
  private var now: Date { then + 3 * 24 * 60 * 60 }
  private static let file = ReadPath.path(
    "/home/file", ["path": "bots/poppy/automations/plants/automation.json"])

  /// The device as it is after a start of the app on which the Mac answered.
  private func read() async throws -> [String: ListCopy] {
    let host = HarnessHost()
    host.answers["/automations"] = try JSONEncoder().encode(Samples.routines(now: then))
    for state in TaskBoardModel.states {
      host.answers[ReadPath.path("/tasks", ["state": state.rawValue])] = try JSONEncoder().encode(
        TasksPage(tasks: Samples.board(now: then).filter { $0.state == state }))
    }
    let text = String(
      decoding: try JSONEncoder().encode(
        JSONValue.object(Samples.routine("plants", name: "Water the plants"))), as: UTF8.self)
    host.answers[Self.file] = try JSONEncoder().encode(
      HomeFile(path: "automation.json", text: text, commit: "c1"))
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let one = RoutineModel(bot: "poppy", slug: "plants", stage: stage, now: { then })
    await one.load()
    let board = TaskBoardModel(bot: nil, stage: stage, now: { then })
    await board.load()
    #expect(one.list.canAct && one.draft != nil && board.canStop, "an answer is no copy")
    #expect(one.list.age.words(isLive: true, lastSeen: nil, problem: nil, now: now) == nil)
    return host.lists
  }

  private func nextStart(_ link: LinkState = .unreachable) async throws -> (
    host: HarnessHost, stage: Stage
  ) {
    let host = HarnessHost()
    (host.lists, host.link) = (try await read(), link)
    host.failure = TransportError.unreachable
    return (host, Stage(host: host, catalog: Catalog(registrations)))
  }

  private func says(_ age: ListAge, _ host: HarnessHost) throws {
    #expect(age.isCopy && age.readAt == then)
    let words = try #require(
      age.words(isLive: host.link.isLive, lastSeen: nil, problem: nil, now: now))
    #expect(words.contains("This is from \(Words.moment(then, now: now))."))
  }

  /// The second case: there is a connection, and the first answer has not come.
  @Test(arguments: [LinkState.unreachable, .live])
  func theRoutinesAreThereAndNothingIsDoneByThem(link: LinkState) async throws {
    let (host, stage) = try await nextStart(link)
    let model = RoutinesModel(bot: nil, stage: stage, now: { now })
    await model.showCopy()
    #expect(model.routines.count == 8 && !model.canAct)
    try says(model.age, host)
    await model.load()
    #expect(model.routines.count == 8 && model.problem != nil && !model.canAct)
    try says(model.age, host)
    for view in model.routines {
      await model.startNow(view)
      await model.pause(view)
      await model.turnOff(view)
    }
    await model.approve(model.picked)
    #expect(host.tries == 0 && stage.signing == nil)
  }

  @Test func oneRoutineCanBeReadInFullAndNotSaved() async throws {
    let (host, stage) = try await nextStart()
    let model = RoutineModel(bot: "poppy", slug: "plants", stage: stage, now: { now })
    await model.load()
    #expect(model.draft?.fields == Samples.routine("plants", name: "Water the plants"))
    try says(model.list.age, host)
    model.draft?.set(stopsAfter: 5)
    #expect(!model.canSave)
    await model.save()
    #expect(host.tries == 0 && model.isChanged)
  }

  /// What is kept of the whole belongs to an earlier version than the list has.
  @Test func anOlderWholeIsNotShownForANewerOne() async throws {
    let (host, stage) = try await nextStart()
    var all = Samples.routines(now: then)
    all.automations[7].version = 2
    host.lists[RoutineShelf.name] = ListCopy(
      json: try JSONEncoder().encode(all), readAt: then.millis)
    let model = RoutineModel(bot: "poppy", slug: "plants", stage: stage, now: { now })
    await model.load()
    #expect(model.view?.version == 2 && model.draft == nil)
  }

  @Test(arguments: [LinkState.unreachable, .live])
  func theTasksAreThereAndNoneIsStopped(link: LinkState) async throws {
    let (host, stage) = try await nextStart(link)
    let model = TaskBoardModel(bot: nil, stage: stage, now: { now })
    await model.load()
    #expect(model.groups.map(\.state) == [.claimed, .open, .done, .cancelled])
    #expect(!model.canStop)
    try says(model.age, host)
    for task in model.groups.flatMap(\.tasks) { await model.stop(task) }
    #expect(host.tries == 0)
  }

  @Test func theFirstAnswerTakesItsPlace() async throws {
    let (host, stage) = try await nextStart(.live)
    let model = RoutinesModel(bot: nil, stage: stage, now: { now })
    await model.load()
    host.failure = nil
    host.answers["/automations"] = try JSONEncoder().encode(
      AutomationsAnswer(automations: [Samples.routineView("plants", name: "Water the plants")]))
    await model.load()
    #expect(model.routines.map(\.slug) == ["plants"] && model.canAct && model.problem == nil)
    #expect(host.lists[RoutineShelf.name]?.readAt == now.millis)
  }

  // MARK: Removals

  /// A page that is open, and no line to the Mac: what was read may have the words that went.
  @Test func aRemovalTakesThemFromTheOpenPages() async throws {
    let (host, stage) = try await nextStart()
    let list = RoutinesModel(bot: nil, stage: stage, now: { now })
    let one = RoutineModel(bot: "poppy", slug: "plants", stage: stage, now: { now })
    let board = TaskBoardModel(bot: nil, stage: stage, now: { now })
    await one.load()
    await board.load()
    #expect(list.isLoaded && one.draft != nil && board.isLoaded)
    host.purges += 1
    for _ in 0..<2 {
      #expect(!list.isLoaded && list.routines.isEmpty && list.age == ListAge())
      #expect(one.view == nil && one.draft == nil && one.kept == nil)
      #expect(!board.isLoaded && board.groups.isEmpty && board.age == ListAge())
      // Nor do they come back when the page asks and nobody answers.
      await one.load()
      await board.load()
    }
  }

  @Test func anAnswerFromBeforeARemovalIsNotShown() async throws {
    let (host, stage) = try await nextStart(.live)
    host.failure = nil
    let clean = Samples.routineView("plants", name: "Clean")
    let old = try JSONEncoder().encode(Samples.routines(now: then))
    let new = try JSONEncoder().encode(AutomationsAnswer(automations: [clean]))
    host.answers["/automations"] = old
    host.whenRead = { path in
      guard path == "/automations" else { return }
      host.answers[path] = new
      host.whenRead = nil
      host.purges += 1
    }
    let model = RoutinesModel(bot: nil, stage: stage, now: { now })
    await model.load()
    #expect(model.routines.map(\.name) == ["Clean"] && model.canAct)
    #expect(
      host.lists[RoutineShelf.name]?.read(as: AutomationsAnswer.self)?.automations.count == 1)
  }

  @Test func noTaskComesBackWithALateAnswer() async throws {
    let (host, stage) = try await nextStart(.live)
    host.failure = nil
    func path(_ state: TaskState, after: String? = nil) -> String {
      ReadPath.path("/tasks", ["state": state.rawValue, "after": after])
    }
    func page(_ id: TaskId, _ title: String, _ state: TaskState, next: String? = nil) throws -> Data
    {
      try JSONEncoder().encode(
        TasksPage(tasks: [Samples.boardTask(id, title, state)], next: next))
    }
    for state in TaskBoardModel.states {
      host.answers[path(state)] = try JSONEncoder().encode(TasksPage(tasks: []))
    }
    host.answers[path(.claimed)] = try page("tsk_1", "Gone", .claimed)
    let clean = try page("tsk_1", "Clean", .claimed)
    host.answers[path(.done)] = try page("tsk_3", "Clean", .done, next: "d2")
    host.answers[path(.done, after: "d2")] = try page("tsk_4", "Gone", .done)
    // The removal comes after the first of the four answers, so a part of the list is from before it.
    let first = path(.claimed)
    host.whenRead = { asked in
      guard asked == first else { return }
      host.answers[first] = clean
      host.whenRead = nil
      host.purges += 1
    }
    let model = TaskBoardModel(bot: nil, stage: stage, now: { now })
    await model.load()
    #expect(model.groups.flatMap(\.tasks).map(\.title) == ["Clean", "Clean"])

    host.whenRead = { _ in
      host.whenRead = nil
      host.purges += 1
    }
    await model.earlier(.done)
    #expect(!model.isLoaded)
    await model.load()
    #expect(model.groups.flatMap(\.tasks).map(\.title) == ["Clean", "Clean"])
  }

  /// The change has the whole routine in it, so saving it would write the removed words again.
  @Test(arguments: [false, true])
  func aChangeFromBeforeARemovalIsNeverSaved(isOnItsWay: Bool) async throws {
    let (host, stage) = try await nextStart(.live)
    host.failure = nil
    host.answers["/automations"] = try JSONEncoder().encode(Samples.routines(now: then))
    func file(_ prompt: String) throws -> Data {
      var fields = Samples.routine("plants", name: "Water the plants")
      fields["prompt"] = .string(prompt)
      let text = String(
        decoding: try JSONEncoder().encode(JSONValue.object(fields)), as: UTF8.self)
      return try JSONEncoder().encode(HomeFile(path: "automation.json", text: text, commit: "c1"))
    }
    host.answers[Self.file] = try file("Gone")
    let clean = try file("Clean")
    let model = RoutineModel(bot: "poppy", slug: "plants", stage: stage, now: { now })
    await model.load()
    model.draft?.set(stopsAfter: 5)
    #expect(model.isChanged)
    if isOnItsWay {
      // The owner has tapped "Save", and the page looks for the newest first.
      host.whenRead = { _ in
        host.answers[Self.file] = clean
        host.whenRead = nil
        host.purges += 1
      }
    } else {
      host.answers[Self.file] = clean
      host.purges += 1
      #expect(!model.isChanged && !model.canSave)
      await model.load()
    }
    await model.save()
    #expect(host.tries == 0)
    #expect(model.draft?["prompt"] == .string("Clean") && !model.isChanged)
    #expect(model.problem?.words == RoutineModel.dropped)
    model.draft?.set(stopsAfter: 5)
    #expect(model.canSave && model.problem == nil, "it can be made again")
  }

  @Test func aChangeThatWasLeftGoesTooAndTheOwnerIsTold() async throws {
    let (host, stage) = try await nextStart()
    let model = RoutineModel(bot: "poppy", slug: "plants", stage: stage, now: { now })
    await model.load()
    model.draft?.set(stopsAfter: 5)
    host.purges += 1
    // Another page is the first to look.
    await RoutinesModel(bot: nil, stage: stage, now: { now }).load()
    #expect(RoutineShelf.of(stage).drafts.isEmpty)
    let again = RoutineModel(bot: "poppy", slug: "plants", stage: stage, now: { now })
    #expect(again.draft == nil && !again.isChanged)
    await again.load()
    #expect(again.problem?.words == RoutineModel.dropped)
  }

  /// The log of the Mac was jumped over, and nobody knows yet whether words were removed in between.
  @Test func whileARemovalMayHaveBeenMissedNothingKeptIsShown() async throws {
    let (host, stage) = try await nextStart()
    let one = RoutineModel(bot: "poppy", slug: "plants", stage: stage, now: { now })
    let board = TaskBoardModel(bot: nil, stage: stage, now: { now })
    await one.load()
    await board.load()
    one.draft?.set(stopsAfter: 5)
    #expect(one.isChanged && board.isLoaded)
    host.isUnsure = true
    #expect(!one.list.isLoaded && one.view == nil && one.draft == nil && !board.isLoaded)
    // Nor from what the device has kept, when the app was started anew.
    let fresh = Stage(host: host, catalog: Catalog(registrations))
    let (list, tasks) = (
      RoutinesModel(bot: nil, stage: fresh), TaskBoardModel(bot: nil, stage: fresh)
    )
    await list.load()
    await tasks.load()
    await one.load()
    #expect(!list.isLoaded && !tasks.isLoaded && one.draft == nil)

    // Nothing was removed after all, so all of it is there again, and the change too.
    host.isUnsure = false
    #expect(one.list.isLoaded && one.draft?.stopsAfter == 5 && one.isChanged && board.isLoaded)
    #expect(one.problem?.words != RoutineModel.dropped)
    await list.load()
    await tasks.load()
    #expect(list.isLoaded && tasks.isLoaded)
  }

  /// The words of the line itself: unsure, then a snapshot that tells of a removal.
  @Test func whatTheLineSaysReachesBothPages() async throws {
    let (demo, workspace) = try await open(.empty)
    try await answer(demo, name: "Water the plants")
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let list = RoutinesModel(bot: nil, stage: stage)
    let board = TaskBoardModel(bot: nil, stage: stage)
    await list.load()
    await board.load()
    #expect(list.canAct && board.groups.count == 1)

    workspace.news.lostTrack()
    #expect(!list.isLoaded && !list.canAct && !board.isLoaded && !board.canStop)
    workspace.news.keptTrack()
    #expect(list.canAct && board.canStop)
    let missed = MissedEntry(
      kind: .purge, id: "tmb_1", refs: ["thr_gone"], proof: Proof(keyId: "key", sig: "sig"), n: 1)
    for (entries, isReplaced) in [([missed], false), ([], true)] {
      workspace.news.caughtUp(entries, isReplaced: isReplaced)
      #expect(!list.isLoaded && !board.isLoaded)
      await list.load()
      await board.load()
      #expect(list.canAct && board.canStop)
    }
  }

  #if os(macOS)
    /// The line stays live during a snapshot, and no event tells of what was jumped over.
    @Test func aJumpMakesBothPagesReadAgain() async throws {
      let (demo, workspace) = try await open(.empty)
      try await answer(demo, name: "Before")
      let stage = Stage(host: workspace, catalog: Catalog(registrations))
      let list = RoutinesModel(bot: nil, stage: stage)
      let board = TaskBoardModel(bot: nil, stage: stage)
      let pages = [Heard(RoutinesPage(list)), Heard(TaskBoardPage(board))]
      func names() -> [String] {
        list.routines.map(\.name) + board.groups.flatMap(\.tasks).map(\.title)
      }
      try await eventually("both have read") { names() == ["Before", "Before"] }
      try await answer(demo, name: "After")
      #expect(workspace.link.isLive && names() == ["Before", "Before"])
      workspace.news.caughtUp([], isReplaced: false)
      try await eventually("both have read again") { names() == ["After", "After"] }
      withExtendedLifetime(pages) {}
    }
  #endif

  /// One routine and one task, both of this name.
  private func answer(_ demo: Demo, name: String) async throws {
    let routines = try JSONEncoder().encode(
      AutomationsAnswer(automations: [Samples.routineView("plants", name: name)]))
    let tasks = try JSONEncoder().encode(
      TasksPage(tasks: [Samples.boardTask("tsk_1", name, .claimed)]))
    let none = try JSONEncoder().encode(TasksPage(tasks: []))
    let claimed = ReadPath.path("/tasks", ["state": TaskState.claimed.rawValue])
    await demo.daemon.turn {
      $0.beside = { method, path, _ in
        guard method == "GET" else { return nil }
        if path == claimed { return tasks }
        return path == "/automations" ? routines : path.hasPrefix("/tasks?") ? none : nil
      }
    }
  }

  /// The same with the store and the line of the app.
  @Test func theStoreOfTheAppKeepsThemUntilSomethingIsRemoved() async throws {
    let (demo, workspace) = try await open(.empty)
    let all = try JSONEncoder().encode(Samples.routines(now: then))
    await demo.daemon.turn {
      $0.beside = { method, path, _ in (method, path) == ("GET", "/automations") ? all : nil }
    }
    let first = RoutinesModel(
      bot: nil, stage: Stage(host: workspace, catalog: Catalog(registrations)), now: { then })
    await first.load()
    #expect(first.canAct && first.routines.count == 8)

    let next = RoutinesModel(
      bot: nil, stage: Stage(host: workspace, catalog: Catalog(registrations)), now: { now })
    await next.showCopy()
    #expect(next.routines.count == 8 && next.age == ListAge(readAt: then, isCopy: true))
    #expect(!next.canAct)

    try await remove(from: demo, workspace)
    #expect(!first.isLoaded && !next.isLoaded)
    #expect(try await workspace.store.list(RoutineShelf.name) == nil)
    await next.showCopy()
    #expect(!next.isLoaded)
  }

  /// The answer was on its way when words were removed, so it can still have them.
  @Test func anAnswerThatARemovalOvertookIsReadAgain() async throws {
    let (demo, workspace) = try await open(.empty)
    var answers = ["before", "after"]
    let shown = try await workspace.readList("a list", at: 1) {
      if answers.count == 2 { try await remove(from: demo, workspace) }
      return [answers.removeFirst()]
    }
    #expect(shown.list == ["after"] && shown.purges == workspace.purges && answers.isEmpty)
    #expect(try await workspace.store.list("a list")?.read(as: [String].self) == ["after"])
  }

  /// A list that notes where it was written and read.
  private struct Noted: Codable, Sendable {
    var onMain: [Bool] = []
    init() {}
    init(from decoder: any Decoder) throws {
      onMain = try decoder.singleValueContainer().decode([Bool].self) + [Thread.isMainThread]
    }
    func encode(to encoder: any Encoder) throws {
      var box = encoder.singleValueContainer()
      try box.encode([Thread.isMainThread])
    }
  }

  /// Thousands of rows take a while to write and to read, and the page is moved with a finger meanwhile.
  @Test func aLongListIsWrittenAndReadBesideThePage() async throws {
    let (_, workspace) = try await open(.empty)
    _ = try await workspace.readList("a list", at: 1) { Noted() }
    let kept = try #require(await workspace.copy(of: "a list", as: Noted.self))
    #expect(kept.list.onMain == [false, false], "first how it was written, then how it was read")
  }

  private func remove(from demo: Demo, _ workspace: Workspace) async throws {
    let before = workspace.purges
    let purge = XinuProtocol.PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: ["thr_gone"], seqs: [],
      proof: Proof(keyId: "key", sig: "sig"))
    await demo.daemon.append(.purgeApplied(purge), in: nil)
    try await eventually("the device heard of it") { workspace.purges > before }
  }
}

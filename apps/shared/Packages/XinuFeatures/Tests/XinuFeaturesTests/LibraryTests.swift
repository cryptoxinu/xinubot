import Foundation
import Look
import Testing
import XinuCards
import XinuCardsTesting
import XinuProtocol
import XinuSync

@testable import XinuFeatures

@MainActor @Suite struct LibraryTests {
  private func file(_ name: String, blob: String = "a", bot: Slug = "atlas") -> LibraryFile {
    LibraryFile(
      blob: String(repeating: blob, count: 64), name: name, mediaType: "text/plain", size: 24,
      threadId: "thr_sample", bot: bot, space: "work", createdAt: 1)
  }

  private func task(_ id: String, from: Slug, to: Slug, answer: String = "") -> TaskRecord {
    TaskRecord(
      id: id, space: "work", title: "Check the route",
      body: [
        "text": .string("Compare the trains"),
        "notes": .array([.object(["text": .string("Two travellers")])]),
        "report": .object(["text": .string(answer), "runId": .string("internal")]),
      ], state: .done, origin: .agent, mode: .readOnly, fromBot: from, toBot: to,
      threadId: "thr_sample", createdAt: 1)
  }

  @Test func filePagesKeepTheirSearchAndOnlyRemoveExactDuplicates() async throws {
    let host = LibraryFixture()
    let model = LibraryModel(host: host)
    let first = file("A+B & C.txt")
    let renamed = file("A+B & C copy.txt")
    let changed = file(first.name, blob: "b")
    let path = "/library/files?bot=atlas&q=A%2BB%20%26%20C"
    try host.answer(
      path, LibraryFilesPage(files: [first, file(first.name, bot: "fern")], next: "c1"))
    try host.answer(
      path + "&after=c1", LibraryFilesPage(files: [first, renamed, changed, changed]))
    await model.read(LibrarySearch(.bot("atlas"), words: " A+B & C\n"))
    #expect(model.files.map(\.record) == [first])
    #expect(model.next[.files] == "c1")
    await model.more(.files)
    #expect(model.files.map(\.record) == [first, renamed, changed])
    #expect(model.next[.files] == nil)
    let shown = try #require(model.files.first?.file)
    #expect(shown == ShownFile(name: first.name, blob: first.blob, size: 24))
    #expect(shown.canBeViewed)
    #expect(host.loaded.contains(path + "&after=c1"))
    #expect(host.loaded.contains("/tasks?bot=atlas"))
  }

  @Test func delegatedTasksMatchEitherBotAndSearchContinuesAfterAnEmptyPage() async throws {
    let host = LibraryFixture()
    let model = LibraryModel(host: host)
    let sent = task("tsk_sent", from: "atlas", to: "fern", answer: "Blue line")
    let received = task("tsk_received", from: "fern", to: "atlas", answer: "Blue line")
    try host.answer(
      "/tasks?bot=atlas",
      TasksPage(
        tasks: [
          task("tsk_other", from: "fern", to: "elm", answer: "Blue line"),
          task("tsk_unrelated", from: "atlas", to: "fern"),
        ], next: "older"))
    try host.answer("/tasks?bot=atlas&after=older", TasksPage(tasks: [sent], next: "last"))
    try host.answer("/tasks?bot=atlas&after=last", TasksPage(tasks: [sent, received]))
    await model.read(LibrarySearch(.bot("atlas"), words: "blue"))
    #expect(model.tasks.map(\.record) == [sent])
    #expect(model.next[.tasks] == "last")
    await model.more(.tasks)
    #expect(model.tasks.map(\.record) == [sent, received])
    #expect(model.next[.tasks] == nil)
    let item = try #require(model.tasks.first)
    #expect(item.state == "Done")
    #expect(item.detail == "Compare the trains\n\nTwo travellers\n\nBlue line")
    #expect(!LibrarySearch(.bot("atlas"), words: "internal").includes(item))
  }

  @Test func spaceSearchReadsOnlyItsNotesAndOpensTheRightBotsAbility() async throws {
    let host = LibraryFixture()
    let model = LibraryModel(host: host)
    let folder = "spaces/work/notes"
    let path = folder + "/journey.md"
    let titleMatch = folder + "/train-times.md"
    host.entries = [
      titleMatch, path, path, "bots/atlas/notes/train.md", folder + "/../private.md",
      folder + "/sub/train.md", folder + "/train.yaml",
    ]
    host.text[path] = "Take a train to the coast."
    let ability = TaskRow(
      name: "route", title: "Plan a trip", when: "When asked", line: "Compare trains",
      used: 1, madeBy: .owner, space: "work")
    var other = ability
    other.space = "personal"
    host.taught = ["atlas": [other, ability], "fern": [ability], "elm": [ability]]
    await model.read(LibrarySearch(.space("work", bots: ["atlas", "fern"]), words: "train"))
    #expect(host.loaded.contains("/library/files?space=work&q=train"))
    #expect(host.loaded.contains("/tasks?space=work"))
    #expect(host.home == [folder, path])
    #expect(model.notes.map(\.place) == [.file(titleMatch), .file(path)])
    #expect(model.notes.first?.title == "train times")
    #expect(model.abilities.map(\.id) == ["atlas/route", "fern/route"])
    let item = try #require(model.abilities.last)
    let face = BotFace(slug: item.bot, name: "Fern")
    guard case .open(let surface, let parameters) = item.open(face) else {
      Issue.record("A learned task should open its note")
      return
    }
    #expect(surface == CanDoSurface.id)
    #expect(parameters["bot"] == "fern")
    #expect(parameters["task"] == "route")
  }

  @Test func aBotSearchOpensTheTaughtTaskInTheRegisteredSheet() async throws {
    let host = LibraryFixture()
    host.taught["fern"] = [
      TaskRow(
        name: "fares", title: "Watch ticket prices", when: "Each morning",
        line: "Tell me when a fare drops", used: 3, madeBy: .owner, space: "work")
    ]
    let model = LibraryModel(host: host)
    await model.read(LibrarySearch(.bot("fern"), words: "ticket"))
    let ability = try #require(model.abilities.first)
    let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
    let face = BotFace(slug: ability.bot, name: "Fern")
    await stage.perform(ability.open(face), card: nil)
    let route = try #require(stage.surface)
    #expect(route.surface == CanDoSurface.id)
    #expect(route.parameters["bot"] == "fern")
    #expect(route.parameters["task"] == "fares")
  }

  @Test func aLateFilePageCannotEnterASecondSearchEvenAfterReturningToTheSameBot() async throws {
    let host = LibraryFixture()
    let model = LibraryModel(host: host)
    let bot = LibrarySearch(.bot("atlas"))
    let path = "/library/files?bot=atlas"
    try host.answer(path, LibraryFilesPage(files: [file("first.txt")], next: "old"))
    try host.answer(path + "&after=old", LibraryFilesPage(files: [file("late.txt")], next: "older"))
    await model.read(bot)
    host.beforeReturning[path + "&after=old"] = {
      await model.read(LibrarySearch(.space("personal", bots: [])))
      #expect(model.isEmpty)
      #expect(model.next.isEmpty)
      try host.answer(path, LibraryFilesPage(files: [file("current.txt")]))
      await model.read(bot)
    }
    await model.more(.files)
    #expect(model.files.map(\.file.name) == ["current.txt"])
    #expect(model.next.isEmpty)
    #expect(model.reading.isEmpty)
    #expect(model.problems.isEmpty)
  }

  @Test func emptyAndFailedAreDifferentAndRetryKeepsTheOtherSections() async throws {
    let host = LibraryFixture()
    let model = LibraryModel(host: host)
    let bot = LibrarySearch(.bot("fern"))
    await model.read(bot)
    #expect(model.isEmpty && model.problems.isEmpty)
    host.entries = ["bots/fern/notes/routes.md"]
    let path = "/library/files?bot=fern"
    host.beforeReturning[path] = { throw DaemonError.down }
    await model.read(bot)
    #expect(model.problems[.files] != nil)
    #expect(model.notes.map(\.title) == ["routes"])
    try host.answer(path, LibraryFilesPage(files: [file("station.txt", bot: "fern")]))
    await model.more(.files)
    #expect(model.problems.isEmpty)
    #expect(model.files.count == 1 && model.notes.count == 1)
    #expect(host.home == [bot.folder, bot.folder])
  }

  @Test func aSecondDeviceAndARefreshNeverInheritEarlierReferences() async throws {
    let phone = LibraryFixture()
    let mac = LibraryFixture()
    let first = LibraryModel(host: phone)
    let second = LibraryModel(host: mac)
    let question = LibrarySearch(.bot("atlas"))
    let path = "/library/files?bot=atlas"
    try phone.answer(path, LibraryFilesPage(files: [file("private.txt")]))
    await first.read(question)
    await second.read(question)
    #expect(first.files.count == 1)
    #expect(second.files.isEmpty)
    // The host no longer lists the lost attachment.
    try phone.answer(path, LibraryFilesPage(files: []))
    await first.refresh()
    #expect(first.files.isEmpty)
  }

  @Test func bothLibrariesHaveAWayBackOnTheMac() {
    let desk = Desk()
    desk.go(to: .you)
    desk.go(to: .library(nil))
    #expect(desk.isInSettings)
    desk.back()
    #expect(desk.spot == .page(.you))
    desk.go(to: .bot("atlas"))
    desk.go(to: .library("atlas"))
    #expect(!desk.isInSettings)
    desk.go(to: .file("bots/atlas/notes/routes.md"))
    desk.back()
    #expect(desk.spot == .page(.library("atlas")))
  }
}

@MainActor final class LibraryFixture: LibraryHost {
  var loaded: [String] = []
  var beforeReturning: [String: @MainActor () async throws -> Void] = [:]
  var home: [String] = []
  var entries: [String] = []
  var text: [String: String] = [:]
  var taught: [Slug: [TaskRow]] = [:]
  private var answers: [String: Data] = [:]

  func answer(_ path: String, _ value: some Encodable) throws {
    answers[path] = try JSONEncoder().encode(value)
  }

  func load<A: Decodable & Sendable>(_ path: String, as type: A.Type) async throws -> A {
    loaded.append(path)
    let data =
      answers[path] ?? Data((path.hasPrefix("/tasks?") ? #"{"tasks":[]}"# : #"{"files":[]}"#).utf8)
    let work = beforeReturning.removeValue(forKey: path)
    try await work?()
    return try JSONDecoder().decode(type, from: data)
  }

  func homeFile(_ path: String) async throws -> HomeFile {
    home.append(path)
    if let value = text[path] { return HomeFile(path: path, text: value, commit: "sample") }
    return HomeFile(
      path: path, text: "", commit: "", files: entries.map { HomeEntry(path: $0, commit: "sample") }
    )
  }

  func tasks(of bot: Slug) async throws -> TaskList {
    TaskList(bot: bot, tasks: taught[bot] ?? [])
  }
}

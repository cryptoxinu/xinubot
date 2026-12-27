import Foundation
import Look
import SwiftUI
import Testing
import XinuCardsTesting
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuDemo
@testable import XinuFeatures

/// Where a talk stands, and what brings it back from there.
@MainActor @Suite("phone.shelf") struct TalkShelfTests {
  @MainActor private struct Desk {
    let demo: Demo
    let workspace: Workspace
    let roster: RosterModel
    let stage: Stage
    let following: Task<Void, Never>

    var entry: RosterModel.Entry? { roster.entry("poppy") }
    func thread(_ id: ThreadId) throws -> ThreadRecord {
      try #require(roster.threads[id]?.thread)
    }
  }

  private func desk() async throws -> Desk {
    let (demo, workspace) = try await open(.scene("shelf"))
    let roster = RosterModel(workspace: workspace)
    let following = Task { await roster.follow() }
    try await eventually("the talks are there, and the work after them") {
      roster.entry("poppy").map { !$0.away.isEmpty && !$0.asides.isEmpty } == true
    }
    return Desk(
      demo: demo, workspace: workspace, roster: roster,
      stage: Stage(host: workspace, catalog: Catalog(registrations)), following: following)
  }

  @Test func eachTalkIsListedWhereItStands() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let entry = try #require(desk.entry)
    let listed = Set(entry.threads.map(\.id))
    #expect(listed.isSuperset(of: [DemoScenes.boats, DemoScenes.menu, DemoScenes.gifts]))
    #expect(listed.isDisjoint(with: [DemoScenes.tent, DemoScenes.paint]))
    #expect(entry.asleep.map(\.id) == [DemoScenes.tent])
    #expect(entry.away.map(\.id) == [DemoScenes.paint])
    #expect(entry.asides.map(\.thread.title) == ["A question beside the work"])
    // The menu of a talk begins with what the owner put on top, and holds only the list.
    let menu = desk.roster.siblings(of: DemoScenes.boats).map(\.id)
    #expect(menu.first == DemoScenes.menu && Set(menu) == listed)
    // One that is put away can still be opened, under the face of its bot.
    #expect(desk.roster.face(of: DemoScenes.paint).name == "Poppy")
  }

  @Test func whatIsPutAwayLosesItsPinAndUndoGivesBothBack() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let isMoved = try await desk.stage.move(desk.thread(DemoScenes.menu), .putAway)
    #expect(isMoved)
    try await eventually("it is away") {
      desk.entry?.away.map(\.id).contains(DemoScenes.menu) == true
    }
    #expect(try desk.thread(DemoScenes.menu).pinnedAt == nil)
    let undo = try #require(desk.stage.done?.undo)
    _ = try await desk.workspace.now(undo)
    try await eventually("it stands on top again") {
      desk.entry?.threads.first { $0.id == DemoScenes.menu }?.thread.pinnedAt != nil
    }
  }

  @Test func undoPuttingAwayASleepingTalkRestoresItsDayAndPin() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    // The fake reports UTC as the owner's zone. Give it a real 08:00 wake time.
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    let later = Date(millis: try #require(try desk.thread(DemoScenes.tent).asleepUntil))
    let morning = try #require(calendar.date(bySettingHour: 8, minute: 0, second: 0, of: later))
    let tent = sleepingTalk(await desk.demo.daemon.id("thr"), until: morning)
    await desk.demo.daemon.add(thread: tent)
    let day = TalkShelf.day(morning, in: .gmt)
    #expect(await desk.stage.move(tent, .pin))
    try await eventually("the sleeping talk is pinned") {
      desk.roster.threads[tent.id]?.thread.pinnedAt != nil
    }
    let pinned = try desk.thread(tent.id)
    #expect(await desk.stage.move(pinned, .putAway))
    try await eventually("it is away") { try desk.thread(tent.id).archivedAt != nil }
    let undo = try #require(desk.stage.done?.undo)
    #expect(undo.body["until"] == .string(day))
    _ = try await desk.workspace.now(undo)
    try await eventually("it sleeps again with its pin") {
      let restored = try desk.thread(tent.id)
      guard let until = restored.asleepUntil else { return false }
      return restored.pinnedAt != nil && TalkShelf.day(Date(millis: until)) == day
    }
  }

  private func sleepingTalk(_ id: ThreadId, until: Date) -> ThreadRecord {
    ThreadRecord(
      id: id, bot: "poppy", space: "personal", title: "Tent", sessionNo: 1,
      labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
      asleepUntil: until.millis, createdAt: 1)
  }

  // The same instant can be eight in the morning on two different days.
  @Test(arguments: [
    ("Asia/Tokyo", "2027-01-18T23:00:00Z", "2027-01-19"),
    ("Pacific/Kiritimati", "2027-01-18T18:00:00Z", "2027-01-19"),
    ("Pacific/Honolulu", "2027-01-18T18:00:00Z", "2027-01-18"),
  ])
  func undoWakeUsesTheOwnersMorning(zone: String, instant: String, day: String) async throws {
    let host = HarnessHost()
    host.answers["/usage"] = try JSONEncoder().encode(["zone": zone])
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let morning = try Date(instant, strategy: .iso8601)
    let talk = sleepingTalk("thr_1", until: morning)
    #expect(await stage.move(talk, .wake))
    let undo = try #require(stage.done?.undo)
    #expect(undo.body == ["place": .string("asleep"), "until": .string(day)])
    guard case .string(let sent)? = undo.body["until"] else { return }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: zone))
    let parts = sent.split(separator: "-").compactMap { Int($0) }
    try #require(parts.count == 3)
    let restored = calendar.date(
      from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 8))
    #expect(restored?.millis == talk.asleepUntil)
  }

  @Test func wakeStillWorksWithoutGuessingAnUnknownOrChangedClock() async throws {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let morning = try Date("2027-01-18T23:00:00Z", strategy: .iso8601)
    let talk = sleepingTalk("thr_1", until: morning)
    #expect(await stage.move(talk, .wake))
    #expect(stage.done?.words == "The talk is awake. The old wake time could not be checked.")
    #expect(stage.done?.undo == nil)
    for zone in ["Unknown/Place", "America/Los_Angeles"] {
      host.answers["/usage"] = try JSONEncoder().encode(["zone": zone])
      #expect(await stage.move(talk, .wake))
      #expect(stage.done != nil && stage.done?.undo == nil)
      #expect(stage.problem == nil)
    }
  }

  /// What still works or waits stays where the owner sees it, and the words say which of the two it is.
  @Test func aTalkAtWorkIsNotPutAway() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let isMoved = try await desk.stage.move(desk.thread(DemoScenes.boats), .putAway)
    #expect(!isMoved)
    #expect(desk.stage.done == nil)
    #expect(
      desk.stage.problem == "Something is still being done in this talk. Wait for it, or stop it.")
    #expect(try desk.thread(DemoScenes.boats).archivedAt == nil)
  }

  @Test func aTalkSleepsUntilItsDayAndWakesWhenTheOwnerWrites() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let day = TalkShelf.day(Date(timeIntervalSinceNow: 7 * 24 * 3600))
    try await desk.stage.move(desk.thread(DemoScenes.gifts), .sleep(until: day))
    try await eventually("it sleeps") {
      desk.entry?.asleep.map(\.id).contains(DemoScenes.gifts) == true
    }
    let until = try #require(try desk.thread(DemoScenes.gifts).asleepUntil)
    #expect(TalkShelf.day(Date(millis: until)) == day)
    try await desk.workspace.send(
      [.text(TextBlock(text: "One more idea", inputKind: .typed))], in: DemoScenes.gifts)
    try await eventually("it is awake") {
      desk.entry?.threads.map(\.id).contains(DemoScenes.gifts) == true
    }
  }

  @Test func theFileOfATalkIsReadToItsEnd() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let messages = await desk.demo.daemon.messages.filter { $0.threadId == DemoScenes.boats }
    #expect(messages.count > 2, "it takes more than one part")
    let file = try await TalkFile.read(DemoScenes.boats, from: desk.workspace)
    let text = String(decoding: file.data, as: UTF8.self)
    #expect(file.name == "Boats to the island.md")
    #expect(text.hasPrefix("# Boats to the island\n"))
    #expect(text.contains("The last one leaves at 21:40.") && text.contains("takes bicycles"))
    #expect(text.components(separatedBy: "Compare every boat").count == 2, "each part once")
  }

  @Test func savingATalkReportsOnlyWriteFailuresAndKeepsThePathPrivate() {
    let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
    let url = URL(fileURLWithPath: "/private/secret-talk.md", isDirectory: false)
    TalkFile.finished(.success(url), on: stage)
    #expect(stage.problem == nil)
    TalkFile.finished(.failure(CocoaError(.userCancelled)), on: stage)
    #expect(stage.problem == nil)
    TalkFile.finished(.failure(CancellationError()), on: stage)
    #expect(stage.problem == nil)
    let failure = CocoaError(.fileWriteNoPermission, userInfo: [NSFilePathErrorKey: url.path])
    TalkFile.finished(.failure(failure), on: stage)
    #expect(stage.problem == "The file could not be put there. Try another place.")
  }

  @Test func aDayAndTheWayBackAreWhatTheMacReads() throws {
    let zone = try #require(TimeZone(identifier: "Pacific/Auckland"))
    #expect(TalkShelf.day(Date(timeIntervalSince1970: 1_798_810_000), in: zone) == "2027-01-02")
    let back = TalkShelf.backInList("thr_1", isPinned: true)
    #expect(back.route == "PUT /threads/thr_1/place")
    #expect(back.body == ["place": .string("list"), "pinned": .bool(true)])
    #expect(
      TalkShelf.mutation(.sleep(until: "2027-01-19"), "thr_1").body
        == ["place": .string("asleep"), "until": .string("2027-01-19")])
  }

  @Test(arguments: [
    (1, "Something in this talk still waits for you."),
    (3, "3 things in this talk still wait for you."),
  ])
  func whatWaitsIsCounted(count: Int, words: String) {
    let body = ErrorBody(
      code: .conflict, message: "", retryable: false,
      details: ["reason": .string("waits"), "count": .integer(Int64(count))])
    #expect(TalkShelf.problem(DaemonError.refused(body)) == words)
  }
}

/// What helps to call a bot with @. The Mac alone decides who was called.
@Suite("phone.mentions") struct MentionTests {
  private static func bot(
    _ slug: Slug, _ name: String, _ spaces: [Slug] = ["personal"], state: BotRecord.State = .active
  ) -> BotRecord {
    var bot = DemoScenes.bot(slug, name, "egg", "tomato", primary: false, spaces)
    bot.state = state
    return bot
  }
  private static let bots = [
    bot("poppy", "Poppy"), bot("atlas", "Atlas"), bot("ada", "Ada"),
    bot("ledger", "Ledger", ["work"]),
    bot("old", "Alder", state: .archived),
  ]

  private func offered(_ text: String) -> [Slug] {
    Mentions.offered(for: text, among: Self.bots, besides: "poppy", in: "personal").map(\.slug)
  }

  @Test func onlyWhoCanComeIsOffered() {
    #expect(offered("Ask @") == ["ada", "atlas"])
    #expect(offered("Ask @a") == ["ada", "atlas"])
    #expect(offered("@AT") == ["atlas"])
    #expect(offered("Ask @l").isEmpty, "Ledger does not work in this space")
    #expect(offered("Ask @Atlas").isEmpty && offered("Ask @Atlas about it").isEmpty)
    #expect(offered("mail to me@a").isEmpty && offered("no call here").isEmpty)
  }

  @Test func aTapWritesTheWholeName() throws {
    let atlas = try #require(Self.bots.first { $0.slug == "atlas" })
    #expect(Mentions.completed("Ask @at", with: atlas, among: Self.bots) == "Ask @Atlas ")
    let twin = Self.bot("atlas-2", "Atlas")
    #expect(Mentions.completed("@", with: twin, among: Self.bots + [twin]) == "@atlas-2 ")
  }
}

/// A question beside the work of a talk, and a bot that was called into it.
@MainActor @Suite("phone.beside") struct BesideTests {
  private func model(
    _ workspace: Workspace
  ) async throws -> (model: ThreadModel, follow: Task<Void, Never>) {
    let model = ThreadModel(DemoScenes.boats, workspace: workspace)
    let follow = Task { await model.follow() }
    try await eventually("the work is there") { model.canStop }
    return (model, follow)
  }

  @Test func aQuestionBesideTheWorkLeavesTheWorkAlone() async throws {
    let (demo, workspace) = try await open(.scene("shelf"))
    let (model, follow) = try await model(workspace)
    defer { follow.cancel() }
    let job = try #require(model.content.run?.id)
    model.composer.isBeside = true
    model.text = "How warm is it there?"
    await model.send()
    #expect(!model.composer.isBeside, "the next message is one to the work again")
    try await eventually("the answer stands in the talk") {
      model.content.messages.contains { $0.role == .peer && $0.words.contains("still time") }
    }
    let question = try #require(
      await demo.daemon.messages.first { $0.words == "How warm is it there?" })
    #expect(question.beside == true && question.runId != job)
    #expect(model.content.run?.id == job && model.canStop)
    let rows = model.items.map(\.id)
    #expect(rows.contains("beside \(question.id)"))
  }

  @Test func eachWorkIsStoppedAlone() async throws {
    let (demo, workspace) = try await open(.scene("shelf"))
    let (model, follow) = try await model(workspace)
    defer { follow.cancel() }
    try await eventually("Atlas is at work") { model.content.asides.map(\.guest) == ["atlas"] }
    let aside = try #require(model.content.asides.first)
    await demo.daemon.turn { $0.holds = "/runs/" }
    let stop = Task { await model.stop(aside) }
    try await eventually("it is being stopped") { model.isStopping(aside.id) }
    #expect(!model.isStopping, "the work of the talk goes on")
    await demo.daemon.letGo()
    await stop.value
    try await eventually("it is gone") { model.content.asides.isEmpty }
    #expect(model.canStop)
  }

  /// Where the work said something in between, the answer names its question. Right below it nothing is said twice.
  @Test func anAnswerNamesTheQuestionThatIsNotRightAboveIt() {
    func message(
      _ id: MessageId, _ role: MessageRecord.Role, _ text: String, asked: MessageId? = nil
    ) -> MessageRecord {
      MessageRecord(
        id: id, threadId: "t", role: role, source: role == .owner ? .owner : .bot,
        blocks: [.text(TextBlock(text: text))], origin: .agent,
        guest: role == .peer ? "atlas" : nil, asked: asked, beside: role == .owner ? true : nil,
        createdAt: 1)
    }
    var content = ThreadContent()
    content.messages = [
      message("m1", .owner, "First\nquestion"), message("m2", .peer, "At once", asked: "m1"),
      message("m3", .owner, "Second"), message("m4", .bot, "The work goes on"),
      message("m5", .peer, "Later", asked: "m3"), message("m6", .peer, "From before", asked: "m0"),
    ]
    let rows = Timeline.rows(content)
    #expect(
      rows.map(\.id) == [
        "at 1", "m1", "beside m1", "m2", "m3", "beside m3", "m4", "asked m5", "m5", "asked m6",
        "m6",
      ])
    #expect(rows.contains(.asked("m5", "Second")) && rows.contains(.asked("m6", "")))
  }
}

/// The rows of a talk with several at work, one below the other.
@MainActor @Suite("phone.beside") struct BesidePictures {
  @Test(arguments: [DynamicTypeSize.large, .accessibility3]) func howTheRowsLook(
    size: DynamicTypeSize
  ) {
    let poppy = BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato)
    let atlas = BotFace(slug: "atlas", name: "Atlas", shape: .drop, colour: .teal)
    let page = VStack(alignment: .leading, spacing: Space.m) {
      AskedLine(words: "Is there still a boat tonight, and does it take bicycles?")
      PeerNote(text: "Yes. The last one leaves at 21:40.", guest: atlas)
      AskedLine(words: "")
      PeerNote(text: "Seven evenings, two of them without meat.", guest: nil)
      AsideLine(bot: atlas, isOwn: false, isStopping: false) {}
      AsideLine(bot: poppy, isOwn: true, isStopping: false) {}
      AsideLine(bot: atlas, isOwn: false, isStopping: true) {}
    }
    let problems = LookPicture.check(
      page.padding(Space.l), "beside-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}

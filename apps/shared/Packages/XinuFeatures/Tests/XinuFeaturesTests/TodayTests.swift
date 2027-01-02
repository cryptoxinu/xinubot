import Foundation
import Look
import SwiftUI
import Synchronization
import Testing
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuDemo
@testable import XinuFeatures

/// The day on one screen: what an answer does to its row, wherever it was given, and what is kept with no network.
@MainActor @Suite("phone.today") struct TodayTests {
  @MainActor private struct Desk {
    let demo: Demo
    let workspace: Workspace
    let model: TodayModel
    let stage: Stage
    let following: Task<Void, Never>

    func rows(_ part: TodayPart.Name) -> [TodayRow] {
      model.today?.parts.first { $0.name == part }?.rows ?? []
    }

    func row(_ part: TodayPart.Name, _ place: Int = 0) throws -> TodayRow {
      let rows = rows(part)
      return try #require(rows.indices.contains(place) ? rows[place] : nil)
    }

    func titles() -> [String] { (model.today?.parts ?? []).flatMap(\.rows).map(\.title) }

    func leave() async throws {
      await demo.daemon.turn {
        $0.unreachable = .noInternet
        $0.cut()
      }
      try await eventually("no connection") { !workspace.link.isLive }
    }

    func comeBack() async {
      await demo.daemon.turn { $0.unreachable = nil }
      await workspace.retry()
    }
  }

  private func desk(_ scene: String = "day") async throws -> Desk {
    let (demo, workspace) = try await open(.scene(scene))
    let model = TodayModel(workspace: workspace)
    let following = Task { await model.follow() }
    await model.load()
    return Desk(
      demo: demo, workspace: workspace, model: model,
      stage: Stage(host: workspace, catalog: Catalog(registrations)), following: following)
  }

  // MARK: Answers

  @Test func anAnswerIsOnItsRowAtOnceAndTheRowGoesWhenTheMacHasIt() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let row = try desk.row(.due)
    #expect(desk.model.mark(row) == nil)
    await desk.model.act(.done, on: row, desk.stage)
    try await eventually("the row is gone") { !desk.titles().contains(row.title) }
    #expect(await desk.demo.daemon.reminded.map(\.state) == [.done])
    #expect(await desk.demo.daemon.reminded.first?.firingId == row.on?.firingId)
    #expect(desk.stage.done?.words == "“\(row.title)” is done.")
    // What is left of the day is still there.
    #expect(desk.titles().contains("Put the bins out"))
  }

  @Test func undoBringsTheRowBackWithoutItsAnswer() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let row = try desk.row(.due)
    await desk.model.act(._1h, on: row, desk.stage)
    try await eventually("the row is gone") { !desk.titles().contains(row.title) }
    let undo = try #require(desk.stage.done?.undo)
    try await desk.workspace.queue(undo)
    try await eventually("the row is back") {
      await desk.model.load()
      return desk.titles().contains(row.title)
    }
    #expect(desk.model.mark(row) == nil)
    #expect(await desk.demo.daemon.reminded.map(\.state) == [.snooze, .undo])
  }

  @Test func withNoNetworkItWaitsAndIsSentOnce() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let row = try desk.row(.due)
    try await desk.leave()
    await desk.model.act(.done, on: row, desk.stage)
    try await eventually("it waits") {
      desk.model.mark(row) == .waits("Done. Waiting to send")
    }
    #expect(desk.titles().contains(row.title), "nothing is gone before the Mac knows")
    #expect(desk.stage.done == nil, "nothing can be taken back that was not done")
    #expect(await desk.demo.daemon.reminded.isEmpty)
    await desk.comeBack()
    try await eventually("the row is gone") { !desk.titles().contains(row.title) }
    #expect(await desk.demo.daemon.reminded.count == 1)
  }

  /// The same reminder has a card in its talk. An answer there is one here.
  @Test func anAnswerGivenInTheTalkIsOnTheRow() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let row = try desk.row(.due)
    try await desk.leave()
    let card = try #require(try await desk.workspace.store.card(DemoScenes.dentist))
    let effect = try ReminderModule.model(card).answer(.done)
    guard case .queue(let mutation) = effect else {
      Issue.record("an answer goes through the outbox")
      return
    }
    try await desk.workspace.queue(mutation)
    try await eventually("it waits") {
      desk.model.mark(row) == .waits("Done. Waiting to send")
    }
    // Another reminder of the same bot has no answer by that.
    #expect(desk.model.mark(try desk.row(.due, 1)) == nil)
  }

  @Test func whatTheMacRefusesIsSaidAndCanBeAnsweredAgain() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let row = try desk.row(.due)
    await desk.demo.daemon.turn {
      $0.beside = { _, path, _ in
        guard path.hasPrefix("/reminders/") else { return nil }
        throw Refusal(.conflict)
      }
    }
    await desk.model.act(.done, on: row, desk.stage)
    try await eventually("it is refused") {
      if case .refused = desk.model.mark(row) { true } else { false }
    }
    #expect(desk.model.mark(row)?.isOver == false)
    #expect(desk.stage.done == nil)
    await desk.demo.daemon.turn { $0.beside = nil }
    await desk.model.act(.done, on: row, desk.stage)
    try await eventually("the row is gone") { !desk.titles().contains(row.title) }
    #expect(try await desk.workspace.store.outbox().isEmpty, "the refused one is no more")
  }

  @Test func oneThingOfAListIsPutAwayAndTheOtherStays() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let (first, second) = (try desk.row(.space), try desk.row(.space, 1))
    await desk.model.act(.dismiss, on: first, desk.stage)
    try await eventually("the row is gone") { !desk.titles().contains(first.title) }
    #expect(desk.titles().contains(second.title))
    #expect(desk.model.mark(second) == nil)
    #expect(desk.stage.done?.undo == nil, "the Mac cannot bring it back, so nothing is promised")
  }

  @Test func lessLikeThisLeavesTheRowAndCanBeTakenBack() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let row = try desk.row(.space)
    await desk.model.hear(.less, of: DemoScenes.findings, desk.stage)
    #expect(await desk.demo.daemon.attention.map(\.word) == [.less])
    #expect(desk.titles().contains(row.title))
    let undo = try #require(desk.stage.done?.undo)
    try await desk.workspace.queue(undo)
    try await eventually("heard") { await desk.demo.daemon.attention.count == 2 }
    #expect(await desk.demo.daemon.attention.map(\.word) == [.less, .more])
  }

  @Test func whatWasNoticedIsPreparedAndCanBeTakenBack() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let row = try desk.row(.people)
    #expect(row.actions.map { TodayWords.name($0, of: row) } == ["Draft it", "Done"])
    await desk.model.act(.draft, on: row, desk.stage)
    try await eventually("it stands with what is ready") {
      desk.rows(.prepared).first?.title == row.title
    }
    #expect(desk.model.mark(try desk.row(.prepared))?.isOver != true, "it can still be answered")
    let undo = try #require(desk.stage.done?.undo)
    try await desk.workspace.queue(undo)
    try await eventually("it asks again") { desk.rows(.people).first?.title == row.title }
    let said = await desk.demo.daemon.noticed
    #expect(said.map(\.state) == [.yes, .undo] && said.first?.act == .draft)
  }

  @Test func whatIsNotRightGoes() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let row = try desk.row(.people)
    await desk.model.notRight(row, desk.stage)
    try await eventually("the row is gone") { !desk.titles().contains(row.title) }
    #expect(await desk.demo.daemon.noticed.map(\.state) == [.notRight])
    #expect(desk.stage.done?.undo != nil)
  }

  // MARK: Reading

  /// Many cards at once ask twice: once for the first, and once for all that came while it was on its way.
  @Test func manyNewsAreOneMoreReading() async throws {
    let desk = try await desk()
    desk.following.cancel()
    let reads = Reads()
    await desk.demo.daemon.turn {
      $0.beside = { method, path, _ in
        if method == "GET", path == "/today" { reads.count() }
        return nil
      }
    }
    let all = (0..<20).map { _ in Task { await desk.model.load() } }
    for one in all { await one.value }
    #expect((1...2).contains(reads.all))
  }

  @Test func theLastDayIsThereWithNoNetwork() async throws {
    let desk = try await desk()
    desk.following.cancel()
    try await desk.leave()
    let later = TodayModel(workspace: desk.workspace)
    let following = Task { await later.follow() }
    defer { following.cancel() }
    try await eventually("the kept day is shown") { later.today == desk.model.today }
    await later.load()
    #expect(later.today != nil && later.problem == nil)
  }

  @Test func aMacWithoutADayLeavesTheRowOut() async throws {
    let desk = try await desk("quiet")
    defer { desk.following.cancel() }
    #expect(desk.model.today == nil)
  }

  @Test func whatIsHeldBackCanBeHeardAgain() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let answer: HeldBackAnswer = try await desk.workspace.load(
      ReadPath.path("/attention/held", ["days": "7"]))
    let row = try #require(answer.rows.first { $0.reason == .youSaidLess })
    await desk.model.hear(.more, of: row.itemId, desk.stage)
    let said = await desk.demo.daemon.attention
    #expect(said.map(\.itemId) == [row.itemId] && said.map(\.word) == [.more])
  }

  /// The answer of the list is the one that the card of the message takes.
  @Test func whatABotIsAboutToSendCanBeTakenBackFromTheList() async throws {
    let desk = try await desk()
    defer { desk.following.cancel() }
    let path = ReadPath.path("/activity", ["days": "7"])
    let before: ActivityAnswer = try await desk.workspace.load(path)
    let row = try #require(before.rows.first)
    #expect(row.state == .waiting && row.cardId == DemoScenes.goesAlone)
    let start = Date(millis: try #require(row.undoUntil)) - 5
    try await desk.workspace.queue(try #require(DoneForYou.undo(row, now: start)))
    try await eventually("it has left the list") {
      let after: ActivityAnswer? = try? await desk.workspace.load(path)
      return after?.rows.count == before.rows.count - 1
    }
    let card = try #require(await desk.demo.daemon.cards.first { $0.id == row.cardId })
    guard case .draft(let draft) = card.body else {
      Issue.record("it is a draft")
      return
    }
    #expect(draft.state == .open && draft.actionId == nil && draft.undoUntil == nil)
  }
}

/// Every state of a row, one below the other. The times are words here, so the picture is the same in every zone.
@MainActor @Suite("phone.today") struct TodayPictures {
  @Test(arguments: [DynamicTypeSize.large, .accessibility3]) func howTheRowsLook(
    size: DynamicTypeSize
  ) {
    let answers = ["Done", "In an hour"].map { DayAct(id: $0, words: $0) {} }
    let less = [DayAct(id: "less", words: "Less like this") {}]
    let marks: [TodayModel.Mark?] = [
      nil, .said("Done"), .waits("In an hour. Waiting to send"),
      .refused("This was answered somewhere else already."),
    ]
    let page = VStack(alignment: .leading, spacing: 0) {
      GroupLabel("Due today")
      ForEach(Array(marks.enumerated()), id: \.offset) { place, mark in
        DayRow(
          id: "\(place)", title: "Call the dentist back", line: "Every six months", time: "9:30",
          acts: answers, mark: mark, open: {}
        ) {
          Tile("bell")
        }
      }
      GroupLabel("Personal")
      DayRow(
        id: "found", title: "The coast train is 12 EUR cheaper",
        line: "The fare you watch fell today, and it ends with the week.",
        acts: [DayAct(id: "away", words: "Dismiss") {}], more: less, open: {}
      ) {
        Tile("doc.text")
      }
      DayRow(id: "held", title: "2 things were held back today", open: {}) { Tile("moon") }
    }
    let problems = LookPicture.check(
      page.padding(.vertical, Space.l), "today-\(size == .large ? "usual" : "largest")", size: size,
      hasMenu: true)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}

private final class Reads: Sendable {
  private let number = Mutex(0)
  func count() { number.withLock { $0 += 1 } }
  var all: Int { number.withLock { $0 } }
}

@Suite("phone.today") struct TodayWordsTests {
  private let now = Calendar.current.date(
    from: DateComponents(year: 2027, month: 1, day: 6, hour: 10))!

  private func row(_ title: String, at: Date? = nil) -> TodayRow {
    TodayRow(id: title, kind: "reminder", title: title, at: at?.millis, actions: [], more: [])
  }
  private func day(_ parts: [(TodayPart.Name, [TodayRow])], next: TodayRow? = nil) -> Today {
    Today(
      asOf: now.millis, quiet: parts.isEmpty, next: next,
      parts: parts.map { TodayPart(name: $0.0, rows: $0.1) })
  }

  @Test func theLineBesideTheBotsSaysTheNearestThing() {
    let call = row("Call back")
    #expect(
      TodayWords.line(day([(.needsYou, [row("x")]), (.due, [call])]), now: now) == "Call back")
    #expect(TodayWords.line(day([(.prepared, [call])]), now: now) == "One thing for you")
    #expect(
      TodayWords.line(day([(.people, [call]), (.space, [call, call])]), now: now)
        == "3 things for you")
    #expect(TodayWords.line(day([(.needsYou, [call])]), now: now) == "Something needs you")
    #expect(TodayWords.line(day([]), now: now) == "Nothing needs you")
    #expect(TodayWords.line(day([], next: call), now: now) == "Next: Call back")
  }

  @Test func aTimeOfTodayIsOnlyAnHour() {
    let hour = { (date: Date) in date.formatted(date: .omitted, time: .shortened) }
    let day = 86_400.0
    #expect(TodayWords.time((now + 3600).millis, now: now) == hour(now + 3600))
    #expect(TodayWords.time((now + day).millis, now: now) == "Tomorrow, \(hour(now + day))")
    #expect(TodayWords.time((now + 2 * day).millis, now: now).hasSuffix(", \(hour(now))"))
    #expect(TodayWords.time((now - day).millis, now: now) != hour(now - day))
  }

  /// Nothing names an hour that no source has named, and what comes in ten days does not stand under "Due today".
  @Test func aWholeDayHasNoHour() {
    let day = 86_400.0
    let time = { (at: Date) in TodayWords.time(at.millis, isWholeDay: true, now: self.now) }
    #expect(time(now - 7200) == "Today" && time(now + day) == "Tomorrow")
    #expect(time(now + 2 * day) == (now + 2 * day).formatted(.dateTime.weekday(.wide)))
    #expect(time(now + 10 * day) == (now + 10 * day).formatted(.dateTime.day().month(.abbreviated)))
    #expect(TodayWords.heading(TodayPart(name: .coming, rows: [])) == "Coming")
    var bill = row("Pay", at: now)
    bill.wholeDay = true
    #expect(TodayWords.line(self.day([(.due, [bill])]), now: now) == "Pay · Today")
  }

  @Test func onlyAPageOfTheWebIsOpened() {
    #expect(FindModule.link("https://mail.example/a")?.host() == "mail.example")
    for other in ["http://mail.example/a", "file:///etc/hosts", "xinu://open", "https:", "", nil] {
      #expect(FindModule.link(other) == nil)
    }
  }

  @Test func theAgeSaysWhetherRemindersStillCome() {
    let kept = day([])
    let (with, without) = (
      TodayWords.age(kept, holdsReminders: true, now: now),
      TodayWords.age(kept, holdsReminders: false, now: now)
    )
    #expect(with.hasSuffix("Your reminders still come."))
    #expect(!without.contains("reminders"))
  }

  @Test func onlyWhatAnswersARowIsAnAnswer() {
    let route = "POST /reminders/poppy/r-1/state"
    func act(_ route: String, _ body: JSONObject) -> TodayAct? {
      TodayAct(Mutation(kind: .other, route: route, body: body))
    }
    let done = act(route, ["state": .string("done"), "firingId": .string("f")])
    #expect(done?.key == .reminder(route: route, firing: "f"))
    #expect(done?.ends == true)
    #expect(act(route, ["state": .string("undo")]) == nil)
    #expect(act(route, ["state": .string("edit"), "text": .string("x")])?.ends == false)
    #expect(act("POST /reminders/held", ["held": .array([])]) == nil)
    let item: JSONObject = ["item": .string("a"), "action": .string("dismiss")]
    #expect(
      act("POST /cards/crd_1/answer", ["answer": .object(item)])?.key
        == .item(card: "crd_1", item: "a"))
    #expect(act("POST /cards/crd_1/answer", ["answer": .object(["choice": .integer(1)])]) == nil)
    #expect(act("POST /threads/thr_1/messages", ["text": .string("x")]) == nil)
  }

  @Test func whatWasDoneAloneSaysHowItStands() {
    func done(_ state: ActivityRow.State, until: Date? = nil, card: CardId? = "crd_1")
      -> ActivityRow
    {
      ActivityRow(
        actionId: "act_1", title: "Mail to Mara", text: "Friday works.",
        why: "Your rules allow it.",
        state: state, at: now.millis, undoUntil: until?.millis, threadId: "thr_1", cardId: card,
        bot: "poppy", space: "personal")
    }
    let waits = done(.waiting, until: now + 9.5)
    #expect(DoneForYou.state(waits, now: now) == "Goes in 10 s")
    #expect(
      DoneForYou.line(waits, by: "Poppy", now: now)
        == "Goes in 10 s\nFriday works.\nYour rules allow it. · Poppy")
    #expect(DoneForYou.undo(waits, now: now)?.route == "POST /cards/crd_1/answer")
    // Once its time is over nothing is promised any more.
    #expect(DoneForYou.state(waits, now: now + 10) == "Sending")
    #expect(DoneForYou.undo(waits, now: now + 10) == nil)
    #expect(DoneForYou.state(done(.confirmed), now: now) == nil)
    #expect(DoneForYou.undo(done(.confirmed), now: now) == nil)
    #expect(DoneForYou.state(done(.unknown("unknown")), now: now) == "It may have gone")
    #expect(
      DoneForYou.state(done(.unknown("unknown"), card: nil), now: now) == "It may have been done")
  }

  /// What the row offers finds its own way back to the row, or the answer would not show on it.
  @Test func eachAnswerOfARowIsFoundByTheRow() throws {
    let place = TodayPlace(
      threadId: "thr_1", cardId: "crd_1", itemId: "a", bot: "poppy", slug: "r-1", firingId: "f")
    let row = TodayRow(
      id: "x", kind: "reminder", title: "x", actions: [.done, ._1h, .tomorrow, .dismiss],
      more: [.less], on: place)
    for action in row.actions {
      let act = TodayAct(try #require(TodayAct.mutation(action, on: row)))
      #expect(TodayAct.keys(of: row).contains(try #require(act).key))
    }
    let found = TodayRow(
      id: "f", kind: "promise", title: "f",
      actions: [.draft, .remind, .hold, .done, .undo],
      more: [.notRight], on: TodayPlace(findId: "fnd_1"))
    for action in found.actions {
      let act = TodayAct(try #require(TodayAct.mutation(action, on: found)))
      #expect(TodayAct.keys(of: found).contains(try #require(act).key))
    }
    let less = try #require(TodayAct(TodayAct.attention(.less, "crd_1")))
    #expect(TodayAct.keys(of: row).contains(less.key) && !less.ends)
    // One that was changed goes on, so its row stays.
    let change = try #require(
      TodayAct(
        ReminderModule.said(
          .change, until: nil, route: "POST /reminders/poppy/r-1/state", firing: "f",
          thread: "thr_1", card: "crd_1")))
    #expect(change.words == "Changed" && !change.ends)
    // One that has not come yet has no firing, and an answer to another firing is none to it.
    var coming = row
    coming.on?.firingId = nil
    let said = try #require(TodayAct.mutation(.done, on: row))
    let done = try #require(TodayAct(said))
    #expect(!TodayAct.keys(of: coming).contains(done.key))
  }
}

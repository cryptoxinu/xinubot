import Foundation
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

/// What the owner reads about the things a bot can do (R-386).
@Suite struct TaskWordsTests {
  private static let now = Date(timeIntervalSince1970: 1_800_000_000)
  private static func days(_ count: Double) -> Millis { (now - count * 86_400).millis }

  private static func note(_ madeBy: TaskNote.MadeBy, used: Int = 2) -> TaskNote {
    TaskNote(
      bot: "atlas", name: "trip-search", title: "Trip search", when: "When you give me a place",
      version: "c1", madeBy: madeBy, learntAt: days(1), used: used, lines: [], earlier: [])
  }

  /// Every word of the three places in one list, looked through for those that no screen of a task may have.
  @Test func wordsTable() throws {
    let changes = ReceiptBlock.Change.known.map {
      ReceiptBlock(change: $0, version: "c1", task: "trip-search", title: "Trip search", lines: [])
    }
    let shown =
      [
        TaskWords.title("Atlas"), TaskWords.taught, TaskWords.pickedUp, TaskWords.teach("Atlas"),
        TaskWords.tell("Atlas"), TaskWords.changes("Trip search"), TaskWords.earlier,
        TaskWords.remove, TaskWords.gives, TaskWords.nothing("Atlas"),
        TaskWords.howTo, TaskWords.added(Self.days(0), now: Self.now),
        TaskWords.origin(Self.note(.owner), bot: "Atlas", now: Self.now),
        TaskWords.origin(Self.note(.bot), bot: "Atlas", now: Self.now),
      ] + (0...3).map(TaskWords.used) + changes.compactMap(TaskWords.receipt)
    let forbidden =
      /\b(skills?|automations?|systems?|mandates?|sources?|versions?|prompts?|models?|[\w-]+\.(md|json|ts))\b/
      .ignoresCase()
    for words in shown {
      #expect(words.firstMatch(of: forbidden) == nil, "“\(words)” has a word of ours")
    }
    #expect(TaskWords.title("Atlas") == "What Atlas can do")
    #expect(TaskWords.teach("Atlas") == "Teach Atlas something")
    #expect(TaskWords.tell("Atlas") == "Tell Atlas what to change")
  }

  @Test func whenAndHowOften() {
    #expect(
      (0...3).map(TaskWords.used) == ["Not used yet", "Used once", "Used twice", "Used 3 times"])
    let origin = TaskWords.origin(Self.note(.owner), bot: "Atlas", now: Self.now)
    #expect(origin == "You taught Atlas this yesterday. Used twice.")
    #expect(TaskWords.day(Self.days(0), now: Self.now) == "today")
    #expect(TaskWords.day(Self.days(3), now: Self.now).hasPrefix("on "))
    #expect(!TaskWords.day(Self.days(3), now: Self.now).contains { $0.isNumber })
    #expect(TaskWords.day(Self.days(9), now: Self.now).contains { $0.isNumber })
  }

  @Test func theLineUnderAnAnswer() {
    func block(_ change: ReceiptBlock.Change, _ version: String?, _ task: Slug?) -> ReceiptBlock {
      ReceiptBlock(
        change: change, version: version, task: task, title: task.map { _ in "Trip search" },
        lines: [])
    }
    // The answer has said the name already, so only "Undo" stands under it.
    #expect(TaskWords.receipt(block(.learnt, "c1", "trip-search")) == "")
    #expect(TaskWords.receipt(block(.changed, "c2", "trip-search")) == "Trip search changed")
    #expect(TaskWords.receipt(block(.pickedUp, "c1", "trip-search")) == "Picked up as Trip search")
    #expect(TaskWords.receipt(block(.undone, "c3", "trip-search")) == nil)
    #expect(
      TaskWords.act(block(.changed, "c2", "trip-search"), bot: "atlas")
        == Mutation(
          kind: .other, route: "POST /tasks/atlas/trip-search/undo",
          body: ["version": .string("c2")]))
    #expect(
      TaskWords.act(block(.rule, "c4", nil), bot: "atlas")?.route == "POST /rules/atlas/undo")
    #expect(TaskWords.act(block(.rule, nil, nil), bot: "atlas") == nil)
  }

  @Test func aNewerPasswordIsTakenBackByItself() {
    func block(_ item: ItemId?, _ message: MessageId?, _ card: CardId?) -> ReceiptBlock {
      ReceiptBlock(change: .replaced, item: item, messageId: message, cardId: card, lines: [])
    }
    // The bot's words have said it: "Your password for point.me was replaced."
    #expect(TaskWords.receipt(block("itm_1", "msg_1", nil)) == "")
    #expect(
      TaskWords.act(block("itm_1", "msg_1", nil), bot: "atlas")
        == Mutation(
          kind: .other, route: "POST /vault/items/itm_1/put-back",
          body: ["messageId": .string("msg_1"), "valueOnly": .bool(true)]))
    #expect(
      TaskWords.act(block("itm_1", nil, "crd_1"), bot: "atlas")
        == Mutation(
          kind: .other, route: "POST /vault/items/itm_1/put-back",
          body: ["cardId": .string("crd_1"), "valueOnly": .bool(true)]))
    #expect(TaskWords.act(block("itm_1", nil, nil), bot: "atlas") == nil)
    #expect(TaskWords.act(block(nil, "msg_1", nil), bot: "atlas") == nil)
  }

  /// "The text you pasted gives another password for point.me. I kept yours." and below it "Use this one".
  @Test func aPasswordOfSomebodyElseIsOffered() {
    let offer = ReceiptBlock(change: .offered, item: "itm_1", messageId: "msg_1", lines: [])
    #expect(TaskWords.receipt(offer) == "")
    #expect(
      TaskWords.act(offer, bot: "atlas")
        == Mutation(
          kind: .other, route: "POST /vault/items/itm_1/use",
          body: ["messageId": .string("msg_1")]))
  }

  /// "Mara keeps its own rule." and below it "Apply there too".
  @Test func aRuleForAllBotsCanBeAppliedToThoseWithTheirOwn() {
    let kept = ReceiptBlock(change: .keptOwn, version: "c1", messageId: "msg_1", lines: [])
    #expect(TaskWords.receipt(kept) == "")
    #expect(
      TaskWords.act(kept, bot: "atlas")
        == Mutation(
          kind: .other, route: "POST /rules/atlas/apply",
          body: ["version": .string("c1"), "messageId": .string("msg_1")]))
    #expect(
      TaskWords.act(ReceiptBlock(change: .keptOwn, version: "c1", lines: []), bot: "atlas") == nil)
  }

  @Test func theTaskGoesInFrontOfTheWords() {
    let pasted = [TextSpan(start: 0, end: 4, kind: .pasted)]
    let (words, spans) = Composition.addressed("Skip it.", pasted, to: "Trip search")
    #expect(words == "Change Trip search: Skip it.")
    #expect(spans == [TextSpan(start: 20, end: 24, kind: .pasted)])
    #expect(Composition.addressed("Skip it.", [], to: nil).0 == "Skip it.")
    #expect(Composition.addressed("", [], to: "Trip search").0 == "")
  }
}

@MainActor @Suite struct CanDoTests {
  private func opened() async throws -> (Demo, Workspace, Stage, CanDoModel) {
    let (demo, workspace) = try await open(.tasks)
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    return (demo, workspace, stage, CanDoModel(bot: "atlas", stage: stage))
  }

  @Test func theListAndTheNoteComeFromTheDaemon() async throws {
    let (_, _, _, model) = try await opened()
    await model.read()
    #expect(model.taught.map(\.title) == ["Trip search"])
    #expect(model.pickedUp.map(\.title) == ["Trip receipts"])
    await model.read("trip-search")
    let note = try #require(model.notes["trip-search"])
    #expect(note.lines.count { $0.addedAt != nil } == 1)
    #expect(note.earlier.map(\.what) == ["As you first said it"])
  }

  @Test func aLineGoesAndComesBack() async throws {
    let (_, _, stage, model) = try await opened()
    await model.read("trip-search")
    let note = try #require(model.notes["trip-search"])
    let line = try #require(note.lines.first { $0.id == "where:farefinch" })
    await model.remove(line, of: "trip-search")
    let less = try #require(model.notes["trip-search"])
    #expect(!less.lines.contains(line))
    let before = try #require(less.earlier.first)
    await model.bringBack(before, of: "trip-search")
    #expect(model.notes["trip-search"]?.lines == note.lines)
    #expect(stage.problem == nil)
  }

  @Test func aRemovedTaskComesBackWithOneTap() async throws {
    let (_, _, _, model) = try await opened()
    await model.read()
    let task = try #require(model.taught.first)
    await model.remove(task)
    #expect(model.taught.isEmpty)
    #expect(model.removed?.title == "Trip search")
    await model.undoRemoval()
    #expect(model.taught == [task])
    #expect(model.removed == nil)
  }

  @Test func withoutTheMacItSaysSo() async throws {
    let (demo, _, stage, model) = try await opened()
    await demo.daemon.turn { $0.unreachable = .hostSilent }
    await model.read()
    #expect(model.problem != nil)
    #expect(!model.isLoaded)
    #expect(stage.problem == nil)
  }

  /// "Tell Atlas what to change": the talk gets the task, and the message names it.
  @Test func whatIsToldGoesToTheTaskByItsName() async throws {
    let (demo, workspace, stage, model) = try await opened()
    await model.read("trip-search")
    stage.surface = SurfaceRoute(surface: CanDoSurface.id)
    model.say(about: model.notes["trip-search"])
    #expect(stage.surface == nil)
    let wish = try #require(stage.wish)
    #expect(wish == Wish(bot: "atlas", about: "Trip search"))

    let thread = try #require(await demo.daemon.threads.first).id
    let talk = ThreadModel(thread, workspace: workspace)
    talk.take(wish)
    #expect(talk.about == "Trip search")
    #expect(talk.calls == 1)
    talk.text = "Also check Wayline."
    await talk.send()
    #expect(talk.about == nil)
    try await eventually("the daemon has the message") {
      await demo.daemon.messages.contains { message in
        message.blocks.contains {
          if case .text(let text) = $0 {
            text.text == "Change Trip search: Also check Wayline."
          } else {
            false
          }
        }
      }
    }
  }
}

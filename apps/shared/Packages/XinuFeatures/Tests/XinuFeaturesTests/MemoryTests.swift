import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// The page of what the bots know, and what the owner does on it.
@MainActor @Suite struct MemoryTests {
  private static let now = Date(timeIntervalSince1970: 1_798_800_000)
  private static let bots = [
    BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato),
    BotFace(slug: "atlas", name: "Atlas", shape: .drop, colour: .teal),
  ]

  /// As the daemon sends them.
  private static func things() throws -> [KnownThing] {
    try JSONDecoder().decode(
      [KnownThing].self, from: JSONEncoder().encode(Samples.known(now: now)))
  }

  private func words(_ ref: String) throws -> KnownWords {
    let thing = try #require(Self.things().first { $0.ref == ref })
    return KnownWords(thing, bots: Self.bots, now: Self.now)
  }

  // MARK: The words

  @Test func eachIsASentenceWithWhereItComesFrom() throws {
    #expect(try words("fct_1").sentence == "Allergic to peanuts")
    #expect(try words("fct_1").line == "You said so today. Only Poppy knows it.")
    #expect(try words("fct_3").sentence == "Orla Quist, role: potter")
    #expect(try words("fct_3").line.hasSuffix("All bots here know it."))
    #expect(try words("fct_8").sentence == "Birthday: 27 December")
    #expect(try words("fct_8").line.hasPrefix("You wrote it here"))
    #expect(try words("fct_8").line.hasSuffix("All your bots know it, in every space."))
    #expect(try words("fct_5").line.hasPrefix("A bot noted it"))
    #expect(try words("fct_5").line.hasSuffix("It may not be right."))
    #expect(try words("fct_7").line.hasSuffix("Only Atlas knows it."))
    #expect(try words("fct_9").line.contains("You agreed to it"))
    #expect(try words("fct_9").line.contains("No bot knows it. The value itself is in the vault."))
    #expect(try words("fct_10").line.contains("from outside"))
  }

  /// What is over and what was forgotten is never said to be known now.
  @Test func whatIsGoneSaysSo() throws {
    #expect(try words("fct_4").line.hasPrefix("Forgotten. No bot is told this."))
    #expect(try words("fct_6").line.hasPrefix("This ended on "))
    #expect(try words("fct_2").line.hasPrefix("Due on "))
    for ref in ["fct_4", "fct_6"] {
      #expect(try !words(ref).line.contains("bots here know"))
      let thing = try #require(Self.things().first { $0.ref == ref })
      #expect(!thing.canBeCorrected && !thing.hasAudience)
    }
    // Its value is in the vault, so it cannot be written over here.
    #expect(try !#require(Self.things().first { $0.ref == "fct_9" }).canBeCorrected)
  }

  // MARK: Reading

  private func open(
    _ bot: Slug? = nil, _ space: Slug = "personal", pages: Int = 50
  ) async throws -> (Demo, MemoryModel) {
    let (demo, workspace) = try await XinuFeaturesTests.open()
    await demo.daemon.turn { $0.memory.pageSize = pages }
    return (demo, MemoryModel(workspace, bot: bot, space: space))
  }

  private func thing(_ ref: String, _ model: MemoryModel) throws -> KnownThing {
    try #require(model.things.first { $0.ref == ref })
  }

  @Test func eachBotAndSpaceHasItsOwn() async throws {
    let (_, model) = try await open()
    await model.read()
    #expect(model.things.count == 10)
    #expect(model.isKnown && !model.isEmpty)
    model.asked.space = "work"
    // Until the answer is here, nothing of the one space stands under the name of the other.
    #expect(!model.isKnown)
    await model.read()
    #expect(model.isKnown)
    #expect(model.things.map(\.ref) == ["fct_8", "fct_11"])
    model.asked = .init(bot: "atlas", space: "personal")
    await model.read()
    // What only Poppy knows is not among what Atlas knows, and its own is.
    #expect(!model.things.contains { $0.ref == "fct_1" })
    #expect(model.things.contains { $0.ref == "fct_7" })
  }

  @Test func aSearchFindsThingsAndTalks() async throws {
    let (_, model) = try await open()
    await model.read()
    model.asked.words = " peanuts "
    await model.read()
    #expect(model.isSearch)
    #expect(model.things.map(\.ref) == ["fct_1"])
    #expect(model.said.map(\.title) == ["Lisbon in May"])
    model.asked.words = "a & b + c"
    await model.read()
    #expect(model.isEmpty && model.problem == nil)
  }

  @Test func moreComesPageByPageAndStays() async throws {
    let (_, model) = try await open(pages: 4)
    await model.read()
    #expect(model.things.count == 4)
    try await model.readMore()
    #expect(model.things.count == 8)
    // Reading again leaves the owner as far down as they were.
    await model.read()
    #expect(model.things.count == 8)
    try await model.readMore()
    #expect(model.things.count == 10 && model.next == nil)
    #expect(Set(model.things.map(\.ref)).count == 10)
  }

  /// Rules 37 and 39: the owner searches them, reads one, and removes all of them with one signature.
  @Test func earlierConversationsAreFoundReadAndRemoved() async throws {
    let (demo, model) = try await open()
    let ref = "och:" + String(repeating: "a", count: 64)
    await demo.daemon.turn { daemon in
      daemon.memory.earlier = [
        [
          "ref": .string(ref),
          "said": .array([
            .object([
              "ref": .string("och_1"), "who": .string("owner"),
              "text": .string("What about the lease?"), "at": .integer(1_775_203_200_000),
            ]),
            .object([
              "ref": .string("och_2"), "who": .string("assistant"),
              "text": .string("You renew it for two years."),
            ]),
          ]),
        ]
      ]
      daemon.memory.oldChats = [
        "count": .integer(1), "imports": .array([.string("imp_1"), .string("imp_2")]),
        "from": .integer(1_775_203_200_000), "to": .integer(1_775_203_200_000),
      ]
    }
    await model.read()
    let old = try #require(model.oldChats)
    #expect(
      ImportWords.conversations(old.count, from: old.from, to: old.to)
        == "1 conversation, April 2026")
    #expect(model.earlier.isEmpty)
    model.asked.words = "lease"
    await model.read()
    #expect(model.oldChats == nil && model.earlier.map(\.ref) == [ref] && !model.isEmpty)
    let talk = try await model.talk(ref)
    #expect(talk.said.map(\.isOwners) == [true, false])
    #expect(EarlierLines.head(talk.said[1], now: Self.now) == "Your earlier assistant")
    guard
      case .open(let surface, let parameters) =
        MessageAct.purge(old.imports.joined(separator: "\n"))
    else {
      Issue.record("no sheet")
      return
    }
    #expect(surface == "purge" && parameters["refs"] == "imp_1\nimp_2")
  }

  /// An earlier assistant that came over is on the page for as long as it can be taken back, also with nothing else there.
  @Test func anImportCanBeTakenBackFromThePage() async throws {
    let (demo, model) = try await open()
    await demo.daemon.turn { daemon in
      daemon.memory.things = []
      daemon.memory.imports = [["id": .string("imp_1"), "at": .integer(1_775_203_200_000)]]
    }
    await model.read()
    #expect(model.imports == [BroughtOver(id: "imp_1", at: 1_775_203_200_000)] && !model.isEmpty)
    guard case .open(let surface, let parameters) = MessageAct.purge(model.imports[0].id) else {
      Issue.record("no sheet")
      return
    }
    #expect(surface == "purge" && parameters["refs"] == "imp_1")
    // The sheet asks what goes with it, and names no space.
    let list = try JSONDecoder().decode(
      PurgeList.self, from: await model.workspace.read(PurgeList.path(["imp_1"])))
    #expect(list.items.map(\.ref) == ["imp_1"])
    await demo.daemon.turn { $0.memory.imports = [] }
    await model.read()
    #expect(model.imports.isEmpty)
  }

  // MARK: Changing

  @Test func aForgottenThingStaysWithItsWayBack() async throws {
    let (demo, model) = try await open()
    await model.read()
    try await model.forget(thing("fct_3", model))
    #expect(try thing("fct_3", model).isForgotten)
    #expect(await demo.daemon.memory.things.first { $0.ref == "fct_3" }?.forgotten == true)
    await model.read()
    try await model.bringBack(thing("fct_3", model))
    #expect(try !thing("fct_3", model).isForgotten)
    #expect(await demo.daemon.memory.things.first { $0.ref == "fct_3" }?.forgotten == nil)
  }

  @Test func whatIsWrongIsPutRightInItsPlace() async throws {
    let (demo, model) = try await open()
    await model.read()
    try await model.correct(thing("fct_1", model), to: "cashews", bots: ["poppy"])
    let new = try #require(model.things.first)
    #expect(new.value == "cashews" && new.knownTo == ["poppy"])
    #expect(KnownWords(new, bots: Self.bots, now: Date()).sentence == "Allergic to cashews")
    #expect(try thing("fct_1", model).isOver)
    // The daemon asks which bot, and that one has to work in the space.
    let sent = await demo.daemon.seen.last { $0.path == "/memory/facts" }
    #expect(sent != nil)
  }

  @Test func whatIsWrittenByHandStandsAsItWasWritten() async throws {
    let (demo, model) = try await open()
    await model.read()
    let count = model.things.count
    let words = "Never plan anything on Thursday evenings."
    #expect(try await model.add(words, by: "atlas") == .applied)
    let new = try #require(model.things.first)
    #expect(model.things.count == count + 1)
    #expect(KnownWords(new, bots: Self.bots, now: Date()).sentence == words)
    let sent = await demo.daemon.seen.last { $0.path == "/memory/facts" }
    let body = try JSONDecoder().decode(JSONObject.self, from: try #require(sent?.body))
    #expect(body["bot"] == .string("atlas") && body["to"] == .string("all"))
    // The same once more is not kept twice, and the owner is told so.
    #expect(try await model.add(words, by: "atlas") == .duplicate)
    #expect(model.things.count == count + 1)
    #expect(AddSheet.note(.applied) == nil && AddSheet.note(.queued) != nil)
    // On the page of one bot the daemon decides who else knows it.
    model.asked.bot = "poppy"
    #expect(try await model.add("Mara likes tea", by: "atlas") == .applied)
    let next = await demo.daemon.seen.last { $0.path == "/memory/facts" }
    let one = try JSONDecoder().decode(JSONObject.self, from: try #require(next?.body))
    #expect(one["bot"] == .string("poppy") && one["to"] == nil)
  }

  @Test func theOwnerSaysWhoKnowsIt() async throws {
    let (_, model) = try await open()
    await model.read()
    try await model.share(thing("fct_3", model), with: "atlas")
    #expect(try thing("fct_3", model).knownTo == ["atlas"])
    #expect(model.changed["fct_3"] != nil)
    try await model.undoShare(thing("fct_3", model))
    #expect(try thing("fct_3", model).knownTo == nil)
    #expect(model.changed["fct_3"] == nil)
    // Not of what belongs to one bot or to every space: nothing changes, and the owner hears why.
    await #expect(throws: DaemonError.self) {
      try await model.share(thing("fct_8", model), with: "atlas")
    }
  }

  /// As from the menu of a message: what was kept from it goes too, and the undo stands in its thread.
  @Test func aMessageIsForgottenWithWhatWasKeptFromIt() async throws {
    let (demo, model) = try await open()
    await model.read()
    let source = try thing("fct_1", model).source
    let stage = Stage(host: model.workspace, catalog: Catalog(registrations))
    await stage.perform(MessageAct.forget(source, in: "thr_1"), card: nil)
    #expect(stage.problem == nil)
    await model.read()
    #expect(try thing("fct_1", model).isForgotten)
    #expect(try !thing("fct_3", model).isForgotten)
    let notices = await demo.daemon.cards.compactMap {
      if case .notice(let notice) = $0.body { notice.code } else { nil }
    }
    #expect(notices.contains("memory_forgotten"))
  }

  @Test func withoutTheMacNothingIsChanged() async throws {
    let (demo, model) = try await open()
    await model.read()
    await demo.daemon.turn {
      $0.unreachable = .hostSilent
      $0.cut()
    }
    try await eventually("away") { !model.workspace.link.isLive }
    await #expect(throws: (any Error).self) { try await model.forget(thing("fct_3", model)) }
    #expect(try !thing("fct_3", model).isForgotten)
    // What was read stays readable.
    #expect(model.isKnown)
  }

  // MARK: Pictures

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  @Test(arguments: Self.sizes) func theyLookAsDrawn(size: DynamicTypeSize) throws {
    let all = try Self.things()
    let page = VStack(alignment: .leading, spacing: 0) {
      ForEach(all) { thing in
        KnownRow(
          thing: thing, words: KnownWords(thing, bots: Self.bots, now: Self.now),
          isOpen: ["fct_3", "fct_6"].contains(thing.ref), sharing: Self.bots, canPurge: true,
          canUndoShare: thing.ref == "fct_3", isIdle: true
        ) {
        } act: { _ in
        }
      }
    }
    let problems = LookPicture.check(
      page.padding(.vertical, Space.l), "memory-\(size == .large ? "usual" : "largest")",
      size: size, hasMenu: true)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test func aMissingReplyDoesNotSayTheCorrectionWasLost() {
    let missing = CorrectSheet.saveProblem(NoWord())
    #expect(missing.contains("Check the memory"))
    #expect(!missing.contains("wasn’t saved"))
    #expect(CorrectSheet.saveProblem(DaemonError.down).contains("wasn’t saved"))
    #expect(
      CorrectSheet.saveProblem(DaemonError.notVerified) == Words.problem(DaemonError.notVerified))
  }

  @Test(arguments: Self.sizes) func puttingRightLooksAsDrawn(size: DynamicTypeSize) throws {
    let thing = try #require(Self.things().first)
    let page = CorrectWords(
      thing: thing, value: .constant("cashews"),
      problem: CorrectSheet.saveProblem(DaemonError.down))
    let problems = LookPicture.check(
      page.padding(Space.l), "correct-\(size == .large ? "usual" : "largest")", size: size,
      hasField: true)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}

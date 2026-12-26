import Foundation
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// What the bots know, in words, and what the owner does with it.
@MainActor @Suite("phone.memory") struct MemoryTests {
  private func opened(
    _ bot: Slug? = "poppy", in space: Slug = "personal"
  ) async throws -> (Demo, Workspace, Stage, MemoryModel) {
    let (demo, workspace) = try await open()
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let model = MemoryModel(bot: bot, space: space, workspace: workspace, stage: stage)
    await model.read()
    try #require(model.isLoaded, "\(model.problem ?? "")")
    return (demo, workspace, stage, model)
  }

  private func thing(_ ref: String, _ model: MemoryModel) throws -> KnownThing {
    try #require(model.items.first { $0.ref == ref })
  }

  @Test func aBotShowsOnlyWhatItMayUse() async throws {
    let (_, _, _, model) = try await opened()
    #expect(!model.items.contains { $0.ref == "fct_seat" }, "only Atlas knows it")
    #expect(!model.items.contains { $0.ref == "fct_paper" }, "it belongs to another space")
    await model.look(at: .init(bot: nil, space: "personal"))
    #expect(model.items.contains { $0.ref == "fct_seat" })
    await model.look(at: .init(bot: nil, space: "work"))
    #expect(model.items.map(\.ref) == ["fct_paper"])
  }

  @Test func eachThingSaysWhatItIsAboutAndWhyItIsDoubtful() async throws {
    let (demo, _, _, model) = try await opened(nil)
    let now = Date()
    let mara = try thing("fct_mara", model)
    #expect(MemoryWords.about(mara) == "Mara Lind, works at")
    #expect(MemoryWords.marks(mara, now: now) == ["Not sure", "From text you did not write"])
    #expect(MemoryWords.about(try thing("fct_nuts", model)) == "Allergic to")
    #expect(MemoryWords.marks(try thing("fct_nuts", model), now: now) == ["Sensitive"])
    #expect(MemoryWords.about(try thing("fct_gym", model)) == nil, "the sentence says it all")
    let home = try thing("fct_home", model)
    #expect(MemoryWords.marks(home, now: now).first?.hasPrefix("No longer true since ") == true)
    let reach = { (ref: String) in
      MemoryWords.reach(try thing(ref, model)) { Words.space($0) }
    }
    #expect(try reach("fct_seat") == "only Atlas")
    #expect(try reach("fct_nuts") == "every bot here")
    #expect(try reach("fct_gym") == "every bot")
    withExtendedLifetime(demo) {}
  }

  /// A fact of one bot or one talk is no fact of the whole space, although no list of bots stands beside it.
  @Test func whoMayUseItIsReadFromWhereItBelongs() throws {
    func reach(_ scope: String, _ knownTo: String = "null") throws -> KnownThing.Reach {
      let text = """
        {"ref":"fct_1","kind":"fact","subject":"owner","predicate":"said","value":"x","since":1,"origin":"owner",
         "source":"msg_1","scope":"\(scope)","knownTo":\(knownTo),"sensitive":false,"unsure":false}
        """
      return try JSONDecoder().decode(KnownThing.self, from: Data(text.utf8)).reach
    }
    #expect(try reach("owner") == .everywhere)
    #expect(try reach("space:personal") == .space(only: nil))
    #expect(try reach("space:personal", #"["atlas"]"#) == .space(only: ["atlas"]))
    #expect(try reach("bot:atlas@personal") == .bot("atlas"))
    #expect(try reach("thread:thr_1") == .talk("thr_1"))
  }

  @Test func forgettingIsUndone() async throws {
    let (_, _, stage, model) = try await opened()
    await model.forget(try thing("fct_nuts", model))
    #expect(try thing("fct_nuts", model).isForgotten)
    guard case .forgot("walnuts", let tombstone)? = model.done else {
      Issue.record("nothing to undo")
      return
    }
    #expect(try thing("fct_nuts", model).tombstoneId == tombstone)
    await model.undo()
    #expect(try !thing("fct_nuts", model).isForgotten)
    #expect(model.done == nil && stage.problem == nil)
  }

  @Test func whoKnowsItIsChangedAndTakenBack() async throws {
    let (_, _, _, model) = try await opened(nil)
    await model.show(try thing("fct_seat", model), to: .every)
    #expect(try thing("fct_seat", model).reach == .space(only: nil))
    await model.undo()
    #expect(try thing("fct_seat", model).reach == .space(only: ["atlas"]))
    await model.show(try thing("fct_nuts", model), to: .only("poppy"))
    #expect(try thing("fct_nuts", model).reach == .space(only: ["poppy"]))
  }

  @Test func whatIsWrittenByHandIsKeptOnce() async throws {
    let (_, _, _, model) = try await opened()
    #expect(await model.add("I drink my coffee black.", by: "poppy"))
    #expect(model.done == .added(.applied))
    #expect(model.items.first?.value == "I drink my coffee black.")
    #expect(await model.add("I drink my coffee black.", by: "poppy"))
    #expect(model.done == .added(.duplicate))
  }

  @Test func aChangeThatFailsIsSaidAndChangesNothing() async throws {
    let (demo, _, stage, model) = try await opened()
    await demo.daemon.turn {
      $0.refusals["/memory/forget"] = ErrorBody(
        code: .notFound, message: "no such fact", retryable: false)
    }
    await model.forget(try thing("fct_nuts", model))
    #expect(stage.problem != nil && model.done == nil)
    #expect(try !thing("fct_nuts", model).isForgotten)
  }

  /// The pages follow each other without a gap, and a change keeps all of them on the screen.
  @Test func aLongMemoryComesInPages() async throws {
    let (demo, _, _, model) = try await opened()
    await demo.daemon.turn { daemon in
      daemon.facts = (0..<120).map {
        FakeFact("fct_\($0)", "said", "Thing \($0)", since: 1_000_000 - $0)
      }
    }
    await model.look(at: .init(bot: nil, space: "personal"))
    #expect(model.items.count == 50 && model.next != nil)
    await model.more()
    await model.more()
    #expect(model.items.map(\.ref) == (0..<120).map { "fct_\($0)" })
    #expect(model.next == nil)
    await model.forget(try thing("fct_110", model))
    #expect(model.items.count == 120)
    #expect(try thing("fct_110", model).isForgotten)
  }

  @Test func searchFindsAndAnEmptyFieldShowsTheListAgain() async throws {
    let (_, _, _, model) = try await opened(nil)
    model.words = "Walnut"
    await model.find()
    #expect(model.found?.known.map(\.ref) == ["fct_nuts"])
    model.words = "  "
    await model.find()
    #expect(model.found == nil && !model.isSearching)
  }

  @Test func theDaysAreNamed() {
    let calendar = Calendar.current
    let now = calendar.date(from: DateComponents(year: 2027, month: 5, day: 14, hour: 9))!
    func group(_ year: Int, _ month: Int, _ day: Int) -> String {
      let date = calendar.date(from: DateComponents(year: year, month: month, day: day, hour: 23))!
      return MemoryWords.group(date.millis, now: now)
    }
    #expect(group(2027, 5, 14) == "Today")
    #expect(group(2027, 5, 13) == "Yesterday")
    #expect(!group(2027, 5, 2).contains { $0.isNumber })
    #expect(group(2026, 5, 2).contains("2026"))
  }

  /// A plus sign or an ampersand of the owner reaches the daemon as it was written.
  @Test func aPathKeepsWhatWasTyped() throws {
    let path = ReadPath.path("/memory/search", ["space": "work", "bot": nil, "q": "C++ & tea"])
    let items = try #require(URLComponents(string: path)?.queryItems)
    #expect(items.map(\.name) == ["space", "q"])
    #expect(items.last?.value == "C++ & tea")
    #expect(!path.contains("+"))
  }
}

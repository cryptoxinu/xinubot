import Foundation
import Testing
import XinuCards
import XinuCardsTesting
import XinuProtocol

@testable import XinuFeatures

/// A routine is a sentence with a pill for each field that is set (L25, rule 34).
@MainActor @Suite struct AutomationSentenceTests {
  private func made(_ fields: JSONObject) -> RoutineDraft {
    RoutineDraft(fields, version: 1, when: "every weekday at 07:30, Berlin time")
  }
  private func said(_ draft: RoutineDraft) -> [RoutinePart: String] {
    Dictionary(
      draft.sentence().compactMap {
        if case .pill(let part, let words) = $0 { (part, words) } else { nil }
      },
      uniquingKeysWith: { first, _ in first })
  }

  @Test func everyFieldThatIsSetHasItsPill() {
    let pills = said(made(Samples.routine()))
    #expect(Set(pills.keys) == Set(RoutinePart.allCases))
    #expect(pills[.when] == "every weekday at 07:30", "the place has a pill of its own")
    #expect(pills[.zone] == "of Berlin")
    #expect(pills[.tools] == "2 tools")
    #expect(pills[.each] == Money.words(50_000) && pills[.daily] == Money.words(250_000))
    #expect(pills[.priority] == "high priority" && pills[.stops] == "3 results")
  }

  @Test(arguments: [
    ("gate", RoutinePart.check), ("why", .why), ("stopAfterResults", .stops), ("expiresAt", .ends),
    ("priority", .priority), ("missed", .missed),
  ])
  func aFieldThatIsNotSetHasNone(field: String, part: RoutinePart) {
    var fields = Samples.routine()
    fields[field] = nil
    let pills = said(made(fields))
    #expect(pills[part] == nil)
    #expect(pills.count == RoutinePart.allCases.count - 1)
  }

  /// Work that no model does has no tools, no budget and nothing that thinks.
  @Test func aSmallProgramSaysNothingAboutMoney() {
    var fields = Samples.routine()
    for name in ["prompt", "why", "gate"] { fields[name] = nil }
    fields["script"] = .object(["language": .string("sh"), "source": .string("echo one")])
    fields["tools"] = .array([])
    fields["budget"] = .object(["perRunMicro": .integer(0), "perDayMicro": .integer(0)])
    let draft = made(fields)
    let pills = said(draft)
    for part in [RoutinePart.tools, .each, .daily, .mind, .check, .why] {
      #expect(pills[part] == nil, "\(part)")
    }
    #expect(draft.whole(.work) == "echo one")
  }

  @Test func whateverStartsItIsSaidInTheWordsOfTheMacAndCanBeReadInFull() throws {
    let starts: [JSONObject] = [
      ["kind": .string("webhook"), "hook": .string("door")],
      ["kind": .string("bot"), "bot": .string("atlas"), "event": .string("task_done")],
      ["kind": .string("calendar"), "account": .string("acc_1"), "offset": .integer(10)],
      [
        "kind": .string("cron"), "expr": .string("0 9 * * 1"), "tz": .string("owner"),
        "nth": .array([.integer(-1)]),
      ],
      ["kind": .string("moon"), "phase": .string("full")],
    ]
    for start in starts {
      var fields = Samples.routine()
      fields["trigger"] = .object(start)
      var draft = RoutineDraft(fields, version: 1, when: "when something happens")
      #expect(said(draft)[.when] == "when something happens")
      #expect(draft.clock == nil)
      #expect(try #require(draft.whole(.when)).contains("kind"))
      draft.set(clock: RoutineClock(hour: 1, minute: 1, days: .every))
      #expect(draft["trigger"] == .object(start), "these hours are changed by saying so")
    }
  }

  @Test(arguments: [
    ("30 7 * * *", RoutineClock.Days.every), ("30 7 * * 1-5", .workdays), ("30 7 * * 0", .one(0)),
    ("30 7 * * 7", .one(0)), ("30 7 * * 3", .one(3)),
  ])
  func simpleHoursAreRead(expr: String, days: RoutineClock.Days) throws {
    let clock = try #require(RoutineClock(["kind": .string("cron"), "expr": .string(expr)]))
    #expect(clock == RoutineClock(hour: 7, minute: 30, days: days))
  }

  @Test(arguments: ["*/5 * * * *", "0 9 1 * *", "0 9 * 3 *", "0 9,18 * * *", "0 9 * * 1,3", "0 9"])
  func hoursThatNeedMoreWordsAreNotGuessedAt(expr: String) {
    #expect(RoutineClock(["kind": .string("cron"), "expr": .string(expr)]) == nil)
  }

  @Test func aChangeTouchesOnlyItsOwnField() {
    let before = Samples.routine()
    func changed(_ change: (inout RoutineDraft) -> Void) -> Set<String> {
      var draft = made(before)
      change(&draft)
      return Set(
        Set(before.keys).union(draft.fields.keys).filter { before[$0] != draft.fields[$0] })
    }
    #expect(changed { $0.set(zone: "owner") } == ["trigger"])
    #expect(
      changed { $0.set(clock: RoutineClock(hour: 8, minute: 0, days: .every)) } == ["trigger"])
    #expect(changed { $0.set(tells: "log") } == ["delivery"])
    #expect(changed { $0.set(each: 100_000) } == ["budget"])
    #expect(changed { $0.set(missed: "skip") } == ["missed"])
    #expect(changed { $0.set(priority: "low") } == ["priority"])
    #expect(changed { $0.set(mind: "primary") } == ["model"])
    #expect(changed { $0.set(stopsAfter: nil) } == ["stopAfterResults"])
    #expect(changed { $0.set(ends: nil) } == ["expiresAt"])
    #expect(changed { $0.takeOut(tool: "web.fetch") } == ["tools"])
  }

  @Test func whereverTheOwnerIsGoesAsTheMacReadsIt() {
    var draft = made(Samples.routine())
    draft.set(zone: "owner")
    #expect(draft.trigger["tz"] == .string("owner"))
    #expect(draft.trigger["expr"] == .string("30 7 * * 1-5"))
    #expect(said(draft)[.zone] == "wherever you are")
    #expect(said(draft)[.when] == "every weekday at 07:30")
  }

  @Test func theDaysThatAreLeftOutStayBehindNewHours() {
    var draft = RoutineDraft(
      Samples.routine(), version: 1,
      when: "every weekday at 07:30, Berlin time, but not on 24 December")
    #expect(said(draft)[.when] == "every weekday at 07:30, but not on 24 December")
    draft.set(clock: RoutineClock(hour: 9, minute: 5, days: .every))
    #expect(said(draft)[.when] == "every day at 09:05, but not on 24 December")
  }

  /// The Mac refuses a day that allows less than one time costs.
  @Test func aDayNeverAllowsLessThanOneTime() {
    var draft = made(Samples.routine())
    draft.set(each: 1_000_000)
    #expect(draft.each == 1_000_000 && draft.daily == 1_000_000)
    draft.set(daily: 50_000)
    #expect(draft.daily == 1_000_000)
  }

  @Test func theMorningCardKeepsItsNotice() {
    var fields = Samples.routine()
    fields["brief"] = .bool(true)
    var draft = made(fields)
    draft.set(tells: "log")
    #expect(draft.fields == fields)
    #expect(said(draft)[.tells] == "with your morning card")
  }

  @Test func sayingItOpensTheTalkWithTheRoutineNamed() async throws {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let model = RoutinesModel(bot: nil, stage: stage)
    let view = Samples.routineView("shop", name: "The shop")
    await model.sayInWords(view, RoutineWords.checkAsk)
    let wish = try #require(stage.wish)
    #expect(stage.talk == "thr_shop" && wish.thread == "thr_shop" && wish.bot == "poppy")
    let about = try #require(wish.about)
    #expect(about.contains("The shop") && about.contains("shop)"))
    #expect(wish.words == RoutineWords.checkAsk)
    #expect(host.sentNow.isEmpty, "the owner sends it")
  }

  @Test func oneWithoutATalkGetsANewOneWithItsBot() async throws {
    let host = HarnessHost()
    var view = Samples.routineView("shop", name: "The shop")
    view.threadId = nil
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let model = RoutinesModel(bot: nil, stage: stage)
    host.answer = .object(["thread": .object(["id": .string("thr_new"), "bot": .string("other")])])
    await model.sayInWords(view)
    #expect(stage.talk == nil && stage.wish == nil && model.refused[view.place] != nil)
    host.answer = .object(["thread": .object(["id": .string("thr_new"), "bot": .string("poppy")])])
    await model.sayInWords(view)
    #expect(stage.talk == "thr_new" && stage.wish?.thread == "thr_new")
    #expect(host.sentNow.last?.route == "POST /threads")
    #expect(host.sentNow.last?.body == ["bot": .string("poppy"), "space": .string("personal")])
  }
}

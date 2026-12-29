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

/// The page "How I do things", and what the owner does on it.
@MainActor @Suite struct WaysTests {
  private static let now = Date(timeIntervalSince1970: 1_798_416_000)

  private func open() async throws -> (Demo, WaysModel) {
    let (demo, workspace) = try await XinuFeaturesTests.open()
    let model = WaysModel(workspace, space: "personal")
    await model.read()
    return (demo, model)
  }

  private func way(_ key: String, _ model: WaysModel) throws -> WayRow {
    try #require(model.known?.ways.first { $0.key == key })
  }

  // MARK: The words

  @Test func eachSaysWhatItRestsOn() throws {
    let ways = FakeWays.sample(now: Self.now).ways
    let line = { (key: String) in ways.first { $0.key == key }.map(WayLine.line) }
    #expect(line("start") == "All 6 times, last on 2026-12-22.")
    #expect(line("day:5") == "Not certain yet. 4 of 5 times, last on 2026-12-18.")
    #expect(line("length") == "You said so on 2026-12-21.")
    #expect(line("words") == "Removed. No bot goes by it.")
  }

  @Test func theFiguresAreCounted() throws {
    let figures = WayFigure.all(FakeWays.sample(now: Self.now).weeks)
    #expect(figures.map(\.id) == ["sent", "taken", "twice"])
    #expect(figures[0].line == "63% in 8 weeks. This week: 4 of 4")
    #expect(figures[2].line == "29% in 8 weeks. This week: 0 of 1")
    let quiet = figures[0].weeks[4]
    #expect(quiet.share == 0 && figures[0].words(quiet) == "no drafts")
    #expect(WayFigure.all([]).allSatisfy { $0.isEmpty })
  }

  // MARK: What the owner does

  @Test func whatWasLearnedIsPutRightAndRemoved() async throws {
    let (demo, model) = try await open()
    try await model.correct(way("start", model), to: "I take no meetings before 11:00")
    #expect(try way("start", model).sure == .said)
    try await model.remove(way("day:5", model))
    #expect(try way("day:5", model).removed)
    try await model.bringBack(way("day:5", model))
    #expect(try !way("day:5", model).removed)
    let acts = await demo.daemon.ways.acts
    #expect(acts.map(\.act) == [.correct, .remove, .restore])
    #expect(acts[0].key == "start" && acts[0].text == "I take no meetings before 11:00")
    #expect(acts.allSatisfy { $0.space == "personal" })
  }

  /// The Mac forgets words of the owner's that they remove. A slip is still put right on the page.
  @Test func theOwnersOwnWordsComeBackAsTheyWere() async throws {
    let (demo, model) = try await open()
    let said = try way("length", model)
    try await model.remove(said)
    #expect(try way("length", model).removed)
    #expect(
      await demo.daemon.ways.answers["personal"]?.ways.contains { $0.key == "length" } == false)
    try await model.bringBack(way("length", model))
    #expect(try way("length", model).text == said.text)
    #expect(try !way("length", model).removed)
    #expect(await demo.daemon.ways.acts.last?.act == .correct)
  }

  /// It holds whatever is switched off, so it stays in sight. Once it is taken away a bot says it again.
  @Test func aKnownRiskStaysInSightUntilItIsTakenAway() async throws {
    let (demo, model) = try await open()
    let risk = try way("risk:no_undo.empty_the_bin", model)
    let start = try way("start", model)
    #expect(risk.isRisk && !start.isRisk)
    try await model.learn(.asking, false)
    #expect(model.known?.ways.filter { $0.area == .asking }.map(\.key) == [risk.key])
    try await model.remove(risk)
    #expect(model.known?.ways.contains { $0.isRisk } == false)
    #expect(await demo.daemon.ways.acts.last?.key == risk.key)
  }

  @Test func anAnswerOfBeforeIsRemovedAndBroughtBack() async throws {
    let (demo, model) = try await open()
    let put = try way("put:msg_1", model)
    #expect(put.isEarlier)
    try await model.remove(put)
    #expect(try way("put:msg_1", model).removed)
    try await model.bringBack(way("put:msg_1", model))
    #expect(try !way("put:msg_1", model).removed)
    #expect(await demo.daemon.ways.acts.map(\.act) == [.remove, .restore])
  }

  @Test func everythingIsRemovedAtOnceAndNothingComesBack() async throws {
    let (demo, model) = try await open()
    try await model.remove(way("length", model))
    try await model.clear()
    #expect(model.known?.ways.isEmpty == true)
    #expect(model.known?.off == [.spending] && model.known?.weeks.isEmpty == false)
    #expect(await demo.daemon.ways.acts.map(\.act) == [.remove, .clear])
  }

  @Test func anAreaIsSwitchedOffAndOn() async throws {
    let (_, model) = try await open()
    #expect(model.known?.off == [.spending])
    try await model.learn(.scheduling, false)
    #expect(model.known?.ways.contains { $0.area == .scheduling } == false)
    try await model.learn(.scheduling, true)
    #expect(model.known?.off == [.spending])
    #expect(model.known?.ways.contains { $0.area == .scheduling } == true)
  }

  @Test func theFirstTalkOpensItsChat() async throws {
    let (demo, model) = try await open()
    let thread = try #require(try await model.startTalk())
    #expect(await demo.daemon.ways.talksIn == thread)
    #expect(model.known?.talk == .open)
    await demo.daemon.turn { $0.ways.talksIn = nil }
    do {
      _ = try await model.startTalk()
      Issue.record("a space without a chat has no place for the questions")
    } catch { #expect(WaysPage.problem(error, .startTalk).contains("Open one with a bot")) }
  }

  @Test func oneSpaceNeverStandsUnderTheNameOfAnother() async throws {
    let (_, model) = try await open()
    #expect(model.known?.ways.isEmpty == false)
    model.show("work")
    #expect(model.known == nil)
    await model.read()
    #expect(model.known?.ways.isEmpty == true)
  }

  // MARK: Pictures

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func expectAlike(_ name: String, _ size: DynamicTypeSize, _ view: some View) {
    // A switch is a part of the system, which draws it in a window alone.
    let problems = LookPicture.check(
      view.padding(.vertical, Space.l), "\(name)-\(size == .large ? "usual" : "largest")",
      size: size, hasField: true)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: Self.sizes) func thePageLooksAsDrawn(size: DynamicTypeSize) {
    var known = FakeWays.sample(now: Self.now)
    known.ways.removeAll { $0.area == .spending }
    expectAlike(
      "ways", size,
      WaysList(known: known, isLive: true, opened: .constant("do:calendar.create")) { _ in })
  }

  @Test(arguments: Self.sizes) func beforeAnythingIsKnown(size: DynamicTypeSize) {
    let known = WaysAnswer(
      space: "personal", off: [], ways: [], weeks: [], talk: .new, past: .none)
    expectAlike(
      "ways-new", size, WaysList(known: known, isLive: true, opened: .constant(nil)) { _ in })
  }

  @Test(arguments: Self.sizes) func puttingRightLooksAsDrawn(size: DynamicTypeSize) throws {
    let start = try #require(
      FakeWays.sample(now: Self.now).ways.first { $0.key == "start" })
    expectAlike(
      "way-correct", size,
      WayWordsField(way: start, said: .constant("I take no meetings before 11:00"), problem: nil)
        .padding(.horizontal, Space.l))
  }
}

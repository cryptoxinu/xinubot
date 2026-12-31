import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuProtocol
import XinuStore
import XinuSync

@testable import Look
@testable import XinuCards
@testable import XinuCardsTesting
@testable import XinuFeatures
@testable import XinuKit

/// What the bots built: the list, the page of one, and what the owner does with it (L41b, rule 41).
@MainActor @Suite struct SystemsTests {
  private let host = HarnessHost()
  private let stage: Stage

  init() throws {
    stage = Stage(host: host, catalog: Catalog(registrations))
    let all = Samples.systems()
    host.answers["/systems"] = try JSONEncoder().encode(all)
    for system in all.systems {
      host.answers["/systems/\(system.place)"] = try JSONEncoder().encode(
        SystemAnswer(system: system, runs: Samples.systemRuns(for: system.steps.first)))
    }
  }

  private func loaded(_ bot: Slug? = nil) async -> SystemsModel {
    let model = SystemsModel(bot: bot, stage: stage)
    await model.load()
    return model
  }

  private func refuse(_ code: ErrorCode, _ details: JSONObject = [:]) {
    host.refusal = DaemonError.refused(
      ErrorBody(code: code, message: "no", retryable: false, details: details))
  }

  // MARK: The list

  @Test func whatIsWrongStandsFirst() async throws {
    let model = await loaded()
    #expect(
      model.systems.map(\.slug) == ["morning-prices", "running-log", "stock-picker", "garden"])
    #expect(model.removed.map(\.slug) == ["old-rates"])
    #expect(await loaded("atlas").systems.isEmpty)
    let failing = try #require(model.system("poppy", "morning-prices"))
    #expect(SystemWords.state(failing) == "Failing")
    #expect(SystemWords.line(failing, now: .now).hasPrefix("The last 3 runs failed"))
  }

  @Test func aRunBetweenReadsChangesTheStatusAndTheMarksTogether() async throws {
    let model = await loaded("poppy")
    var recovered = try #require(model.system("poppy", "morning-prices"))
    #expect(recovered.health == .failing)
    recovered.health = .ok
    recovered.healthWords = nil
    recovered.steps[0].failures = 0
    recovered.steps[0].lastResult = .nothing
    recovered.steps[0].line = "Ran at 7:00, nothing to tell"
    host.answers["/systems/\(recovered.place)"] = try JSONEncoder().encode(
      SystemAnswer(system: recovered, runs: Samples.systemRuns()))
    await model.loadRuns(recovered.bot, recovered.slug)
    let page = try #require(model.page(recovered.bot, recovered.slug))
    #expect(page.system == recovered)
    #expect(page.runs.first?.result == .nothing)
    await model.load()
    let refreshed = try #require(model.page(recovered.bot, recovered.slug))
    #expect(refreshed.system.health == .failing && refreshed.runs.isEmpty)
    await model.loadRuns(recovered.bot, recovered.slug)
    host.purges += 1
    #expect(model.page(recovered.bot, recovered.slug) == nil)
  }

  /// Three words for three things: one waits for the owner, one was paused, and one is off.
  @Test func howOneStandsIsSaidInWordsThatDiffer() async throws {
    var system = try #require(await loaded().system("poppy", "stock-picker"))
    #expect(SystemWords.state(system) == "On")
    system.health = .held
    #expect(SystemWords.state(system) == "Needs you", "one of its steps waits")
    let words: [(SystemView.State, String)] = [
      (.held, "Needs you"), (.paused, "Paused"), (.stopped, "Off"), (.removed, "Removed"),
    ]
    for (state, word) in words {
      system.state = state
      #expect(SystemWords.state(system) == word)
    }
    #expect(SystemWords.days(Samples.book("1", days: 1)) == "1 day with play money")
    #expect(SystemWords.days(Samples.book("1", days: 61)) == "61 days with play money")
  }

  @Test func theSearchFindsThemByName() async {
    #expect(SystemsModel.found("picker", on: stage).isEmpty, "nothing was read yet")
    _ = await loaded()
    #expect(SystemsModel.found(" picker ", on: stage).systems.map(\.slug) == ["stock-picker"])
    #expect(SystemsModel.found("syst", on: stage).hasList)
    #expect(SystemsModel.found("rates", on: stage).isEmpty, "one that was removed is not found")
    #expect(SystemsModel.found("  ", on: stage).isEmpty)
  }

  /// The last copy stands, and nothing is started or stopped by it.
  @Test func withoutTheMacTheyStandAndNothingIsDone() async throws {
    _ = await loaded()
    let silent = HarnessHost()
    (silent.lists, silent.link) = (host.lists, .unreachable)
    silent.failure = TransportError.unreachable
    let model = SystemsModel(bot: nil, stage: Stage(host: silent, catalog: Catalog(registrations)))
    await model.load()
    #expect(model.systems.count == 4 && !model.canAct && model.age.isCopy)
    let one = try #require(model.systems.first)
    #expect(await !model.set(one, .pause))
    #expect(silent.tries == 0)
  }

  // MARK: Acts

  @Test func eachActGoesOutAndHasItsWayBack() async throws {
    let model = await loaded()
    let picker = try #require(model.system("poppy", "stock-picker"))
    let route = "POST /systems/poppy/stock-picker/state"
    let acts: [(SystemStateRequest.State, String?)] = [
      (.pause, "resume"), (.stop, "resume"), (.remove, "restore"), (.rollback, nil),
      (.resume, nil), (.restore, nil),
    ]
    for (state, back) in acts {
      stage.done = nil
      #expect(await model.set(picker, state))
      #expect(host.sentNow.last?.route == route)
      #expect(host.sentNow.last?.body == ["state": .string(state.rawValue)])
      #expect(stage.done?.undo?.body == back.map { ["state": .string($0)] })
      #expect(stage.done?.words == SystemWords.done(state, "Stock picker"))
    }
    await model.start(picker.steps[0], of: picker)
    #expect(host.sentNow.last?.route == "POST /systems/poppy/stock-picker/steps/pull/run")
  }

  /// A version in which a strange device had a part comes back by a second yes alone.
  @Test func aStrangersVersionAsksOnceMore() async throws {
    let model = await loaded()
    let picker = try #require(model.system("poppy", "stock-picker"))
    refuse(.conflict, ["reason": .string("device")])
    #expect(await !model.set(picker, .rollback))
    #expect(model.refused[picker.place]?.hasPrefix("A device that was never yours") == true)
    #expect(model.secondYes == [picker.place: .rollback])
    #expect(stage.done == nil)
    host.refusal = nil
    #expect(await model.set(picker, .rollback, evenSo: true))
    #expect(
      host.sentNow.last?.body == ["state": .string("rollback"), "evenSo": .bool(true)])
    #expect(model.secondYes.isEmpty && model.refused.isEmpty)
    // Any other reason offers no such way.
    refuse(.conflict, ["reason": .string("needs_signature")])
    #expect(await !model.set(picker, .rollback))
    #expect(model.secondYes.isEmpty && model.refused[picker.place] != nil)
  }

  @Test func aPageIsPutBesideItsBotBeforeItOpens() async throws {
    let model = await loaded()
    let log = try #require(model.system("poppy", "running-log"))
    var page = try #require(log.pages?.first)
    await model.open(page, of: log, isKept: true)
    #expect(host.sentNow.isEmpty && stage.pageView == page.viewId)
    stage.pageView = nil
    page.removed = true
    await model.open(page, of: log, isKept: false)
    #expect(host.sentNow.map(\.route) == ["POST /views/\(Samples.form().id)/restore"])
    #expect(stage.pageView == page.viewId)
  }

  @Test func whatItReadsAndWhatItCannotDoIsSaid() async throws {
    let model = await loaded()
    let picker = try #require(model.system("poppy", "stock-picker"))
    #expect(
      SystemWords.reach(picker)
        == "It reads example.com. It is code on your Mac and asks no model.")
    let log = try #require(model.system("poppy", "running-log"))
    #expect(SystemWords.reach(log).hasPrefix("It reads nothing from the web."))
    #expect(
      SystemWords.runs(Samples.systemRuns())
        == "Of the last 24, 3 told you something, 20 had nothing to tell, and 1 failed.")
  }

  // MARK: Pictures

  @Test func theList() async throws {
    let model = await loaded()
    try pictures("systems", SystemsPage(model))
  }

  @Test func theListWithNothingAndOneThatCouldNotBeRead() async throws {
    host.answers["/systems"] = try JSONEncoder().encode(SystemsAnswer(systems: []))
    try pictures("systems-empty", SystemsPage(await loaded()))
    let failed = SystemsModel(
      bot: nil, stage: Stage(host: HarnessHost(), catalog: Catalog(registrations)))
    await failed.load()
    try #require(failed.problem != nil && !failed.isLoaded)
    try pictures("systems-failed", SystemsPage(failed))
  }

  @Test(arguments: ["stock-picker", "morning-prices", "running-log"])
  func thePageOfOne(_ slug: Slug) async throws {
    let model = await loaded("poppy")
    await model.loadRuns("poppy", slug)
    let page = try #require(model.page("poppy", slug))
    try #require(page.runs.count == 24)
    if slug == "morning-prices" {
      #expect(page.system.steps.first?.lastResult == .failed)
      #expect(page.runs.prefix(while: { $0.result == .failed }).count == 3)
      #expect(page.runs.filter { $0.result == .failed }.count == 3)
    }
    try pictures("system-\(slug)", SystemPageView(model, slug))
  }

  @Test func theSecondYes() async throws {
    let model = await loaded("poppy")
    refuse(.conflict, ["reason": .string("device")])
    await model.set(try #require(model.system("poppy", "stock-picker")), .rollback)
    try pictures("system-second-yes", SystemPageView(model, "stock-picker"))
  }

  /// A page as the owner opens it: what a step drew, with its form.
  @Test func thePageThatAStepDrew() async throws {
    let view = Samples.form()
    host.views[view.id] = view
    let card = Samples().card(Samples.view, fallback: "Runs")
    let context = CardContext(
      card: card, status: CardStatus(state: .open), bot: Self.faces[0], stage: stage)
    let body = ViewCard(viewId: view.id, rev: 1)
    await ViewReader.of(body, context).follow(1)
    try pictures(
      "system-page-form",
      ScrollView { ShownView(body: body, context: context, place: .page) }.background(Tint.canvas))
  }

  private static let faces = [BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato)]

  private func pictures(_ name: String, _ page: some View) throws {
    let phone = Size.target == Size.touch
    for isLargest in phone ? [false, true] : [false] {
      let width: CGFloat = phone ? (isLargest ? 320 : 393) : Size.Mac.page
      let height: CGFloat = phone ? (isLargest ? 2_400 : 1_100) : 1_000
      for scheme in [ColorScheme.light, .dark] {
        let shown =
          page
          .frame(width: width, height: height)
          .environment(\.botFaces, Self.faces)
          .environment(\.avatarsHoldStill, true).environment(\.glassIsSolid, true)
          .environment(\.colorScheme, scheme).environment(\.locale, Locale(identifier: "en_GB"))
          .environment(\.timeZone, .gmt)
          .dynamicTypeSize(isLargest ? .accessibility5 : .large)
        let image = try #require(WindowPicture.take(shown, scheme))
        #expect(image.width == Int(width) && image.height == Int(height))
        let top: CGFloat = isLargest ? 200 : 100
        let content = try #require(
          image.cropping(to: CGRect(x: 0, y: top, width: width, height: height - top)))
        #expect(!CardHarness.isOneColour(content), "\(name) is blank")
        let file =
          "\(phone ? "phone" : "mac")-\(isLargest ? "largest" : "usual")-\(scheme == .dark ? "dark" : "light").png"
        Testing.Attachment.record(image, named: "\(name)-\(file)", as: .png)
        try save(image, page: name, file: file)
      }
    }
  }

  private func save(_ image: CGImage, page: String, file: String) throws {
    guard let shelf = LookPicture.Shelf.asked else { return }
    let folder = shelf.folder.appending(path: "screen/XinuFeatures/\(page)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let destination = try #require(
      CGImageDestinationCreateWithURL(
        folder.appending(path: file) as CFURL, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, image, nil)
    try #require(CGImageDestinationFinalize(destination))
  }
}

/// A form on the page of a system: one entry, for the version that drew it (L41b, rules 38 and 40).
@MainActor @Suite struct SystemEntryTests {
  private let host = HarnessHost()
  private let stage: Stage
  private let view = Samples.form()

  init() { stage = Stage(host: host, catalog: Catalog(registrations)) }

  private func opened(_ view: KitView) async -> ViewReader {
    host.views[view.id] = view
    let card = Samples().card(Samples.view, fallback: "Runs")
    let context = CardContext(
      card: card, status: CardStatus(state: .open),
      bot: BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato), stage: stage)
    let reader = ViewReader(ViewCard(viewId: view.id, rev: view.rev), context)
    await reader.follow(view.rev)
    return reader
  }

  /// What the button of the form sends once something was typed.
  private func entry(_ reader: ViewReader) throws -> KitAct {
    reader.model.set("km", to: .integer(8))
    reader.model.set("note", to: .string("By the river"))
    let add = try #require(reader.model.view.actions?.first)
    let sent = Sent()
    reader.model.tap(add, row: nil) { sent.all.append($0) }
    guard case .step(let act)? = sent.all.first else {
      Issue.record("it starts no step")
      throw CancellationError()
    }
    return act
  }

  @MainActor private final class Sent { var all: [KitOutgoing] = [] }

  @Test func anEntryNamesTheVersionOfItsPageAndClearsTheForm() async throws {
    let reader = await opened(view)
    host.answer = .object(["fired": .string("occ_1")])
    let act = try entry(reader)
    reader.take(.step(act))
    try await eventually("sent") { reader.model.said != nil }
    let sent = try #require(host.sentNow.first)
    #expect(sent.route == "POST /views/\(view.id)/act")
    #expect(sent.body["digest"] == .string("a") && sent.body["action"] == .string("add"))
    #expect(sent.body["values"] == .object(act.values))
    #expect(reader.model.state["km"] == nil && reader.model.state["note"] == nil)
    #expect(reader.model.said == "Taken. The page follows in a moment.")
    #expect(stage.problem == nil)
  }

  /// While the entry is on its way the owner goes on with the next one.
  @Test func whatWasTypedInTheMeantimeStays() async throws {
    let reader = await opened(view)
    host.answer = .object(["fired": .string("occ_1")])
    let act = try entry(reader)
    host.whenAsked = { reader.model.set("note", to: .string("The next one")) }
    reader.take(.step(act))
    try await eventually("sent") { reader.model.said != nil }
    #expect(reader.model.state["note"] == .string("The next one"))
    #expect(reader.model.state["km"] == nil)
  }

  /// A question to a bot starts no system, and names no version.
  @Test func onlyAnEntryNamesAVersion() async throws {
    let reader = await opened(view)
    reader.take(.ask(KitAct(view: view.id, rev: 1, action: "add", values: [:])))
    try await eventually("sent") { !host.sentNow.isEmpty }
    #expect(host.sentNow.first?.body["digest"] == nil)
  }

  /// The system has another version by now: the new page is shown, and what was typed is still there.
  @Test func anEntryForAnEarlierVersionIsNotTaken() async throws {
    let reader = await opened(view)
    let act = try entry(reader)
    host.views[view.id] = Samples.form(rev: 1, digest: "b")
    host.refusal = DaemonError.refused(
      ErrorBody(
        code: .conflict, message: "no", retryable: false,
        details: ["reason": .string("changed_since"), "digest": .string("b")]))
    reader.take(.step(act))
    try await eventually("said") { stage.problem != nil }
    #expect(stage.problem == Words.refusal(.conflict))
    #expect(reader.model.state["note"] == .string("By the river"))
    host.refusal = nil
    host.answer = .object(["fired": .string("occ_2")])
    reader.take(.step(act))
    try await eventually("sent") { !host.sentNow.isEmpty }
    #expect(host.sentNow.first?.body["digest"] == .string("b"), "the page of the new version")
  }

  @Test func aSystemThatStandsStillSaysSo() async throws {
    let reader = await opened(view)
    host.refusal = DaemonError.refused(
      ErrorBody(
        code: .conflict, message: "it is paused", retryable: false,
        details: ["reason": .string("not_now")]))
    reader.take(.step(try entry(reader)))
    try await eventually("said") { stage.problem != nil }
    #expect(stage.problem == SystemWords.notNow)
    #expect(reader.model.state["note"] == .string("By the river"))
  }

  /// Without the Mac it waits, and nothing that was typed goes.
  @Test func withoutTheMacItWaitsWithItsVersion() async throws {
    let reader = await opened(view)
    host.link = .noInternet
    reader.take(.step(try entry(reader)))
    try await eventually("queued") { !host.queued.isEmpty }
    #expect(host.queued.first?.body["digest"] == .string("a"))
    #expect(reader.model.state["note"] == .string("By the river"))
  }

  @Test func aButtonAsksOnlyWhereItsPageWantsIt() async {
    let plain = await opened(view)
    let act = KitAct(view: view.id, rev: 1, action: "add", values: [:])
    #expect(plain.question(.step(act)) == nil)
    let asks = await opened(Samples.form(asks: true))
    for tap in [KitOutgoing.step(act), .ask(act), .record(act)] {
      #expect(asks.question(tap) == "“Add”: do this now?")
    }
    for tap in [KitOutgoing.open(nil), .copy("a"), .undo, .retry(view.id)] {
      #expect(asks.question(tap) == nil)
    }
  }
}

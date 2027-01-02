import Foundation
import Look
import SwiftUI
import Testing
import XinuCards
import XinuCardsTesting
import XinuCompat
import XinuProtocol
import XinuSync

@testable import XinuDemo
@testable import XinuFeatures

/// The view of a bot's computer against the invented daemon, with real sockets, signatures and proofs.
@MainActor @Suite struct ComputerTests {
  private let id = DemoComputers.booking

  private func opened(
    _ kind: String = "", _ change: (@Sendable (inout FakeComputer) -> Void)? = nil
  ) async throws -> (demo: Demo, model: ComputerModel) {
    let (demo, workspace) = try await open(.scene(kind.isEmpty ? "computer" : "computer.\(kind)"))
    if let change { await demo.daemon.change(0, change) }
    let model = ComputerModel(id, host: workspace, clock: QuickClock(times: 20))
    model.begin()
    try await eventually("the line is open") { model.line == .open && model.control != nil }
    return (demo, model)
  }

  private func heard(_ demo: Demo) async -> [ComputerAsk] { await demo.daemon.computers[0].heard }
  private func done(_ demo: Demo) async -> [InputEvent] { await demo.daemon.computers[0].done }

  private func taken(_ kind: String = "") async throws -> (demo: Demo, model: ComputerModel) {
    let (demo, model) = try await opened(kind)
    try await eventually("a picture") { model.picture != nil }
    await model.takeOver(from: "Poppy")
    try await eventually("taken over") { model.isMine }
    return (demo, model)
  }

  // MARK: Watching

  @Test func itShowsWhatTheBotDoes() async throws {
    let (demo, model) = try await opened()
    try await eventually("a picture") { model.picture != nil }
    #expect(model.picture?.meta.width == DemoComputers.size.width)
    #expect(ComputerWords.site(model.picture?.meta.origin) == "www.trattoria.example")
    #expect(model.status?.step == "Choosing 19:00 for four")
    #expect(model.status?.next == "Add it to your calendar")
    #expect(model.control?.also?.map(\.name) == ["maps.example"])
    #expect(!model.isMine && !model.isElsewhere && !model.waits)
    #expect(model.isLive, "the app stays open for it")
    let shown = try #require(model.picture?.meta.n)
    try await eventually("the picture is acknowledged") {
      await heard(demo).contains(.seen(ComputerSeen(n: shown)))
    }
    await demo.daemon.change(0) { $0.step = "Writing the name" }
    try await eventually("the next step") { model.status?.step == "Writing the name" }
    #expect(model.done == ["Choosing 19:00 for four"])
    model.readSteps()
    try await eventually("the last steps, each with its picture") {
      model.steps.count == 2 && model.steps.allSatisfy { $0.image != nil }
    }
    model.leave()
    #expect(model.picture == nil)
    try await eventually("the Mac hears that nobody looks") {
      await heard(demo).last == .background(ComputerBackground())
    }
  }

  /// What the owner points at waits in the field of the talk with its place, and nothing is sent by the tap (R-681).
  @Test func aPlaceOnTheScreenGoesIntoTheTalk() async throws {
    let (_, model) = try await opened()
    try await eventually("a picture") { model.picture != nil }
    let shown = try #require(model.picture)
    #expect(!shown.data.isEmpty)
    var port = Viewport()
    port.show(CGSize(width: 1000, height: 500), in: CGSize(width: 500, height: 500))
    #expect(
      PointSheet.place(of: CGPoint(x: 125, y: 250), in: port) == CGPoint(x: 0.25, y: 0.5))
    #expect(PointSheet.place(of: CGPoint(x: 125, y: 20), in: port) == nil)

    let workspace = try #require(model.host as? Workspace)
    let composer = ComposerState.of(DemoScenes.boats, in: workspace)
    try await composer.point(at: CGPoint(x: 0.25, y: 0.5), in: shown.data, of: id)
    let file = try #require(composer.attachments.first)
    #expect(file.point == PicturePoint(x: 0.25, y: 0.5, computer: id))
    #expect(file.mediaType == "image/jpeg" && ShownFile(file).point == file.point)
    #expect(await workspace.ownFile(file.blob) == shown.data)
    // Another tap on the same picture moves the mark and keeps which screen it is.
    let request = try #require(await composer.pointRequest(for: file, at: 0))
    #expect(request.picture.place == CGPoint(x: 0.25, y: 0.5))
    request.done(CGPoint(x: 0.5, y: 0.75))
    #expect(composer.attachments.first?.point == PicturePoint(x: 0.5, y: 0.75, computer: id))
    // A late answer from the old sheet cannot overwrite a newer mark.
    request.done(.zero)
    #expect(composer.attachments.first?.point == PicturePoint(x: 0.5, y: 0.75, computer: id))
  }

  @Test func aSleepingOneStartsOnlyWhenAsked() async throws {
    let (demo, workspace) = try await open(.scene("computer"))
    let model = ComputerModel(DemoComputers.asleep, host: workspace)
    model.begin()
    try await eventually("asleep") { model.status?.state == .asleep }
    #expect(model.picture == nil && !model.canTake)
    #expect(!model.isLive, "nothing to watch, so the app may close")
    #expect(await demo.daemon.computers[1].info.state == .asleep)
    await model.wake()
    try await eventually("awake with a picture") { model.isLive && model.picture != nil }
    model.leave()
  }

  // MARK: Taking over

  @Test func oneTapTakesItAndGivesItBack() async throws {
    let (demo, model) = try await taken()
    #expect(model.isWhole)
    #expect(await demo.daemon.computers[0].info.control.holder == .owner)
    let typed = InputMapper.press("Tab") + [.text(InputText(text: "Sam"))]
    model.act(typed)
    model.note = "  The name is filled in. "
    model.handBack()
    // What was done after the word to hand it back belongs to nobody.
    model.act([.text(InputText(text: "late"))])
    try await eventually("given back") { !model.isMine && model.control?.control.holder == .agent }
    let computer = await demo.daemon.computers[0]
    #expect(computer.done == typed)
    #expect(computer.notes == ["The name is filled in."])
    #expect(model.note.isEmpty && !model.isGivingBack)
    try await eventually("the picture is there again") { model.picture != nil }
    model.leave()
  }

  /// Rules 28 and 31: what the Mac had already done when the line was lost is not done twice.
  @Test func aLostLineGoesOnWithoutRepeatingAnything() async throws {
    let (demo, model) = try await taken()
    let before = try #require(model.control?.control.gen)
    await demo.daemon.change(0) { $0.silentBatches = 1 }
    model.act([.text(InputText(text: "one"))])
    try await eventually("carried out, and the answer is lost") { await done(demo).count == 1 }
    await demo.daemon.cutViewers()
    try await eventually("the line is lost") { model.line == .lost }
    #expect(model.isMine && !model.isLive)
    model.act([.text(InputText(text: "two"))])
    try await eventually("the take goes on") {
      model.line == .open && (model.control?.control.gen ?? 0) > before && model.isMine
    }
    model.act([.text(InputText(text: "three"))])
    try await eventually("each once and in order") {
      let words = await done(demo).map { event in
        if case .text(let text) = event { text.text } else { "" }
      }
      return words.joined() == "onetwothree"
    }
    model.leave()
  }

  @Test func aNewTakeCanSendInputAfterAnInterruptedResume() async throws {
    let (demo, model) = try await taken()
    defer { model.leave() }
    await demo.daemon.change(0) { $0.endOnResume = true }
    await demo.daemon.cutViewers()
    try await eventually("control ends before the resume answer") { model.waits && model.canTake }
    await model.takeOver(from: "Poppy")
    try await eventually("taken again") { model.isMine }
    model.act([.text(InputText(text: "new"))])
    try await eventually("the new take sends input") { await done(demo).count == 1 }
  }

  /// Rule 20 of L54.
  @Test func outOfSightATakeEndsAndCannotGoOn() async throws {
    let (demo, model) = try await taken()
    model.moved(to: .background)
    #expect(!model.isMine && model.picture == nil)
    try await eventually("it is told") {
      await demo.daemon.computers[0].info.control.holder != .owner
    }
    model.moved(to: .active)
    try await eventually("it waits to be given back") { model.waits && model.picture != nil }
    #expect(await !heard(demo).contains { if case .resume = $0 { true } else { false } })
    model.handBack()
    try await eventually("the bot goes on") { model.control?.control.holder == .agent }
    model.leave()
  }

  @Test func anotherDeviceIsAskedAboutByName() async throws {
    let (demo, model) = try await opened("taken")
    defer { model.leave() }
    try await eventually("ready to take over") { model.canTake }
    #expect(model.isElsewhere && model.picture == nil)
    await model.takeOver(from: "Poppy")
    try await eventually("not without force") { model.problem == Words.refusal(.ownerInControl) }
    #expect(model.isElsewhere && !model.isMine)
    #expect(await demo.daemon.computers[0].info.control.gen == 4)
    await model.takeOver(from: "Poppy", force: true)
    try await eventually("taken") { model.isMine }
    #expect(await demo.daemon.computers[0].info.control.gen == 5)
  }

  /// Rule 35: nothing is closed and nothing goes back before the owner has said what becomes of it.
  @Test func whatIsLeftHoldsItBack() async throws {
    let (demo, model) = try await taken()
    await demo.daemon.change(0) { $0.left = [.passwordField, .ownerTab] }
    model.handBack()
    try await eventually("the check") { model.check != nil }
    #expect(
      ComputerWords.left(model.check?.why ?? []) == [
        "A password in a field", "A page that you opened",
      ])
    #expect(model.isMine && !model.isGivingBack)
    model.keepIt()
    #expect(model.check == nil && model.isMine)
    model.handBack()
    try await eventually("the check comes again") { model.check != nil }
    model.handBack(see: true)
    try await eventually("given back") { !model.isMine && model.check == nil }
    #expect(await demo.daemon.computers[0].notes.count == 1)
    model.leave()
  }

  /// Rule 21: it takes no face, reaches the check alone, and ends with its line.
  @Test func aCheckOfASiteTakesNoFace() async throws {
    let (demo, model) = try await opened("check")
    try await eventually("the check") { model.control?.challenge != nil && model.canTake }
    model.solve(.challenge)
    try await eventually("within reach") { model.isMine }
    #expect(!model.isWhole && model.scope == .challenge)
    await demo.daemon.cutViewers()
    try await eventually("it ended with the line") { !model.isMine }
    #expect(await !heard(demo).contains { if case .take = $0 { true } else { false } })
    model.leave()
  }

  // MARK: What is asked for

  @Test func theLineDecidesWhatIsAskedFor() async throws {
    let host = PlayedHost()
    let model = ComputerModel("cmp_a", host: host)
    model.begin()
    try await eventually("a line") { host.wire != nil }
    host.wire?.say(.hello(ComputerHello(info: host.info, viewers: 1, fresh: "f")))
    try await eventually("asked") { host.wire?.wants.count == 1 }
    #expect(host.wire?.wants[0].fps == 10)
    #expect(host.wire?.wants[0].maxEdge == (Compat.isPhone ? 1280 : 1600))
    host.computerWay = .relay
    model.wayChanged()
    try await eventually("asked again") { host.wire?.wants.count == 2 }
    let relay = try #require(host.wire?.wants.last)
    #expect((relay.maxEdge, relay.fps, relay.kbps) == (1000, 5, 1000))
    host.computerWay = .costly
    model.wayChanged()
    try await eventually("asked again") { host.wire?.wants.count == 3 }
    #expect(host.wire?.wants.last?.fps == 5)
    // Not wanted any more, and still said to be seen, so that the next one comes.
    let old = FrameMeta(
      n: 7, t: 0, gen: 1, width: 10, height: 10, key: true, sensitive: false, secureFocus: false)
    let state = ControlState(holder: .agent, gen: 2, since: 0)
    host.wire?.say(.control(ComputerControl(control: state)))
    host.wire?.say(.frame(ComputerFrame(meta: old, bytes: 3)), Data([1, 2, 3]))
    try await eventually("seen") { host.wire?.asks.contains(.seen(ComputerSeen(n: 7))) == true }
    #expect(model.picture == nil)
    host.wire?.say(.closed(ComputerClosed(reason: .viewers)))
    try await eventually("full") { model.line == .full }
    #expect(host.opened == 1, "nothing is tried again by itself")
    model.leave()
  }

  @Test func aSilentLineIsLeft() async throws {
    let host = PlayedHost()
    let model = ComputerModel("cmp_a", host: host, clock: QuickClock(times: 100))
    model.begin()
    try await eventually("a line") { host.wire != nil }
    host.wire?.say(.hello(ComputerHello(info: host.info, viewers: 1, fresh: "f")))
    try await eventually("another line") { host.opened > 1 }
    model.leave()
  }

  // MARK: The card

  @Test func theCardOpensThePlaceItNames() throws {
    let catalog = Catalog(registrations)
    let card = CardRecord.Body.screenHelp(
      ScreenHelpCard(computer: id, question: "?", at: "lse_01JZ0000000000000000000001"))
    let action = try #require(catalog.actions(Samples().card(card), CardStatus()).first)
    guard case .open(let surface, let parameters) = action.effect else {
      Issue.record("it opens nothing")
      return
    }
    #expect(catalog.hasSurface(surface))
    #expect(parameters == ["id": id, "at": "lse_01JZ0000000000000000000001"])
    #expect(catalog.actions(Samples().card(card), CardStatus(state: .resolved)).isEmpty)
  }

  @Test func itOpensAsAPage() async {
    let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
    await stage.perform(.open(surface: ComputerSurface.id, ["id": id]), card: nil)
    #expect(stage.pageSurface == ComputerSurface.route(id) && stage.surface == nil)
  }

  #if os(macOS)
    /// After a lock a talk can open before the bots are known, and no news of a computer comes later.
    @Test func aTalkFindsTheComputerOfABotThatIsKnownLater() async throws {
      let (demo, workspace) = try await open(.empty)
      var info = PlayedHost().info
      info.work = ComputerWork(bot: "poppy", runId: "run_1", task: "Booking the table")
      let answer = ComputersAnswer(computers: [info])
      await demo.daemon.turn {
        $0.beside = { method, path, _ in
          guard (method, path) == ("GET", "/computers") else { return nil }
          return try JSONEncoder().encode(answer)
        }
      }
      let talk = OpenedTalk.Face()
      let page = PageWindow(
        OpenedTalk(
          face: talk, workspace: workspace,
          stage: Stage(host: workspace, catalog: Catalog(registrations))))
      try await eventually("the talk has asked for the computers") {
        await demo.daemon.seen.contains { $0.method == "GET" && $0.path == "/computers" }
      }
      #expect(page.find("thread.computer") == nil)
      talk.bot = BotFace(slug: "poppy", name: "Poppy")
      try await eventually("the button is there") { page.find("thread.computer") != nil }
    }
  #endif

  /// The bot's own Mac runs, and the program on the Mac cannot show it yet (L60b).
  @Test(arguments: [
    ("no_view", ErrorCode.unsupported, "Xinu Bot on your Mac cannot show this computer yet."),
    ("failed", .toolFailed, "It did not start, or it stopped by itself."),
  ])
  func aMacThatCannotBeSeenSaysWhyAndIsTriedAgain(
    kind: String, reason: ErrorCode, words: String
  ) async throws {
    let (_, workspace) = try await open(.scene("computer.mac.\(kind)"))
    let model = ComputerModel(DemoComputers.mac, host: workspace)
    model.begin()
    try await eventually("unavailable") { model.status?.state == .unavailable }
    #expect(model.status?.reason == reason)
    #expect(ComputerWords.why(model.status?.reason) == words)
    #expect(model.picture == nil && !model.canTake && model.canWake)
    await model.wake()
    try await eventually("tried again") { model.status?.state == .awake }
    #expect(!model.canWake)
  }

  @Test func whatCannotBeSeenIsSaidInPlainWords() {
    #expect(ComputerWords.why(nil) == "It cannot be started right now.")
    #expect(ComputerWords.why(.nodeOffline) == "It does not answer.")
    #expect(ComputerWords.why(.timeout) == "It runs, but no picture of it came.")
    #expect(ComputerWords.why(.diskLow) == Words.refusal(.diskLow))
    var info = PlayedHost().info
    (info.state, info.reason) = (.unavailable, .unsupported)
    #expect(
      ComputerWords.state(info, bot: nil) == "Xinu Bot on your Mac cannot show this computer yet.")
    (info.state, info.reason) = (.asleep, .hostBusy)
    #expect(
      ComputerWords.state(info, bot: nil)
        == "Asleep. Your Mac has other large work to do right now.")
    info.reason = nil
    #expect(ComputerWords.state(info, bot: nil) == "Asleep")
    (info.state, info.reason) = (.awake, .ownerInControl)
    #expect(ComputerWords.state(info, bot: nil) == "Giving the Mac back…")
  }

  @Test func theListSaysWhoIsAtWork() {
    var info = PlayedHost().info
    #expect(ComputerWords.state(info, bot: nil) == "Nothing to do right now")
    info.work = ComputerWork(bot: "poppy", runId: "run_1", task: "Booking the table")
    #expect(ComputerWords.state(info, bot: "Poppy") == "Poppy: Booking the table")
    info.control.waits = true
    #expect(ComputerWords.state(info, bot: "Poppy") == "Waits for you to give it back")
    info.control = ControlState(holder: .owner, gen: 1, since: 0)
    #expect(ComputerWords.state(info, bot: "Poppy") == "You have taken over")
    #expect(ComputerWords.starting(30_000) == "Up to 30 seconds.")
    #expect(ComputerWords.starting(120_000) == "Up to 2 minutes.")
    #expect(ComputerWords.starting(nil) == "One moment.")
  }
}

#if os(macOS)
  /// A talk whose bot is not known at first.
  private struct OpenedTalk: View {
    @MainActor @Observable final class Face { var bot = BotFace.app }

    let face: Face
    let workspace: Workspace
    let stage: Stage

    var body: some View {
      ThreadScreen(
        "thr_1", bot: face.bot, state: .idle, threads: [], stage: stage, workspace: workspace,
        openThread: { _ in }, openBot: {})
    }
  }
#endif

/// A Mac that says what a test tells it to.
@MainActor private final class PlayedHost: ComputerHost {
  var link = LinkState.live
  let canApprove = true
  let deviceId = "dev_1"
  var computerWay = ComputerWay.home
  let computerNews = 0
  private(set) var wire: PlayedWire?
  private(set) var opened = 0
  let info = ComputerInfo(
    id: "cmp_a", source: "browser", space: "personal", name: "A", machine: "Mac", state: .awake,
    control: ControlState(holder: .none, gen: 1, since: 0))

  func computers() async throws -> [ComputerInfo] { [info] }
  func wake(_ computer: ComputerId) async throws {}
  func sleep(_ computer: ComputerId) async throws {}
  func watch(_ computer: ComputerId) async throws -> any ComputerWire {
    opened += 1
    let wire = PlayedWire()
    self.wire = wire
    return wire
  }
  func signTake(
    _ take: OwnerTakeover, reason: String, ifStill isAsked: Workspace.StillAsked
  ) async throws -> OwnerSigned { throw WorkspaceError.notSigned }
}

@MainActor private final class PlayedWire: ComputerWire {
  private(set) var asks: [ComputerAsk] = []
  private let words: AsyncStream<ComputerWord>
  private let mouth: AsyncStream<ComputerWord>.Continuation

  init() { (words, mouth) = AsyncStream.makeStream() }

  var wants: [ComputerWant] {
    asks.compactMap { if case .want(let want) = $0 { want } else { nil } }
  }
  func say(_ tell: ComputerTell, _ picture: Data? = nil) {
    mouth.yield(ComputerWord(tell, picture: picture))
  }
  func send(_ ask: ComputerAsk) async throws { asks.append(ask) }
  func next() async throws -> ComputerWord {
    for await word in words { return word }
    throw TransportError.hostSilent
  }
  nonisolated func close() { mouth.finish() }
}

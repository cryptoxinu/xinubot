import Foundation
import Synchronization
import Testing
import XinuProtocol
import XinuStore

@testable import XinuSync

private let lamp = "prt_01JZ0000000000000000000001"

private func home() -> HouseView {
  HouseView(
    asOf: 0, place: .here, line: "Nothing is on.", rooms: [],
    parts: [
      HousePart(
        id: lamp, device: "dev_01JZ0000000000000000000009", name: "Big lamp", nameBy: .owner,
        kind: .light, icon: "light", abilities: [.power],
        state: [HouseState(ability: .power, value: .string("off"), at: 0, source: .told)],
        reach: .ok, since: 0, class: .open, choice: .ask, limits: HouseLimits(), leaveAlone: false,
        order: 0)
    ], groups: [], links: [], candidates: [], names: [],
    counts: HouseCounts(on: 0, noAnswer: 0, candidates: 0, hubs: 0, speakers: 0))
}

private let on = HouseSetting(ability: .power, value: .string("on"))

/// Signals from the engine itself, before it can get back to the main actor.
private final class WakeSignal: Transport {
  let inner: any Transport
  let next = Mutex<DispatchSemaphore?>(nil)

  init(_ inner: any Transport) { self.inner = inner }
  var path: PathState { inner.path }
  var pathChanges: AsyncStream<PathState> { inner.pathChanges }
  func send(_ request: WireRequest) async throws -> WireAnswer { try await inner.send(request) }
  func open(_ request: WireRequest) async throws -> any Socket { try await inner.open(request) }
  func woke() {
    inner.woke()
    _ = next.withLock { $0?.signal() }
  }
  func rested() { inner.rested() }
}

/// What is told of a part, without its times.
private struct Heard: Equatable {
  let reach: HouseReach
  let asked: HouseSetting?
  let values: [JSONValue]
  let sources: [HouseState.Source]

  init(_ part: HousePartNow) {
    (reach, asked) = (part.reach, part.asked)
    (values, sources) = (part.state.map(\.value), part.state.map(\.source))
  }
  init(_ part: HousePart) {
    (reach, asked) = (part.reach, part.asked)
    (values, sources) = (part.state.map(\.value), part.state.map(\.source))
  }
}

/// `proto/fixtures/house.json`, as the test of the real house writes it.
private struct Story: Decodable {
  struct Word: Decodable {
    let now: HouseNow?
    let answer: HouseActAnswer?
    let read: HouseReadAnswer?
  }
  let view: HouseView
  let words: [Word]

  static func named(_ name: String) throws -> Story {
    var root = URL(filePath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    let data = try Data(contentsOf: root.appending(path: "proto/fixtures/house.json"))
    return try #require(try JSONDecoder().decode([String: Story].self, from: data)[name])
  }
}

/// The house over the same link as everything else: what the stream says of it, and what a tap does.
/// A word of the house that never comes ends the test at its limit, and a stream that is over ends it at once.
@MainActor @Suite(.timeLimit(.minutes(5))) struct HouseTests {
  private let daemon = FakeDaemon()

  private func open(clock: any Clock<Duration> = QuickClock()) async throws -> Workspace {
    await daemon.turn { $0.house = FakeHouse(home()) }
    return try await Device(daemon, id: "dev_01JZ0000000000000000000001", clock: clock).open()
  }

  @Test func aTapIsDoneOnceAndTheStreamSaysWhatIsSo() async throws {
    let workspace = try await open()
    var news = workspace.house.news.makeAsyncIterator()
    let answer = try await workspace.act(lamp, on)
    #expect(answer.outcomes.map(\.result) == [.confirmed])
    var states: [HouseState] = []
    while states.last?.source != .set {
      guard let next = await news.next() else { throw CancellationError() }
      guard case .now(let now, let at) = next else { continue }
      #expect(at != nil)
      states += now.parts.flatMap(\.state)
    }
    #expect(states.map(\.source) == [.assumed, .set])
    #expect(try await workspace.readHouse().parts[0].state[0].value == .string("on"))
    #expect(await daemon.house?.acts.count == 1)
  }

  /// The yes is signed for the network that was read of, and the server refuses it in another one.
  @Test func theHomeNetworkIsSignedForAndANoIsNot() async throws {
    let workspace = try await open()
    let network = HouseNetwork(mark: "one", link: .wifi, since: 5, asks: .first)
    await daemon.turn {
      $0.house!.view.place = .unknown("unknown")
      $0.house!.view.network = network
    }
    try await workspace.isNoHome(network)
    #expect(try await workspace.readHouse().network?.asks == .no)
    var other = network
    other.mark = "two"
    await #expect(throws: HouseError.refused(.conflict)) {
      try await workspace.isHome(other, reason: "Say that the server is at your home")
    }
    try await workspace.isHome(network, reason: "Say that the server is at your home")
    let house = try await workspace.readHouse()
    #expect(house.place == .here && house.network == nil && house.homeMark == network.mark)
    await #expect(throws: HouseError.refused(.conflict)) {
      try await workspace.forgetHome("two")
    }
    try await workspace.forgetHome(network.mark)
    #expect(try await workspace.readHouse().network?.asks == .no)
    #expect(
      await daemon.house?.changes.map(\.route) == [
        "POST /house/network/no", "POST /house/network", "POST /house/network",
        "POST /house/network/no", "POST /house/network/no",
      ])
  }

  /// A scene goes the way of a tap: once, with its end. What is changed of it is asked for by its own route.
  @Test func aSceneIsSavedSetNamedAndRemoved() async throws {
    let workspace = try await open()
    let saved = try await workspace.saveScene("Reading")
    #expect(saved.group.kind == .scene && saved.words == "Saved: Reading.")
    let answer = try await workspace.act(group: saved.group.id, on)
    #expect(answer.outcomes.map(\.result) == [.confirmed])
    let asked = try #require(await daemon.house?.acts.last)
    #expect(asked.group == saved.group.id && asked.part == nil)
    #expect(asked.until != nil && asked.tTap != nil)
    #expect(try await workspace.change(group: saved.group.id, ["name": .string("Evening")]) == nil)
    #expect(try await workspace.readHouse().groups.map(\.name) == ["Evening"])
    try await workspace.remove(group: saved.group.id)
    #expect(try await workspace.readHouse().groups.isEmpty)
    let id = saved.group.id
    #expect(
      await daemon.house?.changes.map(\.route)
        == ["POST /house/scenes", "PATCH /house/groups/\(id)", "DELETE /house/groups/\(id)"])
  }

  /// Two houses may each have a scene of one name, so the one that was chosen goes along.
  @Test func aSceneIsSavedForOneHouse() async throws {
    let workspace = try await open()
    let lake: DeviceId = "dev_01JZ0000000000000000000002"
    await daemon.turn {
      var lamp = $0.house!.view.parts.first { $0.kind == .light }!
      lamp.id = "prt_01JZ0000000000000000000002"
      lamp.home = lake
      $0.house!.view.parts.append(lamp)
    }
    let own = try await workspace.saveScene("Evening")
    let far = try await workspace.saveScene("Evening", in: lake)
    #expect(own.group.id != far.group.id)
    #expect(far.group.members.map(\.part) == ["prt_01JZ0000000000000000000002"])
    #expect(!own.group.members.map(\.part).contains("prt_01JZ0000000000000000000002"))
    #expect(
      await daemon.house?.changes.map { $0.body["home"] } == [nil, .string(lake)])
  }

  /// A tap goes with the time of the daemon and is asked for once. What the camera shows comes to who listens to this
  /// look, and with its end nothing follows.
  @Test func aLookAtACameraIsAskedForOnceAndEnds() async throws {
    let clock = HoldingClock()
    clock.holdsNext(Workspace.idleAfter)
    defer { clock.letGo() }
    let workspace = try await open(clock: clock)
    await daemon.houseChanged {
      $0.parts[0].look = HouseLookable(rev: 3, picture: true, sound: false)
    }
    let id = "look-of-this-test-1"
    try await eventually("the foreground stream answered") { workspace.house.lookScreen != nil }
    let screen = try #require(workspace.house.lookScreen)
    var frames = workspace.house.frames(of: id).makeAsyncIterator()
    let answer = try await workspace.look(lamp, rev: 3, view: "view", id: id)
    #expect(answer.id == id && answer.refused == nil)
    let asked = try #require(await daemon.house?.looks.first)
    #expect(asked.requestId == id && asked.partRev == 3 && asked.at > 0)
    #expect(asked.lookScreen == screen)
    await daemon.show(HouseFrame(look: "another", n: 1, picture: "AAAA"))
    await daemon.show(HouseFrame(look: id, n: 1, picture: "BBBB"))
    #expect(await frames.next()?.picture == "BBBB")
    try await workspace.keepLooking(id)
    await workspace.endLook(id)
    #expect(
      await daemon.house?.lookWords == ["POST /house/look/\(id)/open", "DELETE /house/look/\(id)"])
    await daemon.show(HouseFrame(look: id, n: 2, over: .closed))
    #expect(await frames.next()?.over == .closed)
    #expect(await frames.next() == nil)
    let old = try await workspace.look(lamp, rev: 2, view: "view", id: "look-of-this-test-2")
    #expect(old.refused == .conflict)
  }

  @Test func repeatingActiveOnOneSocketGrantsNoSecondScreen() async throws {
    let workspace = try await open(clock: StoppedClock())
    try await eventually("the foreground stream answered") { workspace.house.lookScreen != nil }
    let active = try #require(await daemon.presence.last)
    let frame = String(decoding: try JSONEncoder().encode(active), as: UTF8.self)
    let after = await daemon.log.last?.seq ?? 0
    let socket = try await workspace.engine.daemon.stream(epoch: 1, after: after)
    defer { socket.close() }
    _ = try await socket.receive()  // The greeting.
    try await socket.send(frame)
    let ping = try JSONDecoder().decode(
      StreamPing.self, from: Data(try await socket.receive().utf8))
    #expect(ping.lookScreen != nil)
    try await socket.send(frame)
    let marker = #"{"type":"ping","at":1}"#
    await daemon.pushRaw(marker)
    #expect(try await socket.receive() == marker)
    await workspace.close()
  }

  @Test func inputWhilePlaybackEndsStillBeginsANewScreen() async throws {
    let way = WakeSignal(daemon.transport)
    let device = try await Device(daemon, id: "dev_1", clock: StoppedClock(), way: way)
    let workspace = try await device.open()
    try await eventually("the foreground stream answered") { workspace.house.lookScreen != nil }
    let screen = try #require(workspace.house.lookScreen)
    let engine = workspace.engine
    var input: Task<Void, Never>?
    let frames = workspace.house.frames(of: "one-look") { reason in
      #expect(reason == nil)
      // Do not return from endLooks until the engine has taken the next input. Its wake runs
      // independently of the main actor, even though its house notification must wait here.
      let woke = DispatchSemaphore(value: 0)
      way.next.withLock { $0 = woke }
      input = Task.detached { await engine.set(presence: .active) }
      #expect(woke.wait(timeout: .now() + 5) == .success)
    }
    await workspace.left()
    await input?.value
    var reader = frames.makeAsyncIterator()
    #expect(await reader.next() == nil)
    try #require(await daemon.presence.map(\.presence) == [.active, .idle, .active])
    try await eventually("a new screen is granted") { workspace.house.lookScreen != nil }
    #expect(workspace.house.lookScreen != screen)
    await workspace.close()
  }

  @Test func aHeldPresenceCannotDelayPlaybackEndingOrFollowARetry() async throws {
    let workspace = try await open(clock: StoppedClock())
    try await eventually("the foreground stream answered") { workspace.house.lookScreen != nil }
    let screen = try #require(workspace.house.lookScreen)
    await daemon.turn { $0.holdsNextPresence = true }
    let away = Task { await workspace.left() }
    try await eventually("idle is on its way") { await daemon.waiting == 1 }
    var news = workspace.house.news.makeAsyncIterator()
    let back = Task { await workspace.touched() }
    #expect(await news.next() == .doubtful)
    var ended = false
    let frames = workspace.house.frames(of: "another-look", onLoss: { ended = true })
    let again = Task { await workspace.left() }
    try await eventually("playback stops before the write returns") { ended }
    #expect(await daemon.presence.map(\.presence) == [.active])
    await workspace.retry()
    try await eventually("the new stream starts idle") {
      await daemon.presence.last?.presence == .idle
    }
    await daemon.letGo()
    await away.value
    await back.value
    await again.value
    var reader = frames.makeAsyncIterator()
    #expect(await reader.next() == nil)
    #expect(workspace.house.lookScreen == nil)
    await workspace.touched()
    try await eventually("a new screen is granted") { workspace.house.lookScreen != nil }
    #expect(workspace.house.lookScreen != screen)
    #expect(await daemon.presence.map(\.presence) == [.active, .idle, .active])
    await workspace.close()
  }

  @Test func aNewLinkCannotResumeACameraFeed() async throws {
    let clock = HoldingClock()
    clock.holdsNext(Workspace.idleAfter)
    defer { clock.letGo() }
    let workspace = try await open(clock: clock)
    try await eventually("the foreground stream answered") { workspace.house.lookScreen != nil }
    let screen = try #require(workspace.house.lookScreen)
    let id = "one-look"
    var frames = workspace.house.frames(of: id).makeAsyncIterator()
    var news = workspace.house.news.makeAsyncIterator()
    await daemon.show(HouseFrame(look: id, n: 1, picture: "AAAA"))
    #expect(await frames.next()?.n == 1)
    await daemon.cut()
    #expect(await news.next() == .linked)
    try await eventually("the new stream answered") { workspace.house.lookScreen != nil }
    #expect(workspace.house.lookScreen != screen)
    await #expect(throws: HouseError.notSent) {
      _ = try await workspace.look(lamp, rev: 3, view: "view", id: id, screen: screen)
    }
    #expect(await daemon.house?.looks.isEmpty == true)
    await daemon.show(HouseFrame(look: id, n: 2, picture: "BBBB"))
    #expect(await frames.next() == nil)
  }

  /// "Unlock" asks for the face with its own words, and what is signed is this act, of this moment, for this door.
  @Test func anUnlockIsSignedAndSentAtOnce() async throws {
    let door = lamp
    let locked = HouseState(ability: .lock, value: .string("locked"), at: 0, source: .told)
    await daemon.turn {
      $0.house = FakeHouse(home())
      $0.houseChanged { view in
        (view.parts[0].name, view.parts[0].kind, view.parts[0].class) = (
          "Front door", .lock, .guarded
        )
        (view.parts[0].abilities, view.parts[0].state) = ([.lock], [locked])
      }
    }
    let device = try await Device(daemon, id: "dev_01JZ0000000000000000000001")
    let workspace = try await device.open()
    let unlocked = HouseSetting(ability: .lock, value: .string("unlocked"))
    var signed = 0
    // Without a signature the server moves nothing.
    #expect(try await workspace.act(door, unlocked).outcomes.map(\.result) == [.refused])
    let answer = try await workspace.open(
      door, named: "Front door", unlocked, reason: "Unlock Front door", card: "crd_1"
    ) { signed += 1 }
    #expect(answer.outcomes.map(\.result) == [.confirmed] && signed == 1)
    #expect(device.vault.state.withLock { $0.prompts } == ["Unlock Front door"])
    let body = try #require(await daemon.house?.opened.first)
    #expect(body.part == door && body.name == "Front door" && body.ability == "lock")
    #expect(body.value == .string("unlocked") && body.at > 0)
    #expect(await daemon.house?.openedOn == ["crd_1"])
    #expect(try await workspace.readHouse().parts[0].state[0].value == .string("unlocked"))

    // With no way to the server nobody is asked for a face.
    await daemon.turn {
      $0.unreachable = .hostSilent
      $0.cut()
    }
    try await eventually("the link is gone") { !workspace.link.isLive }
    await #expect(throws: HouseError.notSent) {
      try await workspace.open(door, named: "Front door", unlocked, reason: "Unlock Front door")
    }
    #expect(device.vault.state.withLock { $0.prompts.count } == 1)
    #expect(await daemon.house?.opened.count == 1)
  }

  @Test func aChangeAndANewLinkAreSaid() async throws {
    let workspace = try await open()
    var news = workspace.house.news.makeAsyncIterator()
    await daemon.houseChanged { $0.parts[0].name = "Small lamp" }
    #expect(await news.next() == .changed)
    await daemon.cut()
    #expect(await news.next() == .linked)
  }

  /// A line can be dead without having said so. Who comes back to the app gets the house read again.
  @Test func whoComesBackIsNotShownAnOldHouse() async throws {
    let workspace = try await open()
    var news = workspace.house.news.makeAsyncIterator()
    await workspace.left()
    await workspace.touched()
    #expect(await news.next() == .doubtful)
    // The daemon pings every 15 seconds, so nothing is asked for on a line that lives.
    #expect(SyncEngine.lateLimit > .seconds(15) && SyncEngine.lateLimit < SyncEngine.quietLimit)
  }

  @Test func anAnswerThatIsLostSwitchesNothingTwice() async throws {
    let workspace = try await open()
    await daemon.turn { $0.lostRoutes = ["/house/act": 1] }
    let answer = try await workspace.act(lamp, on)
    #expect(answer.outcomes.map(\.result) == [.confirmed])
    #expect(await daemon.house?.acts.count == 1)
  }

  /// The same three seconds hold for "Undo" on a card. What left and was not answered is not called "not sent".
  @Test func whatACardMovesHasTheTimeOfATap() async throws {
    let workspace = try await open()
    let undo = Mutation(
      kind: .answer, route: "POST /house/act",
      body: ["part": .string(lamp), "ability": .string("power"), "value": .string("on")])
    // Each of them, for as long as it asks: a quick machine asks more than a thousand times.
    await daemon.turn { $0.lostRoutes = ["/house/act": .max] }
    let start = ContinuousClock.now
    await #expect(throws: HouseError.noWord) { try await workspace.atHome(undo) }
    #expect(ContinuousClock.now - start < .seconds(10))
    #expect(await daemon.house?.acts.count == 1)
    await daemon.turn {
      ($0.lostRoutes, $0.unreachable) = ([:], .hostSilent)
      $0.cut()
    }
    try await eventually("the link is gone") {
      !workspace.link.isLive && workspace.link != .connecting
    }
    await #expect(throws: HouseError.notSent) { try await workspace.atHome(undo) }
  }

  /// The house of the tests says what the one of the server says, word for word but for the times.
  @Test(arguments: ["locked", "jammed", "silent"])
  func theFakeHouseIsNoKinder(name: String) async throws {
    let story = try Story.named(name)
    let door = story.view.parts[0].id
    await daemon.turn {
      var house = FakeHouse(story.view)
      if name == "jammed" { house.jams = [door] }
      if name == "silent" { (house.stays, house.patience) = ([door], .milliseconds(200)) }
      $0.house = house
    }
    let workspace = try await Device(daemon, id: "dev_01JZ0000000000000000000001").open()
    var news = workspace.house.news.makeAsyncIterator()
    var heard: [Heard] = [Heard(story.view.parts[0])]
    let wanted = story.words.compactMap(\.now).reduce(into: heard) { all, now in
      for part in now.parts where Heard(part) != all.last { all.append(Heard(part)) }
    }
    let answer = try await workspace.act(
      door, HouseSetting(ability: .lock, value: .string("locked")))
    var told = try #require(story.words.compactMap(\.answer).first)
    told.outcomes[0].at = answer.outcomes[0].at
    #expect(answer == told)
    let isRead = story.words.contains { $0.read != nil }
    while heard.count < wanted.count - (isRead ? 1 : 0) {
      guard let next = await news.next() else { throw CancellationError() }
      guard case .now(let now, _) = next else { continue }
      heard += now.parts.map(Heard.init)
    }
    if isRead {
      let read = try await workspace.check(door)
      heard.append(Heard(read.part))
    }
    #expect(heard == wanted)
  }

  /// Each act has the time of its tap and the last moment at which it may be done, by the clock of the server. The clock
  /// of the phone has no part in it: here it runs 40 seconds late, and is put back by 10 more between two taps.
  @Test func theTimesOfATapAreThoseOfTheServer() async throws {
    let phone = Mutex(-40.0)
    await daemon.turn { $0.house = FakeHouse(home()) }
    let device = try await Device(
      daemon, id: "dev_01JZ0000000000000000000001",
      now: { Date(timeIntervalSinceNow: phone.withLock { $0 }) })
    let before = Date().millis
    let workspace = try await device.open()
    _ = try await workspace.act(lamp, on)
    _ = try await workspace.act(lamp, HouseSetting(ability: .power, value: .string("off")))
    phone.withLock { $0 = -50 }
    // The app starts anew as well, and remembers no tap.
    let again = try await device.relaunched().open()
    _ = try await again.act(lamp, on)
    let after = Date().millis
    let acts = try #require(await daemon.house?.acts)
    let taps = try acts.map { try #require($0.tTap) }
    #expect(taps.count == 3)
    #expect(zip(taps, taps.dropFirst()).allSatisfy { $0 < $1 }, "\(taps)")
    #expect(taps.allSatisfy { (before - 1000...after).contains($0) }, "\(taps) in \(before)")
    #expect(acts.map(\.until) == taps.map { $0 + 5000 })
  }

  /// A request was held up on its way for longer than anybody waited. It does nothing any more.
  @Test func whatArrivesTooLateIsNotDone() async throws {
    let ahead = Mutex(0.0)
    let daemon = FakeDaemon(now: { Date(timeIntervalSinceNow: ahead.withLock { $0 }) })
    await daemon.turn { $0.house = FakeHouse(home()) }
    let workspace = try await Device(daemon, id: "dev_01JZ0000000000000000000001").open()
    await daemon.turn { $0.house?.holdsActs = true }
    let undo = Mutation(
      kind: .answer, route: "POST /house/act",
      body: ["part": .string(lamp), "ability": .string("power"), "value": .string("on")])
    let act = Task { try await workspace.act(lamp, on) }
    let answer = Task { try await workspace.atHome(undo) }
    try await eventually("on its way") { await daemon.house?.waiting == 2 }
    ahead.withLock { $0 = 6 }
    await daemon.turn { $0.house?.holdsActs = false }
    await #expect(throws: HouseError.refused(.houseTooLate)) { try await act.value }
    await #expect(throws: HouseError.refused(.houseTooLate)) { try await answer.value }
    #expect(await daemon.house?.acts.isEmpty == true)
  }

  @Test func withNoWayToTheServerNothingLeaves() async throws {
    let workspace = try await open()
    await daemon.turn {
      $0.unreachable = .hostSilent
      $0.cut()
    }
    try await eventually("the link is gone") {
      !workspace.link.isLive && workspace.link != .connecting
    }
    await #expect(throws: HouseError.notSent) { try await workspace.act(lamp, on) }
    await daemon.turn { $0.unreachable = nil }
    await workspace.retry()
    try await eventually("live") { workspace.link.isLive }
    // Nothing waited for the way to come back.
    #expect(await daemon.house?.acts.isEmpty == true)
  }

  @Test func aNoOfTheServerKeepsItsReason() async throws {
    let workspace = try await open()
    await daemon.turn { $0.house?.silent = [lamp] }
    await #expect(throws: HouseError.refused(.houseNoAnswer)) { try await workspace.check(lamp) }
  }

  /// The adding was under way when the link went. The next question does not leave, but the adding did: nobody may call
  /// that "not sent". The same question tells later how it ended, and nothing is added twice.
  @Test func anAddingThatIsUnderWayIsNeverNotSent() async throws {
    let (code, op, clock) = ("34970112332", UUID(), HoldingClock())
    var plug = home().parts[0]
    (plug.id, plug.name) = ("prt_01JZ0000000000000000000002", "Plug")
    await daemon.turn { [plug] in
      $0.house = FakeHouse(home())
      $0.house?.codes = [code: plug]
      $0.house?.stillPairing = 1
    }
    let device = try await Device(daemon, id: "dev_01JZ0000000000000000000001", clock: clock)
    let workspace = try await device.open()
    clock.holdsNext(.seconds(2))
    let adding = Task { try await workspace.pair(candidate: nil, code: code, as: op) }
    try await eventually("it is under way") { clock.isHolding }
    await daemon.turn {
      $0.unreachable = .hostSilent
      $0.cut()
    }
    try await eventually("the link is gone") {
      !workspace.link.isLive && workspace.link != .connecting
    }
    clock.letGo()
    await #expect(throws: HouseError.noWord) { try await adding.value }

    await daemon.turn { $0.unreachable = nil }
    await workspace.retry()
    try await eventually("live") { workspace.link.isLive }
    #expect(try await workspace.pair(candidate: nil, code: code, as: op).state == .added)
    #expect(await daemon.house?.pairs.count == 1)
    #expect(try await workspace.readHouse().parts.map(\.name) == ["Big lamp", "Plug"])
  }
}

import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuVerify

@testable import XinuSync

private let free = LinkRelay(kind: .free, url: "https://free.example/")
private let own = LinkRelay(kind: .own, url: "https://own.example/")

/// Two relays in front of one fake daemon. A relay can be dead, and each request is noted with the one that it took.
private final class FakeLine: RelayedTransport {
  final class Net: Sendable {
    let dead = Mutex<Set<LinkRelay.Kind>>([])
    let log = Mutex<[String]>([])
    let plans = Mutex<[LinkPlan]>([])
    let rests = Mutex(0)
    let wakes = Mutex(0)
    func kill(_ kinds: Set<LinkRelay.Kind>) { dead.withLock { $0 = kinds } }
    /// "own PUT /v1/link/choice"
    func took(_ line: String) -> Bool { log.withLock { $0.contains(line) } }
  }

  let net: Net
  private let base: any Transport
  private let isApart: Bool
  private let plan: Mutex<LinkPlan>
  private let ways = Mutex<[AsyncStream<LinkWay>.Continuation]>([])

  init(_ base: any Transport, _ net: Net, _ plan: LinkPlan, isApart: Bool = false) {
    self.base = base
    self.net = net
    self.isApart = isApart
    self.plan = Mutex(plan)
  }

  private var relay: LinkRelay? {
    let dead = net.dead.withLock { $0 }
    return plan.withLock { $0.ways }.first { !dead.contains($0.kind) }
  }
  func pinDaemon(_ publicKey: String) {}
  var way: LinkWay {
    switch relay?.kind {
    case .own: .own
    case .free: .free
    default: .none
    }
  }
  var wayChanges: AsyncStream<LinkWay> {
    let (stream, one) = AsyncStream.makeStream(of: LinkWay.self)
    one.yield(way)
    ways.withLock { $0.append(one) }
    return stream
  }
  func follow(_ new: LinkPlan) {
    plan.withLock { $0 = new }
    net.plans.withLock { $0.append(new) }
    let way = way
    for one in ways.withLock({ $0 }) { one.yield(way) }
  }
  func apart(_ plan: LinkPlan) -> any Transport { FakeLine(base, net, plan, isApart: true) }

  var path: PathState { .open }
  var pathChanges: AsyncStream<PathState> { base.pathChanges }
  func woke() { net.wakes.withLock { $0 += 1 } }
  func rested() { net.rests.withLock { $0 += 1 } }

  private func take(_ request: WireRequest) async throws {
    guard let relay else {
      // Beside the line nobody says at once that a relay is dead.
      if isApart { try await Task.sleep(for: .seconds(60)) }
      throw TransportError.unreachable
    }
    net.log.withLock {
      $0.append("\(isApart ? "" : "line ")\(relay.kind.rawValue) \(request.method) \(request.path)")
    }
  }
  func send(_ request: WireRequest) async throws -> WireAnswer {
    try await take(request)
    return try await base.send(request)
  }
  func open(_ request: WireRequest) async throws -> any Socket {
    try await take(request)
    return try await base.open(request)
  }
}

private func link(
  _ choice: LinkChoice = .auto, rev: Int = 3, relays: [LinkRelay] = [free, own],
  freeOn: Bool = true,
  ownOn: Bool = true, spent: Bool = false
) -> LinkView {
  LinkView(
    choice: choice, rev: rev, relays: relays, freeOn: freeOn, ownOn: ownOn, spent: spent,
    spend: LinkSpend(
      month: "2026-12", bytes: spent ? 21_000_000_000 : 1_000_000_000, limit: 20_000_000_000,
      most: 40_000_000_000, cents: 95, moreCents: 50))
}

extension Workspace {
  fileprivate func setRelay(_ url: String?, billDay: Int? = nil) async throws {
    let body = OwnerLinkRelay(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", url: url, billDay: billDay)
    try await submit(.linkRelay(body), reason: "Use your own relay")
  }
}

@MainActor @Suite("link.switch") struct ConnectionTests {
  let daemon = FakeDaemon()
  private let net = FakeLine.Net()
  private let host = LinkKeys.publicKey(of: LinkKeys.newSecret())!

  private func line() -> FakeLine {
    FakeLine(daemon.transport, net, LinkPlan(relays: [free]))
  }

  private func device(
    _ id: DeviceId = "dev_1", locks: LockRules = .phone, notices: NoticeWay = .push
  ) async throws -> Device {
    try await Device(
      daemon, id: id, clock: ContinuousClock(),
      place: .link(LinkPlace(id: host, relays: [free])), way: line(), locks: locks, notices: notices
    )
  }

  @Test("the relays and the choice come from the daemon, and are here at the next start")
  func learnsAndKeeps() async throws {
    await daemon.set(link: link(.own))
    let device = try await device()
    let workspace = try await device.open()
    try await eventually("it knows") { workspace.connection.view == link(.own) }
    #expect(net.plans.withLock { $0.last } == LinkPlan(choice: .own, relays: [free, own]))
    try await eventually("the way in use") { workspace.connection.way == .own }
    try await eventually("kept") { try device.identities.identity()?.link == link(.own) }
    #expect(
      try device.identities.identity()?.place == .link(LinkPlace(id: host, relays: [free, own])))
    await workspace.close()
    net.plans.withLock { $0 = [] }
    // Nobody answers, and it still dials what the owner chose.
    await daemon.turn { $0.unreachable = .hostSilent }
    let again = device.relaunched(way: line())
    await again.client.start()
    guard case .open(let later) = again.client.phase else { throw CancellationError() }
    #expect(later.connection.view?.choice == .own)
    #expect(net.plans.withLock { $0 } == [LinkPlan(choice: .own, relays: [free, own])])
    await later.close()
  }

  @Test("link.switch: the owner's choice holds for the question to an earlier Mac as well")
  func earlierMac() async throws {
    let place = HostPlace.link(
      LinkPlace(id: LinkKeys.publicKey(of: LinkKeys.newSecret())!, relays: [free, own]))
    let (secret, then) = (LinkKeys.newSecret(), FakeLine.Net())
    let earlier = FakeLine(daemon.transport, then, LinkPlan(relays: [free]))
    let present = line()
    // As `AppWays` does it: without its secret there is no way to that Mac.
    let device = try await Device(
      daemon, id: "dev_1", clock: ContinuousClock(),
      place: .link(LinkPlace(id: host, relays: [free])),
      ways: { asked, key in asked != place ? present : key == secret ? earlier : nil })
    var identity = try #require(try device.identities.identity())
    var before = identity
    before.link = link(.own)
    before.place = place
    let since = Millis(Date().timeIntervalSince1970 * 1000)
    identity.earlier = EarlierPairing(before, linkSecret: secret, since: since)
    try device.identities.save(.paired(identity))
    let workspace = try await device.open()
    #expect(workspace.earlier != nil)
    #expect(then.plans.withLock { $0 } == [LinkPlan(choice: .own, relays: [free, own])])
    #expect(!net.plans.withLock { $0 }.contains(LinkPlan(choice: .own, relays: [free, own])))
    await workspace.close()

    identity.earlier = EarlierPairing(before, linkSecret: nil, since: since)
    try device.identities.save(.paired(identity))
    let without = try await device.relaunched().open()
    #expect(without.earlier == nil, "nobody asks where there is no way")
    await without.close()
  }

  @Test("link.changed: a choice on one device is the other's within a moment")
  func reachesTheOthers() async throws {
    await daemon.set(link: link())
    let phone = try await device().open()
    let mac = try await device("dev_2").open()
    try await eventually("both know") { mac.connection.view != nil && phone.connection.view != nil }
    try await phone.connection.choose(.own)
    #expect(phone.connection.view?.choice == .own && phone.connection.trying == nil)
    try await eventually("the other follows") { mac.connection.view?.choice == .own }
    // The greeting and the choice took the new way, beside the line that stays open.
    #expect(net.took("own POST /v1/hello") && net.took("own PUT /v1/link/choice"))
    #expect(phone.link.isLive && mac.link.isLive)
    await phone.close()
    await mac.close()
  }

  @Test("a relay that does not answer within five seconds changes nothing")
  func deadRelay() async throws {
    await daemon.set(link: link())
    let workspace = try await device().open()
    try await eventually("it knows") { workspace.connection.view != nil }
    net.kill([.own])
    let start = ContinuousClock.now
    await #expect(throws: Connection.Failure.noAnswer(.own)) {
      try await workspace.connection.choose(.own)
    }
    #expect(start.duration(to: .now) < .seconds(9))
    #expect(workspace.connection.view == link() && workspace.connection.trying == nil)
    #expect(workspace.link.isLive)
    #expect(await daemon.link == link())
    await workspace.close()
  }

  @Test("what the daemon refuses is said, and a choice of somebody else a moment ago is shown")
  func refusals() async throws {
    await daemon.set(link: link(ownOn: false))
    let workspace = try await device().open()
    try await eventually("it knows") { workspace.connection.view != nil }
    await #expect(throws: Connection.Failure.self) { try await workspace.connection.choose(.own) }
    #expect(workspace.connection.view?.choice == .auto)
    // The other device was quicker, and its event was lost.
    await daemon.quietly(link: link(.free, rev: 9))
    await #expect(throws: Connection.Failure.changedMeanwhile) {
      try await workspace.connection.choose(.own)
    }
    #expect(workspace.connection.view == link(.free, rev: 9))
    await workspace.close()
  }

  @Test("R-363: when only ours may carry and its month is used up, the free relay takes the answer")
  func spent() async throws {
    await daemon.set(link: link(.own))
    let device = try await device()
    let workspace = try await device.open()
    try await eventually("it knows") { workspace.connection.view != nil }
    await daemon.quietly(link: link(.own, rev: 4, spent: true))
    await workspace.connection.read()
    net.kill([.own])
    await daemon.cut()
    try await eventually("no way") { !workspace.link.isLive }
    try await workspace.connection.allowMore()
    #expect(net.took("free POST /v1/link/more"))
    #expect(workspace.connection.view?.spend?.limit == 30_000_000_000)
    #expect(workspace.connection.view?.spent == false)
    #expect(!workspace.link.isLive, "nothing else goes over it")
    try await workspace.connection.choose(.free)
    try await eventually("the free relay carries everything now") { workspace.link.isLive }
    #expect(net.took("free PUT /v1/link/choice"))
    await workspace.close()
  }

  @Test("link.only: with the chosen relay gone, Automatic goes out over the other one")
  func backToAutomatic() async throws {
    await daemon.set(link: link(.own))
    let workspace = try await device().open()
    try await eventually("it knows") { workspace.connection.view != nil }
    net.kill([.own])
    await daemon.cut()
    try await eventually("no way") { !workspace.link.isLive }
    try await workspace.connection.choose(.auto)
    #expect(net.took("free PUT /v1/link/choice"))
    #expect(workspace.connection.view?.choice == .auto)
    try await eventually("the free relay carries everything now") { workspace.link.isLive }
    await workspace.close()
  }

  /// This phone is away from home, its one way is gone, and it did not hear what was changed at the Mac.
  private func cutOff(_ now: LinkView) async throws -> Workspace {
    await daemon.set(link: link(.own))
    let workspace = try await device().open()
    try await eventually("it knows") { workspace.connection.view != nil }
    net.kill([.own])
    await daemon.cut()
    try await eventually("no way") { !workspace.link.isLive }
    await daemon.quietly(link: now)
    return workspace
  }

  @Test("link.cut_off: a choice refused as outdated brings what holds, over the way that answered")
  func outdated() async throws {
    let workspace = try await cutOff(link(.free, rev: 9))
    await #expect(throws: Connection.Failure.changedMeanwhile) {
      try await workspace.connection.choose(.auto)
    }
    #expect(workspace.connection.view == link(.free, rev: 9))
    try await eventually("and it is followed") { workspace.link.isLive }
    await workspace.close()
  }

  @Test("link.cut_off: when the dead relay is still the choice, the next tap counts")
  func outdatedTwice() async throws {
    let workspace = try await cutOff(link(.own, rev: 9))
    await #expect(throws: Connection.Failure.changedMeanwhile) {
      try await workspace.connection.choose(.auto)
    }
    #expect(!workspace.link.isLive)
    try await workspace.connection.choose(.auto)
    #expect(workspace.connection.view?.choice == .auto)
    try await eventually("live") { workspace.link.isLive }
    await workspace.close()
  }

  @Test("link.cut_off: 10 GB more are never asked for twice by one tap")
  func outdatedMore() async throws {
    let workspace = try await cutOff(link(.own, rev: 9, spent: true))
    await #expect(throws: Connection.Failure.changedMeanwhile) {
      try await workspace.connection.allowMore()
    }
    #expect(await daemon.link == link(.own, rev: 9, spent: true))
    #expect(workspace.connection.view?.rev == 9)
    try await workspace.connection.allowMore()
    #expect(workspace.connection.view?.spend?.limit == 30_000_000_000)
    await workspace.close()
  }

  @Test(
    "link.cut_off: over the other way an older daemon is spared what it does not know, until it is updated"
  )
  func anOlderDaemon() async throws {
    await daemon.turn { $0.range = ProtocolRange(min: 1, max: 1) }
    let workspace = try await cutOff(link(.own))
    await workspace.engine.know([Addition(route: "PUT /link/choice", at: ["rev"], since: 2)])
    func sent() async throws -> String {
      let seen = await daemon.seen
      let last = try #require(seen.last { $0.path == "/link/choice" })
      return String(decoding: last.body, as: UTF8.self)
    }
    // Without `rev` this one refuses it, which is of no matter here.
    try? await workspace.connection.choose(.auto)
    #expect(try await !sent().contains("rev"))
    await daemon.turn { $0.range = ProtocolRange(min: 1, max: 2) }
    try await workspace.connection.choose(.auto)
    #expect(try await sent().contains("rev"))
    #expect(workspace.connection.view?.choice == .auto)
    await workspace.close()
  }

  @Test("what the daemon says while an answer is on its way counts, also before the first answer")
  func eventBeforeTheAnswer() async throws {
    await daemon.quietly(link: link())
    await daemon.turn { $0.holdsAnswer = "/link" }
    let workspace = try await device().open()
    try await eventually("asked") { await daemon.seen.contains { $0.path == "/link" } }
    #expect(workspace.connection.view == nil)
    await daemon.set(link: link(.own, rev: 9))
    try await eventually("heard") { workspace.connection.view == link(.own, rev: 9) }
    // What it had answered before that is an old word by now.
    await daemon.letGo()
    try await eventually("asked again") {
      await daemon.seen.count { $0.path == "/link" } == 2
    }
    try await Task.sleep(for: .milliseconds(100))
    #expect(workspace.connection.view == link(.own, rev: 9))
    await workspace.close()
  }

  @Test("a first answer that is lost is asked for once more")
  func lostAnswer() async throws {
    await daemon.quietly(link: link(.own))
    await daemon.turn { $0.lostRoutes = ["/link": 1] }
    let workspace = try await device().open()
    try await eventually("it knows") { workspace.connection.view == link(.own) }
    await workspace.close()
  }

  @Test("a new relay needs the approval key, and the choice goes back to automatic")
  func ownRelay() async throws {
    await daemon.set(link: link(.free, relays: [free]))
    let workspace = try await device().open()
    try await eventually("it knows") { workspace.connection.view != nil }
    #expect(await !workspace.connection.leads(over: .own))
    #expect(workspace.connection.hostKey == host)
    try await workspace.setRelay(own.url, billDay: 12)
    try await eventually("it is known here") { workspace.connection.view?.relays == [free, own] }
    #expect(workspace.connection.view?.choice == .auto && workspace.connection.view?.billDay == 12)
    #expect(await workspace.connection.leads(over: .own))
    try await workspace.setRelay(nil)
    try await eventually("it is gone") { workspace.connection.view?.relays == [free] }
    await workspace.close()
  }

  @Test("a daemon without relays is as before")
  func olderDaemon() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await workspace.connection.read()
    #expect(workspace.connection.view == nil && workspace.connection.way == nil)
    await #expect(throws: Connection.Failure.notLive) {
      try await workspace.connection.choose(.free)
    }
    await workspace.close()
  }

  /// The choice goes over a way of its own, so its answer still comes when the line is closed already.
  @Test(
    "a choice that is answered behind the cover of a held app starts no sync",
    arguments: [false, true])
  func answeredWhileHeld(isLost: Bool) async throws {
    await daemon.set(link: link())
    let device = try await device()
    let client = device.client
    let workspace = try await device.open()
    try await eventually("it knows") {
      workspace.connection.view != nil && workspace.link.isLive
    }
    await daemon.turn {
      $0.holdsAnswer = "/link/choice"
      if isLost { $0.lostRoutes = ["/link/choice": 1] }
    }
    let choosing = Task { try await workspace.connection.choose(.own) }
    try await eventually("the Mac has it") { await daemon.waiting == 1 }

    workspace.line(isOn: true)
    device.session.set(opens: false)
    await client.take(.locked)
    #expect(client.isHeld)
    #expect(await !workspace.engine.isLive)
    func greetings() -> Int {
      net.log.withLock { $0.count { $0.hasPrefix("line ") && $0.hasSuffix(" POST /v1/hello") } }
    }
    let before = greetings()

    await daemon.letGo()
    if isLost {
      await #expect(throws: Connection.Failure.notLive) { try await choosing.value }
    } else {
      try await choosing.value
    }
    #expect(workspace.connection.view?.choice == .own)
    // A sync that had begun again would have greeted the Mac by then.
    try await Task.sleep(for: .milliseconds(100))
    #expect(client.isHeld)
    #expect(await !workspace.engine.isLive, "the sync stands still")
    #expect(greetings() == before, "nobody has turned to the Mac over the line")

    device.session.set(opens: true)
    await client.unlock()
    #expect(!client.isHeld)
    try await eventually("the owner is back, and so is the line") { workspace.link.isLive }
    await workspace.close()
  }

  /// The tap comes right before the lock, or a button that was touched then is only heard now.
  @Test(
    "Try again starts no sync behind the cover of a held app", arguments: [false, true])
  func triedAgainWhileHeld(isBefore: Bool) async throws {
    await daemon.set(link: link())
    let device = try await device()
    let client = device.client
    let workspace = try await device.open()
    try await eventually("it is live") { workspace.link.isLive }
    workspace.line(isOn: true)
    device.session.set(opens: false)

    let before: Task<Void, Never>? = isBefore ? Task { await workspace.retry() } : nil
    await client.take(.locked)
    await before?.value
    #expect(client.isHeld)
    func greetings() -> Int {
      net.log.withLock { $0.count { $0.hasPrefix("line ") && $0.hasSuffix(" POST /v1/hello") } }
    }
    let known = greetings()
    if !isBefore { await workspace.retry() }
    // A sync that had begun again would have greeted the Mac by then.
    try await Task.sleep(for: .milliseconds(100))
    #expect(await !workspace.engine.isLive, "the sync stands still")
    #expect(greetings() == known, "nobody has turned to the Mac over the line")

    device.session.set(opens: true)
    await client.unlock()
    #expect(!client.isHeld)
    try await eventually("the owner is back, and so is the line") { workspace.link.isLive }
    await workspace.close()
  }

  @Test("an app that is put away lets its line rest")
  func rests() async throws {
    let workspace = try await device().open()
    await workspace.pauseSync()
    #expect(net.rests.withLock { $0 } == 1)
    await workspace.close()
  }

  /// A Mac app stays in front for days (rule 30 of L35).
  @Test("a line that nobody looks at rests, and wakes with the owner")
  func restsWithTheOwner() async throws {
    let workspace = try await device().open()
    #expect(net.wakes.withLock { $0 } == 1 && net.rests.withLock { $0 } == 0)
    await workspace.left()
    #expect(net.rests.withLock { $0 } == 1)
    #expect(workspace.link.isLive, "it stays open")
    await workspace.touched()
    #expect(net.wakes.withLock { $0 } == 2)
    await workspace.close()
  }

  @Test("the line of the notices of a locked Mac is asked by nobody")
  func aLockedMacRests() async throws {
    let locks = LockRules(idle: nil, onSleep: true, trustsDevice: true)
    let device = try await device(locks: locks, notices: .line)
    _ = try await device.open()
    await device.client.take(.locked)
    #expect(device.client.isLocked)
    try await eventually("the notices come all the same") {
      await daemon.tell(NoticeBadge(badge: 3))
      return device.notifier.state.withLock { $0.badge } == 3
    }
    #expect(net.wakes.withLock { $0 } == 1, "the open app, and nobody since")
    await device.client.quit()
  }
}

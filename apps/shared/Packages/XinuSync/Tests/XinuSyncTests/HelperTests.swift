import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuVerify

@testable import XinuSync

/// The end of the line at the host. It greets as the daemon does, and then says what a test wants.
private final class HostEnd: Sendable {
  private struct State {
    var sockets: [HelperSocket] = []
    var heard: [JSONObject] = []
    var isMute = false
    var isGone = false
  }
  private let state = Mutex(State())

  var opened: Int { state.withLock { $0.sockets.count } }
  var heard: [JSONObject] { state.withLock { $0.heard } }
  var isMute: Bool {
    get { state.withLock { $0.isMute } }
    set { state.withLock { $0.isMute = newValue } }
  }
  /// The next lines cannot be opened.
  var isGone: Bool {
    get { state.withLock { $0.isGone } }
    set { state.withLock { $0.isGone = newValue } }
  }
  func heard(_ method: String) -> [JSONObject] {
    heard.filter { $0["method"] == .string(method) }
  }
  func answer(to id: JSONValue) -> JSONObject? {
    heard.last { $0["id"] == id && $0["method"] == nil }
  }

  func add(_ socket: HelperSocket) { state.withLock { $0.sockets.append(socket) } }
  func end(_ error: any Error) { state.withLock { $0.sockets.last }?.end(error) }

  func say(_ fields: JSONObject) {
    var message = fields
    message["jsonrpc"] = .string("2.0")
    guard let data = try? JSONEncoder().encode(message) else { return }
    state.withLock { $0.sockets.last }?.push(String(decoding: data, as: UTF8.self))
  }

  func hears(_ text: String) {
    guard let message = try? JSONDecoder().decode(JSONObject.self, from: Data(text.utf8)) else {
      return
    }
    let answers = state.withLock { state in
      state.heard.append(message)
      return !state.isMute
    }
    guard answers, message["method"] != nil, let id = message["id"] else { return }
    let hello: JSONObject = [
      "epoch": .integer(1), "approved": .object([:]), "approvers": .array([]),
    ]
    let isHello = message["method"] == .string("node.hello")
    say(["id": id, "result": .object(isHello ? hello : ["ok": .bool(true)])])
  }
}

/// The greeting goes to the fake daemon, which checks the signature and gives its own. The rest goes to the test.
private final class HelperSocket: Socket {
  private let inner: any Socket
  private let host: HostEnd
  private let isGreeted = Mutex((read: false, sent: false))
  private let stream: AsyncThrowingStream<String, any Error>
  private let one: AsyncThrowingStream<String, any Error>.Continuation

  init(_ inner: any Socket, _ host: HostEnd) {
    (self.inner, self.host) = (inner, host)
    (stream, one) = AsyncThrowingStream.makeStream()
  }
  func header(_ name: String) -> String? { inner.header(name) }
  func push(_ text: String) { one.yield(text) }
  func end(_ error: any Error) { one.finish(throwing: error) }
  func send(_ text: String) async throws {
    let isFirst = isGreeted.withLock { state in
      defer { state.sent = true }
      return !state.sent
    }
    if isFirst { return try await inner.send(text) }
    host.hears(text)
  }
  func receive() async throws -> String {
    let isFirst = isGreeted.withLock { state in
      defer { state.read = true }
      return !state.read
    }
    if isFirst { return try await inner.receive() }
    // As the real one, it does not notice that its caller was cancelled.
    return try await Task { [stream] in
      for try await text in stream { return text }
      throw TransportError.hostSilent
    }.value
  }
  func close() {
    one.finish()
    inner.close()
  }
}

private struct HelperWay: Transport {
  let inner: any Transport
  let host: HostEnd
  var path: PathState { .open }
  var pathChanges: AsyncStream<PathState> { AsyncStream { $0.finish() } }
  func send(_ request: WireRequest) async throws -> WireAnswer { try await inner.send(request) }
  func open(_ request: WireRequest) async throws -> any Socket {
    guard !host.isGone else { throw TransportError.hostSilent }
    #expect(request.path == "/v1/node")
    let socket = HelperSocket(try await inner.open(request), host)
    host.add(socket)
    return socket
  }
}

/// What the Mac does. It notes all that it is asked, in order.
private actor Work: HelperWork {
  private(set) var said: [String] = []
  private(set) var line: HelperLine?
  private(set) var ends = 0
  private(set) var hasForgotten = false
  func began(_ line: HelperLine) { self.line = line }
  func answer(_ method: HelperMethod, _ params: JSONValue) -> Result<JSONValue, HelperRefusal> {
    said.append(method.rawValue)
    return method == .nodeHouseStop
      ? .success(.object(["ok": .bool(true)])) : .failure(.init(.unsupported, "not here"))
  }
  func hears(_ method: HelperMethod, _ params: JSONValue) {
    guard case .object(let fields) = params, case .string(let line)? = fields["line"] else {
      return
    }
    said.append(line)
  }
  func network() -> NetworkSeen { NetworkSeen() }
  func ended() {
    line = nil
    ends += 1
  }
  func forget() { hasForgotten = true }
}

/// Shorten reconnect waits without shortening the lifetime of a code or a heartbeat.
private struct HelperClock: Clock {
  private let quick = QuickClock()
  var now: ContinuousClock.Instant { quick.now }
  var minimumResolution: Duration { quick.minimumResolution }
  func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
    let time = now.duration(to: deadline)
    let isPulse = time <= HelperLine.pulse && time > HelperLine.pulse - .seconds(1)
    guard time > .seconds(100) || isPulse else {
      return try await quick.sleep(until: deadline, tolerance: tolerance)
    }
    try await Task.sleep(until: deadline, clock: .continuous)
  }
}

@MainActor private struct HelperBench {
  let host: FakeDaemon
  let end = HostEnd()
  let work = Work()
  let vault = SoftwareVault(biometry: .touchID)
  let identities = MemoryIdentityStore()
  let places = Places()
  let mac: HelperMac

  init(_ host: FakeDaemon, clock: any Clock<Duration> = HelperClock()) {
    self.host = host
    let (end, places) = (end, places)
    mac = HelperMac(
      name: "Lake Mac", version: "1.0.0", identities: identities, vault: vault,
      transport: { _, _ in HelperWay(inner: host.transport, host: end) },
      place: { try places.open($0) }, work: work, clock: clock)
  }

  func code() async throws -> OfferCode {
    try await eventually("a code") { if case .shown? = mac.offering?.step { true } else { false } }
    guard case .shown(let text, _)? = mac.offering?.step else { throw CancellationError() }
    return try #require(OfferCode(scanned: text))
  }

  func pair() async throws {
    mac.offer()
    let code = try await code()
    await host.letIn(code, by: FakeDaemon.place)
    places.last?.call(host.transport)
    try await eventually("connected") { mac.state == .connected }
  }
}

@MainActor @Suite("helper.mac", .timeLimit(.minutes(1))) struct HelperTests {
  private let host = FakeDaemon()

  @Test func itsCodeAsksForNoRightToApprove() async throws {
    let b = HelperBench(host)
    b.mac.offer()
    let code = try await b.code()
    #expect(code.isHelper && code.offer.kind == .node && code.offer.name == "Lake Mac")
    #expect(code.offer.approvePub == nil && !code.offer.hostInstalled)
    #expect(b.vault.state.withLock { $0.approval.isEmpty })
    guard case .device(let asked) = code.asked else { throw CancellationError() }
    #expect(asked.deviceKind == .node && asked.approvePub == nil)
    await b.mac.endOffer()
    #expect(b.identities.load() == nil && b.mac.state == .alone)
  }

  /// An offer that wants both is no code at all, whoever signed it.
  @Test func aHelperThatWantsToApproveIsNoCode() throws {
    let vault = SoftwareVault()
    let signer = vault.makeDeviceKey(KeyRef(for: "x"))
    let approval = try vault.makeApprovalKey(KeyRef(for: "x"))
    let secret = LinkKeys.newSecret()
    let link = OfferedLink(id: try #require(LinkKeys.publicKey(of: secret)), relays: [])
    let scanned = { (approvePub: String?, hostInstalled: Bool) throws -> OfferCode? in
      var offer = PairingOffer(
        offerId: "off_1", name: "Mac", kind: .node, signPub: signer.publicKey,
        approvePub: approvePub, link: link, hostInstalled: hostInstalled, issuedAt: 1,
        expiresAt: 2, proof: "")
      offer.proof = try signer.sign(Data(offerProofText(offer).utf8))
      return OfferCode(scanned: try OfferCode(offer, secret: secret).text())
    }
    #expect(try scanned(nil, false) != nil)
    #expect(try scanned(approval.publicKey, false) == nil && scanned(nil, true) == nil)
  }

  @Test func onceLetInItIsThereByItselfAndComesBack() async throws {
    let b = HelperBench(host)
    try await b.pair()
    #expect(b.mac.offering == nil && b.mac.isPaired)
    #expect(b.end.heard.first?["method"] == .string("node.hello"))
    #expect(await b.work.line != nil)
    // Nothing but the keys of this one pairing.
    let keys = try #require(try b.identities.identity()?.keys)
    #expect(b.vault.state.withLock { Array($0.device.keys) == [keys] && $0.approval.isEmpty })
    // The server goes away and comes back, and nobody touches this Mac.
    b.end.end(TransportError.hostSilent)
    try await eventually("a second line") {
      b.end.opened > 1 && b.end.heard("node.hello").count > 1 && b.mac.state == .connected
    }
    #expect(await b.work.ends >= 1)
    await b.mac.stop()
    // As after a new start of the app.
    b.mac.start()
    try await eventually("again") { b.mac.state == .connected }
    await b.mac.stop()
  }

  @Test func whatItIsAskedIsAnsweredAndLinesStayInOrder() async throws {
    let b = HelperBench(host)
    try await b.pair()
    for n in 0..<50 {
      b.end.say([
        "method": .string("node.house_say"),
        "params": .object(["run": .integer(1), "line": .string("line \(n)")]),
      ])
    }
    try await eventually("all lines") { await b.work.said.count == 50 }
    #expect(await b.work.said == (0..<50).map { "line \($0)" })
    b.end.say(["id": .integer(7), "method": .string("node.house_stop")])
    b.end.say(["id": .integer(8), "method": .string("system.health")])
    b.end.say(["id": .integer(9), "method": .string("shell.run")])
    try await eventually("three answers") {
      (7...9).allSatisfy { b.end.answer(to: .integer($0)) != nil }
    }
    #expect(b.end.answer(to: .integer(7))?["result"] == .object(["ok": .bool(true)]))
    #expect(b.end.answer(to: .integer(8))?["error"] != nil)
    #expect(b.end.answer(to: .integer(9))?["error"] != nil)
    // What it does not know was not even asked of the work.
    #expect(await b.work.said.last == "system.health")
    await b.work.line?.tell(.nodeHouseEnded, NodeRun(run: 3))
    try await eventually("told") { !b.end.heard("node.house_ended").isEmpty }
    await b.mac.stop()
  }

  /// A picture of a lent Mac goes out only when the host has taken the one before.
  @Test func whatItSaysCanWaitForItsAnswer() async throws {
    let b = HelperBench(host)
    try await b.pair()
    let line = try #require(await b.work.line)
    _ = try await line.ask(.nodeDeskFrame, NodeRun(run: 3))
    #expect(b.end.heard("node.desk_frame").count == 1)
    await b.mac.stop()
    await #expect(throws: (any Error).self) {
      _ = try await line.ask(.nodeDeskFrame, NodeRun(run: 3))
    }
  }

  /// A line can die without a word. The Mac asks, and leaves one on which nobody answers.
  @Test func aLineOnWhichNobodyAnswersIsLeft() async throws {
    let clock = StoppedClock()
    let b = HelperBench(host, clock: clock)
    try await b.pair()
    let before = b.end.opened
    b.end.isMute = true
    try await eventually("heartbeat scheduled") { clock.timers.contains(.seconds(20)) }
    clock.passes(.seconds(20))
    try await eventually("first heartbeat") {
      b.end.heard("node.house_moved").count == 1 && clock.timers.contains(.seconds(20))
    }
    clock.passes(.seconds(24))
    try await eventually("last second of silence") { clock.timers.contains(.seconds(1)) }
    #expect(b.mac.state == .connected && b.end.opened == before)
    clock.passes(.seconds(1))
    try await eventually("the silent line ended") { b.mac.state == .away }
    b.end.isMute = false
    b.mac.woke()
    try await eventually("a new line") { b.end.opened > before && b.mac.state == .connected }
    await b.mac.stop()
  }

  /// Only the signed word of the host takes the pairing away.
  @Test func removedOnlyByTheSignedWordOfTheHost() async throws {
    let b = HelperBench(host)
    try await b.pair()
    let gone = ErrorBody(code: .deviceRevoked, message: "gone", retryable: false)
    await host.turn {
      $0.refusals["/nodes"] = gone
      $0.refusalsAreSigned = false
    }
    let before = b.end.opened
    b.end.end(TransportError.closed(4401))
    try await eventually("it tries again") { b.end.opened > before }
    #expect(b.identities.load() != nil)
    #expect(await !b.work.hasForgotten)
    await host.turn { $0.refusalsAreSigned = true }
    b.end.isGone = true
    b.end.end(TransportError.closed(4401))
    try await eventually("removed") { b.mac.state == .removed }
    #expect(b.identities.load() == nil && !b.mac.isPaired)
    #expect(await b.work.hasForgotten)
    #expect(b.vault.state.withLock { $0.device.isEmpty && $0.link.isEmpty })
    // It can come again, as a new one.
    b.end.isGone = false
    try await b.pair()
    await b.mac.stop()
  }

  @Test func theOwnerCanEndItAtTheMac() async throws {
    let b = HelperBench(host)
    try await b.pair()
    try await b.mac.leave()
    #expect(b.mac.state == .alone && b.identities.load() == nil)
    #expect(b.vault.state.withLock { $0.device.isEmpty && $0.link.isEmpty })
    #expect(await b.work.line == nil)
    #expect(await b.work.hasForgotten)
  }
}

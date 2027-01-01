import Darwin
import Foundation
import HelperCore
import Synchronization
import Testing
import XinuProtocol
import XinuSigning
import XinuSync

@testable import DaemonHost
@testable import LinkCore
@testable import LinkReal
@testable import XinuLink

/// The maker's relay as it is, on a port of this Mac. `relay/test/stock.sh` fetches it by its digest and names it in
/// `XINU_RELAY`.
final class StockRelay: Sendable {
  static let program = ProcessInfo.processInfo.environment["XINU_RELAY"]
  static func url(_ port: UInt16) -> String { "http://127.0.0.1:\(port)/" }

  let port = freePort()
  private let folder: URL
  private let process = Mutex<Process?>(nil)

  init() throws {
    folder = FileManager.default.temporaryDirectory.appending(
      path: "relay-\(UUID().uuidString.prefix(8))")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let settings = "http_bind_addr = \"127.0.0.1:\(port)\"\nenable_metrics = false\n"
    try Data(settings.utf8).write(to: folder.appending(path: "relay.toml"))
    try start()
  }

  func start() throws {
    let one = Process()
    one.executableURL = URL(filePath: try #require(Self.program))
    one.arguments = ["-c", folder.appending(path: "relay.toml").path(percentEncoded: false)]
    one.environment = ["RUST_LOG": "off"]
    (one.standardOutput, one.standardError) = (FileHandle.nullDevice, FileHandle.nullDevice)
    try one.run()
    process.withLock { $0 = one }
  }
  func stop() {
    process.withLock { one in
      if let one { kill(one.processIdentifier, SIGKILL) }
      one?.waitUntilExit()
      one = nil
    }
  }
  /// It keeps every connection and passes nothing on.
  func freeze() { process.withLock { _ = $0.map { kill($0.processIdentifier, SIGSTOP) } } }
  func thaw() { process.withLock { _ = $0.map { kill($0.processIdentifier, SIGCONT) } } }
  func end() {
    thaw()
    stop()
    try? FileManager.default.removeItem(at: folder)
  }
}

/// `xinu-link` in its sandbox with the real library, a real relay and a phone transport on the same machine.
/// The file and failover tests check which relay the transport reports.
@Suite(
  "link.real_relay", .serialized, .timeLimit(.minutes(5)),
  .enabled(
    if: RealCarrier.isBuilt && StockRelay.program != nil,
    "needs RealCarrier.isBuilt and the relay of its maker; runs by hand: XINU_RELAY=<relay> swift test"
  ))
struct RealRelayTests {
  private let phone = LinkKeys.newSecret()
  private var key: LinkKey { LinkKeys.publicKey(of: phone)! }
  private let carrier = IrohCarrier(neighbours: nil)

  /// `count` relays: the free one, and ours, which the daemon names in the list.
  private func withHost(
    relays count: Int = 1, _ work: (Host, [StockRelay], LinkTransport) async throws -> Void
  ) async throws {
    let relays = try (0..<count).map { _ in try StockRelay() }
    let host = try await Host(real: relays.map(\.port))
    let doors = try ["gateway.sock", "pairing.sock"].map { try Door(host.socket($0)) }
    let own = count > 1 ? StockRelay.url(relays[1].port) : nil
    let way = LinkTransport(
      to: LinkPlace(
        id: host.id, relays: [host.relay] + (own.map { [LinkRelay(kind: .own, url: $0)] } ?? [])),
      secret: phone, carrier: carrier)
    let result: Result<Void, any Error>
    do {
      await host.keeper.admit(
        LinkAdmitParams(
          devices: [key],
          own: own.map { LinkOwn(url: $0, month: "2027-01", bytes: 0, limit: 1 << 40) }))
      try await eventually("it is on") { host.keeper.health == .on }
      result = .success(try await work(host, relays, way))
    } catch { result = .failure(error) }
    way.close()
    await host.end()
    for door in doors { door.close() }
    for relay in relays { relay.end() }
    try result.get()
  }

  private func answers(_ way: LinkTransport) async -> Bool {
    (try? await way.send(request("GET", "/bytes/1")))?.status == 200
  }

  /// How long nothing got through after `event`, as somebody sees it who asks again and again.
  private func gap(
    _ what: String, _ way: LinkTransport, within limit: Duration, _ event: () throws -> Void
  ) async throws {
    let start = ContinuousClock.now
    try event()
    try await eventually(what) { await answers(way) }
    let gap = start.duration(to: .now)
    print("measured: \(what) after \(gap)")
    #expect(gap < limit)
  }

  @Test("link.files: 25 MB each way through a relay, whole, and the program holds little of it")
  func files() async throws {
    try await withHost { host, _, way in
      #expect(await answers(way))
      #expect(way.state == .free)
      let pid = try #require(host.pid)
      let file = bytes(25 << 20)
      let start = ContinuousClock.now
      let sum = try await way.send(request("POST", "/sum", file))
      #expect(String(decoding: sum.body, as: UTF8.self) == sha256Hex(file))
      #expect(try await way.send(request("GET", "/bytes/\(file.count)")).body == file)
      var usage = rusage_info_v4()
      let result = withUnsafeMutablePointer(to: &usage) { pointer in
        pointer.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
          proc_pid_rusage(pid, RUSAGE_INFO_V4, $0)
        }
      }
      try #require(result == 0)
      let most = usage.ri_lifetime_max_phys_footprint
      try #require(most > 0)
      print("measured: 50 MB in \(start.duration(to: .now)), xinu-link \(most >> 20) MB at most")
      #expect(most < 60 << 20)
    }
  }

  @Test("link.dead_in_front: the next relay answers within five seconds of silence")
  func foregroundLoss() async throws {
    try await withHost(relays: 2) { _, relays, way in
      try await eventually("both relay paths work") {
        guard await answers(way), way.state == .free else { return false }
        let other = way.apart(
          LinkPlan(
            choice: .own,
            relays: [
              LinkRelay(kind: .own, url: StockRelay.url(relays[1].port))
            ]))
        defer { other.close() }
        return (try? await other.send(request("GET", "/bytes/1")).status) == 200
      }
      way.woke()
      try #require(await answers(way))
      let start = ContinuousClock.now
      relays[0].freeze()
      defer { relays[0].thaw() }
      try await eventually("the other relay takes over", within: .seconds(5)) { way.state == .own }
      try #require(await answers(way))
      let elapsed = start.duration(to: .now)
      print("measured: foreground failover including first answer \(elapsed)")
      #expect(elapsed < .seconds(5))
    }
  }

  @Test("link.relay_fails: a relay that ends, one that falls silent, and both gone at once")
  func relayFails() async throws {
    try await withHost(relays: 2) { host, relays, way in
      try await eventually("the first answer") { await answers(way) }
      #expect(way.state == .free)
      // Both ends of the host have to stand before one is taken away.
      try await Task.sleep(for: .seconds(3))
      try await gap("the relay ended", way, within: .seconds(15)) { relays[0].stop() }
      #expect(way.state == .own)
      try relays[0].start()
      try await Task.sleep(for: .seconds(25))
      try await gap("the relay fell silent", way, within: .seconds(20)) { relays[1].freeze() }
      #expect(way.state == .free)
      relays[1].thaw()
      relays[0].stop()
      relays[1].stop()
      #expect(await !answers(way))
      try await gap("a relay came back", way, within: .seconds(40)) { try relays[1].start() }
      #expect(host.keeper.health == .on)
    }
  }

  @Test("link.revoked: a removed phone hears of it through the relay, and a stranger gets nowhere")
  func removed() async throws {
    try await withHost { host, _, way in
      #expect(await answers(way))
      let start = ContinuousClock.now
      let waiting = Task { try await way.send(request("GET", "/never")) }
      try await Task.sleep(for: .milliseconds(300))
      await host.keeper.admit(
        LinkAdmitParams(devices: [], gone: [LinkGone(key: key, word: "a word")]))
      await #expect(throws: TransportError.notListed(word: "a word")) { try await waiting.value }
      print("measured: the removed phone was out after \(start.duration(to: .now))")
    }
  }

  @Test("link.killed: xinu-link comes back, and the same transport goes on")
  func killed() async throws {
    try await withHost { host, _, way in
      #expect(await answers(way))
      let pid = try #require(host.pid)
      try await gap("xinu-link was killed", way, within: .seconds(20)) { kill(pid, SIGKILL) }
      #expect(host.pid != pid)
    }
  }

  @Test("link.offered_mac: the host dials a new Mac through the relay, and answers it as pairing")
  func offeredMac() async throws {
    try await withHost { host, _, _ in
      let place = try await CalledPlace(
        secret: LinkKeys.newSecret(), carrier: carrier, relays: [host.relay.url])
      defer { place.close() }
      await host.keeper.admit(LinkAdmitParams(devices: [key], offered: [place.link.id]))
      let called = Task { await place.next() }
      #expect(try await host.keeper.dial(place.link)?.id == host.id)
      let back = try #require(await called.value)
      #expect(try await back.send(request("GET", "/bytes/5")).body == bytes(5))
      back.close()
    }
  }

  @Test("a relay without the host is told from no relay at all, and a call names its key")
  func whatIsMissing() async throws {
    let relay = try StockRelay()
    defer { relay.end() }
    let there = LinkRelay(kind: .free, url: StockRelay.url(relay.port))
    let endpoint = try await carrier.endpoint(secret: phone, relay: there, accepts: false)
    defer { endpoint.close() }
    try await eventually("the relay took this side in", within: .seconds(5)) { endpoint.isOnRelay }
    await #expect(throws: LinkError.noAnswer) {
      _ = try await limited(LinkLimits.dial) {
        try await endpoint.dial(LinkKeys.publicKey(of: LinkKeys.newSecret())!)
      }
    }
    let secret = LinkKeys.newSecret()
    let host = try await carrier.endpoint(secret: secret, relay: there, accepts: true)
    defer { host.close() }
    try await eventually("the host stands", within: .seconds(5)) { host.isOnRelay }
    let calling = Task { try await endpoint.dial(LinkKeys.publicKey(of: secret)!) }
    let call = try #require(await host.next())
    #expect(call.claimed == key)
    #expect(try await call.answer().peer == key)
    _ = try await calling.value
    relay.stop()
    try await eventually("both know that it is gone", within: .seconds(5)) {
      !endpoint.isOnRelay && !host.isOnRelay
    }
  }
}

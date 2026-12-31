import Darwin
import Foundation
import Synchronization
import Testing
import XinuProtocol
import XinuSigning
import XinuSync

@testable import LinkCore
@testable import LinkReal
@testable import XinuLink

/// Stands for the local network: whoever shows itself is found at once, on a port of this machine.
private final class Street: Sendable {
  private let places = Mutex<[LinkKey: String]>([:])

  var carrier: IrohCarrier {
    IrohCarrier(
      neighbours: Neighbours(
        show: { [self] key, sockets in
          let port = sockets.first { !$0.hasPrefix("[") }?.split(separator: ":").last ?? ""
          lead(key, to: "127.0.0.1:\(port)")
          return { [self] in places.withLock { _ = $0.removeValue(forKey: key) } }
        },
        find: { [self] key in place(of: key).map { [$0] } }))
  }
  func place(of key: LinkKey) -> String? { places.withLock { $0[key] } }
  func lead(_ key: LinkKey, to place: String?) { places.withLock { $0[key] = place } }
}

private func openDescriptors() -> Int {
  (0..<Int32(getdtablesize())).count { fcntl($0, F_GETFD) >= 0 }
}

/// The library itself, between two endpoints of this machine and without a relay.
@Suite("link.real", .serialized, .timeLimit(.minutes(3)))
struct RealCarrierTests {
  private let street = Street()
  private let phone = LinkKeys.newSecret()
  /// Nobody listens there, so only the direct way is left.
  private static let noRelay = LinkRelay(kind: .free, url: "http://127.0.0.1:1/")

  private func host() async throws -> Host {
    let host = try await Host(on: street.carrier, relay: Self.noRelay)
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    return host
  }

  /// Both ends of one connection, without anything above it.
  private func pair() async throws -> (
    near: any LinkConnection, far: any LinkConnection, end: () -> Void
  ) {
    let secret = LinkKeys.newSecret()
    let host = try await street.carrier.endpoint(secret: secret, relay: nil, accepts: true)
    let caller = try await street.carrier.endpoint(secret: phone, relay: nil, accepts: false)
    async let answered = host.next()?.answer()
    let near = try await caller.dial(key(secret))
    let far = try #require(try await answered)
    #expect(near.peer == key(secret) && far.peer == key(phone))
    return (
      near, far,
      {
        host.close()
        caller.close()
      }
    )
  }

  private func all(_ stream: any ByteStream) async throws -> Data {
    var all = Data()
    while case let piece = try await stream.read(), !piece.isEmpty {
      #expect(piece.count <= LinkLimits.piece)
      all += piece
    }
    return all
  }

  @Test("files, small requests and a socket go over one direct connection")
  func wholeTransport() async throws {
    let host = try await host()
    defer { host.end() }
    let network = Network()
    let way = host.phone(phone, network: network)
    var changes = way.pathChanges.makeAsyncIterator()
    let file = Server.bytes(5 << 20)
    let sum = try await way.send(request("POST", "/sum", file))
    #expect(String(decoding: sum.body, as: UTF8.self) == sha256Hex(file))
    #expect(try await way.send(request("GET", "/bytes/\(file.count)")).body == file)
    try await withThrowingTaskGroup(of: Int.self) { group in
      for _ in 0..<100 {
        group.addTask { try await way.send(request("GET", "/bytes/1000")).body.count }
      }
      for try await count in group { #expect(count == 1000) }
    }
    let start = ContinuousClock.now
    network.change()
    #expect(await changes.next() == .open)
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    print("measured: direct IPv4 after path notification \(start.duration(to: .now))")
    let socket = try await way.open(request("GET", "/v1/stream"))
    try await socket.send("hello")
    #expect(try await socket.receive() == "hello")
    #expect(host.forwarder.counts.open == 1)
    try await eventually("it knows that no relay is in between") {
      if case .direct = way.state { true } else { false }
    }
  }

  @Test("whoever answers without the key that was dialled gets nothing")
  func falseHost() async throws {
    let (host, other) = (try await host(), LinkKeys.newSecret())
    defer { host.end() }
    let caller = try await street.carrier.endpoint(secret: phone, relay: nil, accepts: false)
    defer { caller.close() }
    street.lead(key(other), to: street.place(of: key(host.secret)))
    await #expect(throws: LinkError.self) {
      _ = try await limited(LinkLimits.dial) { try await caller.dial(key(other)) }
    }
    #expect(host.forwarder.counts.open == 0 && host.gateway.seen.connections == 0)
  }

  @Test("a removed phone reads the daemon's word, also a long one, and a stranger reads none")
  func removed() async throws {
    let host = try await host()
    defer { host.end() }
    let (way, stranger) = (host.phone(phone), host.phone(LinkKeys.newSecret()))
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    await #expect(throws: TransportError.notListed(word: nil)) {
      try await stranger.send(request("GET", "/bytes/1"))
    }
    let word = String(repeating: "a word (code 0) ", count: 40)
    host.forwarder.allow(AllowList(gone: [key(phone): word]))
    try await eventually("it is told") {
      do {
        _ = try await way.send(request("GET", "/bytes/1"))
        return false
      } catch TransportError.notListed(word: word) { return true } catch { return false }
    }
  }

  @Test("a host whose daemon is gone says so")
  func noDaemon() async throws {
    let host = try await host()
    defer { host.end() }
    let way = host.phone(phone)
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    host.gateway.close()
    #expect(try await way.send(request("GET", "/bytes/1")).status == 503)
  }

  @Test("what was finished arrives whole, also when the sender lets go of it at once")
  func finished() async throws {
    let (near, far, end) = try await pair()
    defer { end() }
    let data = Server.bytes(1 << 20)
    let stream = try await near.open()
    async let sent: Void = {
      try await stream.write(data)
      try await stream.finish()
      stream.abort(.done)
    }()
    let other = try #require(await far.next())
    try await Task.sleep(for: .milliseconds(200))
    #expect(try await all(other) == data)
    try await sent
  }

  @Test("an end reaches both sides at once, with its reason")
  func ends() async throws {
    let (near, far, end) = try await pair()
    defer { end() }
    for (why, expected) in [(StreamEnd.cut, LinkError.cut), (.noDaemon, .noDaemon)] {
      let stream = try await near.open()
      try await stream.write(Data([1]))
      let other = try #require(await far.next())
      #expect(try await other.read() == Data([1]))
      // Both sides wait for bytes that never come.
      let (here, there) = (Task { try await stream.read() }, Task { try await other.read() })
      try await Task.sleep(for: .milliseconds(50))
      let start = ContinuousClock.now
      other.abort(why)
      await #expect(throws: LinkError.cut) { try await there.value }
      #expect(start.duration(to: .now) < .seconds(1))
      await #expect(throws: expected) { try await here.value }
      await #expect(throws: LinkError.cut) { try await other.write(Data([2])) }
    }
  }

  @Test("how a connection was closed is known at the other end")
  func closes() async throws {
    for why in [LinkClose.done, .notListed(word: nil), .notListed(word: "gone"), .lost] {
      let (near, far, end) = try await pair()
      far.close(why)
      #expect(await near.ended() == why)
      #expect(await far.ended() == why)
      #expect(await near.next() == nil)
      await #expect(throws: LinkError.cut) { try await near.open() }
      end()
    }
  }

  @Test("no word can pass for another reason, and what we do not know is a loss")
  func reasons() {
    for (said, meant): (String, LinkClose) in [
      ("closed by peer: 0", .done), ("closed by peer: 1", .notListed(word: nil)),
      ("closed by peer: 2", .lost), ("closed by peer: a b (code 1)", .notListed(word: "a b")),
      ("closed by peer: x (code 1) (code 0)", .lost), ("closed by peer: 1 (code 2)", .lost),
      ("timed out", .lost), ("closed", .lost), ("reset by peer", .lost), ("", .lost),
    ] { #expect(IrohConnection.meaning(of: said) == meant, "\(said)") }
  }

  @Test("dials that nobody waits for leave nothing open")
  func abandoned() async throws {
    let nobody = key(LinkKeys.newSecret())
    // Nobody answers there, and nothing says so.
    street.lead(nobody, to: "192.0.2.1:9")
    func dial() async {
      guard
        let endpoint = try? await street.carrier.endpoint(
          secret: phone, relay: nil, accepts: false)
      else { return }
      _ = try? await limited(
        .milliseconds(50), late: { $0.close(.lost) }, { try await endpoint.dial(nobody) })
      endpoint.close()
    }
    await dial()
    try await Task.sleep(for: .seconds(1))
    let before = openDescriptors()
    await withTaskGroup(of: Void.self) { group in for _ in 0..<50 { group.addTask { await dial() } }
    }
    try await eventually("their sockets are closed") { openDescriptors() <= before + 4 }
  }
}

/// The search on the network of the machine itself. A machine without one, or where the system asks its user first, is
/// passed over.
@Suite("link.near") struct NearTests {
  @Test("the sign of a host is found by its key alone, and does not name the key")
  func found() async throws {
    let secret = LinkKeys.newSecret()
    #expect(!Near.sign(of: key(secret)).contains(key(secret).prefix(8)))
    let host = try await IrohCarrier().endpoint(secret: secret, relay: nil, accepts: true)
    defer { host.close() }
    let addresses = await NearSearch.addresses(of: key(secret))
    withKnownIssue("no local network here", isIntermittent: true) {
      let found = try #require(addresses?.first)
      #expect(found.wholeMatch(of: /\d+\.\d+\.\d+\.\d+:\d+/) != nil)
    }
    #expect(await NearSearch.addresses(of: key(LinkKeys.newSecret())) == nil)
  }
}

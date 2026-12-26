import Foundation
import Testing
import XinuProtocol
import XinuSigning
import XinuSync

@testable import LinkCore
@testable import XinuLink

@Suite("link.host")
struct ForwarderTests {
  private let net = MemoryNet()
  private let phone = LinkKeys.newSecret()

  @Test("link.pinned: a listed key gets through, and only the key of the code is dialled")
  func pinned() async throws {
    let host = try await Host(on: net)
    defer { host.end() }
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    let way = host.phone(phone)
    let answer = try await way.send(request("GET", "/bytes/3"))
    #expect(answer.status == 200 && answer.body == Server.bytes(3))
    #expect(answer.headers["x-mark"] == "a: b")
    #expect(Set(net.dials) == [host.place.id])
    #expect(host.forwarder.counts.open == 1 && host.forwarder.counts.joined == 1)
  }

  @Test("link.false_host: a host with another key gets no byte")
  func falseHost() async throws {
    // On loopback anybody can listen on the port, so there the key is all that counts.
    let relay = LinkRelay(kind: .free, url: "loopback:\(freePort())")
    let impostor = try await Host(on: LoopbackCarrier(), relay: relay)
    defer { impostor.end() }
    impostor.forwarder.allow(AllowList(devices: [key(phone)]))
    let place = LinkPlace(id: key(LinkKeys.newSecret()), relays: [relay])
    let way = LinkTransport(
      to: place, secret: phone, carrier: LoopbackCarrier(), network: Network())
    await #expect(throws: TransportError.hostSilent) {
      try await way.send(request("POST", "/sum", Data("a secret".utf8)))
    }
    #expect(impostor.gateway.seen.connections == 0 && impostor.forwarder.counts.open == 0)
    // With its own key the same way works.
    #expect(try await impostor.phone(phone).send(request("GET", "/bytes/1")).status == 200)
  }

  @Test("link.strangers: a stranger is sent away before a stream is taken")
  func stranger() async throws {
    let host = try await Host(on: net)
    defer { host.end() }
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    let stranger = host.phone(LinkKeys.newSecret())
    for _ in 0..<3 {
      await #expect(throws: TransportError.notListed(word: nil)) {
        try await stranger.send(request("GET", "/bytes/1"))
      }
    }
    #expect(host.gateway.seen.connections == 0 && host.pairing.seen.connections == 0)
    #expect(host.forwarder.counts.refused >= 3 && host.forwarder.counts.joined == 0)
  }

  @Test("link.strangers: a flood that never ends its handshake holds up no listed caller")
  func flood() async throws {
    let host = try await Host(on: net)
    defer { host.end() }
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    let strangers = (0..<300).map { _ in LinkKeys.newSecret() }
    net.change { $0.silentCallers = Set(strangers.map(key)) }
    let flood = strangers.map { host.phone($0) }
    let calls = flood.map { one in Task { try? await one.send(request("GET", "/bytes/1")) } }
    try await eventually("the flood is there") { net.dials.count >= 300 }
    let start = ContinuousClock.now
    #expect(try await host.phone(phone).send(request("GET", "/bytes/1")).status == 200)
    #expect(start.duration(to: .now) < .seconds(2))
    #expect(host.gateway.seen.connections == 1)
    for call in calls { call.cancel() }
    for call in calls { #expect(await call.value == nil) }
  }

  @Test("link.strangers: so many handshakes at once, and so many in a second")
  func gate() async throws {
    let gate = Gate(atOnce: 4, perSecond: 40, clock: ContinuousClock())
    let running = Told(0)
    let most = Told(0)
    let lock = Slots(1)
    let start = ContinuousClock.now
    await withTaskGroup(of: Void.self) { group in
      for _ in 0..<20 {
        group.addTask {
          try? await gate.pass {
            try? await lock.take()
            running.set(running.value + 1)
            most.set(max(most.value, running.value))
            lock.give()
            try? await Task.sleep(for: .milliseconds(5))
            try? await lock.take()
            running.set(running.value - 1)
            lock.give()
          }
        }
      }
    }
    // Five rounds of four, each a tenth of a second after the one before.
    #expect(start.duration(to: .now) >= .milliseconds(395))
    #expect(most.value <= 4)
  }

  @Test("link.revoked: every connection of the key ends within a second, whatever it does")
  func revoked() async throws {
    let host = try await Host(on: net)
    defer { host.end() }
    let other = LinkKeys.newSecret()
    host.forwarder.allow(AllowList(devices: [key(phone), key(other)]))
    let (way, stays) = (host.phone(phone), host.phone(other))
    let socket = try await way.open(request("GET", "/stream"))
    let second = try await stays.open(request("GET", "/stream"))
    let upload = Task { try await way.send(request("GET", "/never")) }
    try await eventually("the upload runs") { host.gateway.seen.requests.contains("GET /never") }
    let start = ContinuousClock.now
    host.forwarder.allow(AllowList(devices: [key(other)], gone: [key(phone): "a word"]))
    await #expect(throws: TransportError.notListed(word: "a word")) { try await socket.receive() }
    await #expect(throws: TransportError.notListed(word: "a word")) { try await upload.value }
    #expect(start.duration(to: .now) < .seconds(1))
    await #expect(throws: TransportError.notListed(word: "a word")) {
      try await way.send(request("GET", "/bytes/1"))
    }
    try await second.send("still here")
    #expect(try await second.receive() == "still here")
    #expect(host.gateway.seen.connections == 3)
    // Whom it was said is known for as long as the daemon names it (R-585).
    try await eventually("known") { host.forwarder.told == [key(phone)] }
    host.forwarder.allow(AllowList(devices: [key(other)]))
    #expect(host.forwarder.told.isEmpty)
  }

  @Test("link.revoked: no new stream begins in the moment before the connection is closed")
  func lastWord() async throws {
    let host = try await Host(on: net)
    defer { host.end() }
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    let way = host.phone(phone)
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    host.forwarder.allow(AllowList())
    await #expect(throws: (any Error).self) { try await way.send(request("GET", "/bytes/1")) }
    #expect(host.gateway.seen.connections == 1)
  }

  @Test("link.code_key: the key of a code reaches the door for pairing, and goes with it")
  func codeKey() async throws {
    let host = try await Host(on: net)
    defer { host.end() }
    let code = LinkKeys.secret(ofCode: Data(repeating: 5, count: 16))
    host.forwarder.allow(AllowList(devices: [key(phone)], code: key(code)))
    let guest = host.phone(code)
    #expect(try await guest.send(request("GET", "/bytes/2")).status == 200)
    #expect(host.pairing.seen.connections == 1 && host.gateway.seen.connections == 0)
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    await #expect(throws: TransportError.notListed(word: nil)) {
      try await guest.send(request("GET", "/bytes/2"))
    }
    #expect(host.pairing.seen.connections == 1 && host.gateway.seen.connections == 0)
  }

  @Test("link.offered_mac: what was dialled goes with its offer, and streams of it with it")
  func dialled() async throws {
    let host = try await Host(on: net)
    defer { host.end() }
    let mac = LinkKeys.newSecret()
    let shown = try await net.endpoint(secret: mac, relay: Host.relay, accepts: true)
    func dial() async throws -> (here: any LinkConnection, there: any LinkConnection) {
      let caller = try await net.endpoint(secret: host.secret, relay: Host.relay, accepts: false)
      let there = Task { try await shown.next()?.answer() }
      let here = try await caller.dial(key(mac))
      return (here, try #require(try await there.value))
    }
    host.forwarder.allow(AllowList(offered: [key(mac)]))
    #expect(host.forwarder.mayDial(key(mac)) && !host.forwarder.mayDial(key(phone)))
    let first = try await dial()
    let serving = Task { await host.forwarder.serve(dialled: first.here) }
    let stream = try await first.there.open()
    try await stream.write(Data("GET /never HTTP/1.1\r\n\r\n".utf8))
    try await eventually("it runs") { host.pairing.seen.requests == ["GET /never"] }
    #expect(host.gateway.seen.connections == 0)
    // It is a device by now, and still no more over this connection.
    host.forwarder.allow(AllowList(devices: [key(mac)]))
    #expect(await first.there.ended() == .done)
    await #expect(throws: (any Error).self) { while try await !stream.read().isEmpty {} }
    await serving.value

    // One that answers after its offer is over is not served, and counts as no stranger.
    let late = try await dial()
    await host.forwarder.serve(dialled: late.here)
    #expect(await late.there.ended() == .done)
    #expect(host.forwarder.counts.refused == 0 && host.pairing.seen.connections == 1)
  }

  @Test("link.code_key: before the first list nobody is let in and nobody is sent away")
  func beforeTheList() async throws {
    let host = try await Host(on: net)
    defer { host.end() }
    let (way, stranger) = (host.phone(phone), host.phone(LinkKeys.newSecret()))
    let first = Task { try await way.send(request("GET", "/bytes/1")) }
    let second = Task { try await stranger.send(request("GET", "/bytes/1")) }
    try await eventually("both have called") { net.dials.count == 2 }
    try await Task.sleep(for: .milliseconds(100))
    #expect(host.gateway.seen.connections == 0 && host.forwarder.counts.refused == 0)
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    #expect(try await first.value.status == 200)
    await #expect(throws: TransportError.notListed(word: nil)) { try await second.value }
  }

  @Test("a stream passes on the end of each side by itself")
  func halfClose() async throws {
    let host = try await Host(on: net)
    defer { host.end() }
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    let endpoint = try await net.endpoint(secret: phone, relay: Host.relay, accepts: false)
    let stream = try await endpoint.dial(host.place.id).open()
    try await stream.write(Data("GET /bytes/5 HTTP/1.1\r\n\r\n".utf8))
    try await stream.finish()
    var got = Data()
    while true {
      let piece = try await stream.read()
      if piece.isEmpty { break }
      got += piece
    }
    #expect(got.suffix(5) == Server.bytes(5))
    try await eventually("the daemon's side is closed") { host.gateway.seen.ended == 1 }
  }

  @Test("an answer arrives whole from a daemon that did not wait for the end of the request")
  func earlyAnswer() async throws {
    let host = try await Host(on: net)
    defer { host.end() }
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    let endpoint = try await net.endpoint(secret: phone, relay: Host.relay, accepts: false)
    let stream = try await endpoint.dial(host.place.id).open()
    try await stream.write(Data("GET /bytes/300000 HTTP/1.1\r\n\r\n".utf8))
    let more = Task { while true { try await stream.write(Data(repeating: 1, count: 60_000)) } }
    defer { more.cancel() }
    var got = Data()
    while true {
      let piece = try await stream.read()
      if piece.isEmpty { break }
      got += piece
    }
    #expect(got.suffix(300_000) == Server.bytes(300_000))
  }

  @Test("the link without a daemon behind it says so")
  func noDaemon() async throws {
    let host = try await Host(on: net)
    defer { host.end() }
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    host.gateway.close()
    let way = host.phone(phone)
    #expect(try await way.send(request("GET", "/bytes/1")).status == 503)
    #expect(way.state == .free)
  }
}

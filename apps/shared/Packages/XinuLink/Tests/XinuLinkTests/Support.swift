import CryptoKit
import Darwin
import Foundation
import Synchronization
import Testing
import XinuProtocol
import XinuSigning
import XinuSync

@testable import LinkCore
@testable import XinuLink

/// Time passes so many times faster, so that no test waits for a limit of seconds.
struct FastClock: Clock {
  /// What the work itself has to be faster than. A busy machine does it no faster than ever, so a test in which nothing
  /// may be dialled for that reason gives it the whole time, and shortens only the limits that it wants to see pass.
  /// This one is for a first call and an ordinary request: neither asks for another line.
  static let requests: Set<Duration> = [LinkLimits.dial, LinkLine.second, LinkTransport.doubt]
  /// And this one for a line that is asked whether it lives.
  static let answers = requests.union([LinkLine.question, LinkLine.silence])
  private static let start = ContinuousClock.now

  var factor = 20
  /// These limits last as long as in the app.
  var whole: Set<Duration> = []
  /// These begin to pass only when the test says so. Until then they stand still, however slow the machine is.
  var held: [Duration: Once<Bool>] = [:]
  /// It stands still, so that a deadline says exactly which limit was asked for.
  var now: ContinuousClock.Instant { Self.start }
  var minimumResolution: Duration { .nanoseconds(1) }
  func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
    let limit = Self.start.duration(to: deadline)
    if let begins = held[limit] { _ = await begins.wait() }
    try await Task.sleep(for: whole.contains(limit) ? limit : limit / factor)
  }
}

func eventually(
  _ what: String, within limit: Duration = .seconds(30), _ isSo: () async throws -> Bool
) async throws {
  let start = ContinuousClock.now
  while try await !isSo() {
    guard start.duration(to: .now) < limit else {
      Issue.record("it did not happen: \(what)")
      throw CancellationError()
    }
    try await Task.sleep(for: .milliseconds(5))
  }
}

final class Network: NetworkReport {
  private let told = Told(PathState.open)
  private let pulse = Mutex<[AsyncStream<PathState>.Continuation]>([])
  let isCostly: Bool
  init(isCostly: Bool = false) { self.isCostly = isCostly }
  var path: PathState { told.value }
  var changes: AsyncStream<PathState> {
    let (stream, one) = AsyncStream.makeStream(of: PathState.self)
    pulse.withLock { $0.append(one) }
    return stream
  }
  func change(to path: PathState = .open) {
    told.set(path)
    for one in pulse.withLock({ $0 }) { one.yield(path) }
  }
}

/// Plays the daemon on a Unix socket: it speaks enough HTTP and WebSocket to show what arrived. With a `daemon` behind it
/// it hands each request on to that one.
final class Server: Sendable {
  struct Seen: Sendable {
    var connections = 0
    var requests: [String] = []
    var bytes = 0
    var ended = 0
    /// The most connections that were open together.
    var atOnce = 0
  }
  let path: String
  /// The parts of files stand still at the door.
  let holdsParts = Mutex(false)
  let unsigned = Mutex(false)
  let greetingLimited = Mutex(false)
  /// So many greetings were refused for that.
  let refused = Mutex(0)
  /// So many greetings may still go in, and the others stand at the door. Nil: all of them.
  let greetings = Mutex<Int?>(nil)
  let greeting = FakeDaemon()
  private let daemon: (any Transport)?
  private let listener: SocketListener
  private let state = Mutex(Seen())
  var seen: Seen { state.withLock { $0 } }

  init(_ path: String, daemon: (any Transport)? = nil) throws {
    self.path = path
    self.daemon = daemon
    let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
    guard withUnixAddress(path, { bind(descriptor, $0, $1) == 0 }) == true else {
      throw LinkError.noDaemon
    }
    listener = try SocketListener(descriptor)
    let listener = listener
    Task { [weak self] in
      while let caller = await listener.next() {
        guard let self else { return caller.abort(.cut) }
        state.withLock {
          $0.connections += 1
          $0.atOnce = max($0.atOnce, $0.connections - $0.ended)
        }
        Task {
          try? await self.serve(caller)
          self.state.withLock { $0.ended += 1 }
          caller.abort(.done)
        }
      }
    }
  }

  func close() {
    listener.close()
    unlink(path)
  }

  private func serve(_ caller: SocketStream) async throws {
    var got = Data()
    func more() async throws {
      let piece = try await caller.read()
      guard !piece.isEmpty else { throw LinkError.cut }
      state.withLock { $0.bytes += piece.count }
      got += piece
    }
    while got.range(of: Data("\r\n\r\n".utf8)) == nil { try await more() }
    let end = got.range(of: Data("\r\n\r\n".utf8))!
    let head = String(decoding: got[..<end.lowerBound], as: UTF8.self)
    got = Data(got[end.upperBound...])
    let lines = head.components(separatedBy: "\r\n")
    let target = lines[0].split(separator: " ")
    state.withLock { $0.requests.append("\(target[0]) \(target[1])") }
    let headers = Dictionary(
      lines.dropFirst().map { line in
        let parts = line.split(separator: ":", maxSplits: 1)
        return (parts[0].lowercased(), parts[1].trimmingCharacters(in: .whitespaces))
      }
    ) { $1 }
    let length = Int(headers["content-length"] ?? "0") ?? 0
    func answer(_ status: String, _ body: Data, _ extra: String = "") async throws {
      let head = "HTTP/1.1 \(status)\r\n\(extra)Content-Length: \(body.count)\r\n\r\n"
      try await caller.write(Data(head.utf8))
      try await caller.write(body)
      try await caller.finish()
    }
    while target[1] == "/v1/hello", !letsGreetingIn() {
      try await Task.sleep(for: .milliseconds(5))
    }
    if target[1] == "/v1/hello", greetingLimited.withLock({ $0 }) {
      while got.count < length { try await more() }
      refused.withLock { $0 += 1 }
      let refusal =
        #"{"code":"timeout","message":"too many at once","retryable":true,"details":{"perSecond":20}}"#
      return try await answer("429 Too Many Requests", Data(refusal.utf8))
    }
    if target[1] == "/v1/hello", unsigned.withLock({ $0 }) {
      while got.count < length { try await more() }
      return try await answer("200 OK", Data("{}".utf8))
    }
    if let daemon = daemon ?? (target[1] == "/v1/hello" ? greeting.transport : nil) {
      while target[1].hasSuffix("/blobs/parts"), holdsParts.withLock({ $0 }) {
        try await Task.sleep(for: .milliseconds(5))
      }
      while got.count < length { try await more() }
      let names = lines.dropFirst().map { $0.prefix { $0 != ":" } }
      let request = WireRequest(
        method: String(target[0]), path: String(target[1]),
        headers: Dictionary(
          names.map { (String($0), headers[$0.lowercased()] ?? "") }, uniquingKeysWith: { $1 }),
        body: got)
      let said = try await daemon.send(request)
      return try await answer(
        "\(said.status) Said", said.body, said.headers.map { "\($0): \($1)\r\n" }.joined())
    }
    if let key = headers["sec-websocket-key"] {
      let proof = Data(
        Insecure.SHA1.hash(data: Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8)))
      try await caller.write(
        Data(
          ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            + "X-Mark: yes\r\nSec-WebSocket-Accept: \(proof.base64EncodedString())\r\n\r\n").utf8))
      return try await echo(caller, got)
    }
    switch String(target[1]) {
    case "/sum":
      while got.count < length { try await more() }
      try await answer("200 OK", Data(sha256Hex(got).utf8))
    case "/chunks":
      try await caller.write(
        Data("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n".utf8))
      for piece in ["5\r\nhello\r\n", "6;a=b\r\n world\r\n", "0\r\nX-Late: 1\r\n\r\n"] {
        try await caller.write(Data(piece.utf8))
      }
    case "/half":
      try await caller.write(Data("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nhalf".utf8))
      try await caller.finish()
    case "/large":
      // It says its size and holds the rest back.
      try await caller.write(Data("HTTP/1.1 200 OK\r\nContent-Length: 60000000\r\n\r\n%".utf8))
      while true { try await more() }
    case "/never": while true { try await more() }
    case "/refuse": try await answer("413 Too Large", Data("no".utf8))
    case let path where path.hasPrefix("/bytes/"):
      try await answer("200 OK", Self.bytes(Int(path.dropFirst(7))!), "X-Mark: a: b\r\n")
    default: try await answer("404 Not Found", Data())
    }
  }

  private func letsGreetingIn() -> Bool {
    greetings.withLock { left in
      guard let count = left else { return true }
      guard count > 0 else { return false }
      left = count - 1
      return true
    }
  }

  static func bytes(_ count: Int) -> Data {
    // The number of each piece is in it, so that none can be missing or stand in another's place.
    let piece = Data((0..<4096).map { UInt8(truncatingIfNeeded: $0 &* 31 &+ $0 >> 9) })
    var all = Data(capacity: count + piece.count)
    var number: UInt32 = 0
    while all.count < count {
      withUnsafeBytes(of: number) { all += $0 }
      all += piece
      number += 1
    }
    return all.prefix(count)
  }

  /// Gives each text back in two frames with a ping between them. "bye" closes with a code.
  private func echo(_ caller: SocketStream, _ first: Data) async throws {
    var got = first
    func take(_ count: Int) async throws -> Data {
      while got.count < count {
        let piece = try await caller.read()
        guard !piece.isEmpty else { throw LinkError.cut }
        got += piece
      }
      defer { got = Data(got.dropFirst(count)) }
      return Data(got.prefix(count))
    }
    func frame(_ start: UInt8, _ data: Data) -> Data {
      // The client's frame with a mask of zeros, taken out again.
      let own = LinkSocket.frame(start & 15, data, mask: [0, 0, 0, 0])
      let head = own.count - data.count - 4
      return Data([start, own[1] & 0x7F]) + own[2..<head] + data
    }
    var pongs = 0
    while true {
      let start = [UInt8](try await take(2))
      var count = Int(start[1] & 127)
      if count >= 126 {
        count = try await take(count == 126 ? 2 : 8).reduce(0) { $0 << 8 | Int($1) }
      }
      let mask = [UInt8](try await take(4))
      let data = Data(try await take(count).enumerated().map { $1 ^ mask[$0 & 3] })
      if start[0] & 15 == 10 {
        pongs += 1
        continue
      }
      let text = String(decoding: data, as: UTF8.self)
      if text == "bye" {
        try await caller.write(frame(0x88, Data([0x11, 0x31])))
        continue
      }
      if text == "pongs" {
        try await caller.write(frame(0x81, Data(String(pongs).utf8)))
        continue
      }
      let half = data.count / 2
      try await caller.write(frame(0x01, data.prefix(half)))
      try await caller.write(frame(0x89, Data("are you there".utf8)))
      try await caller.write(frame(0x80, data.dropFirst(half)))
    }
  }
}

/// A host with its two doors, and phones that call it.
final class Host: Sendable {
  static let relay = LinkRelay(kind: .free, url: "memory")
  let secret = LinkKeys.newSecret()
  let gateway: Server
  let pairing: Server
  let forwarder: Forwarder
  let carrier: any LinkCarrier
  let relay: LinkRelay
  private let folder: URL
  private let endpoint: any LinkEndpoint
  /// The temporary folder of a simulator is too long for the path of a socket, so all of them are named from there.
  private static let isInTemporary: Bool = {
    #if targetEnvironment(simulator)
      return FileManager.default.changeCurrentDirectoryPath(
        FileManager.default.temporaryDirectory.path(percentEncoded: false))
    #else
      return false
    #endif
  }()

  init(
    on carrier: any LinkCarrier, relay: LinkRelay = Host.relay, daemon: (any Transport)? = nil,
    clock: any Clock<Duration> = ContinuousClock()
  ) async throws {
    // The path of a socket has room for 103 bytes.
    let name = "l\(UUID().uuidString.prefix(8))"
    folder = FileManager.default.temporaryDirectory.appending(path: name)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let short = Self.isInTemporary ? name : folder.path(percentEncoded: false)
    let (gateway, pairing) = (try Server("\(short)/g", daemon: daemon), try Server("\(short)/p"))
    (self.gateway, self.pairing) = (gateway, pairing)
    self.carrier = carrier
    self.relay = relay
    let (one, two) = (gateway.path, pairing.path)
    forwarder = Forwarder(
      gateway: { try SocketStream.connect(unix: one) },
      pairing: { try SocketStream.connect(unix: two) }, clock: clock)
    endpoint = try await carrier.endpoint(secret: secret, relay: relay, accepts: true)
    let (forwarder, endpoint) = (forwarder, endpoint)
    Task { await forwarder.serve(endpoint) }
  }

  var place: LinkPlace { LinkPlace(id: LinkKeys.publicKey(of: secret)!, relays: [relay]) }

  func phone(
    _ secret: Data, network: any NetworkReport = Network(),
    clock: any Clock<Duration> = ContinuousClock()
  ) -> LinkTransport {
    LinkTransport(to: place, secret: secret, carrier: carrier, network: network, clock: clock)
  }

  func end() {
    forwarder.end()
    endpoint.close()
    gateway.close()
    pairing.close()
    try? FileManager.default.removeItem(at: folder)
  }
}

func key(_ secret: Data) -> LinkKey { LinkKeys.publicKey(of: secret)! }

func request(_ method: String, _ path: String, _ body: Data = Data()) -> WireRequest {
  WireRequest(method: method, path: path, headers: [:], body: body)
}

/// A port of this Mac that nobody uses now.
func freePort() -> UInt16 {
  let descriptor = socket(AF_INET, SOCK_STREAM, 0)
  defer { close(descriptor) }
  var address = sockaddr_in()
  address.sin_family = sa_family_t(AF_INET)
  address.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
  var size = socklen_t(MemoryLayout<sockaddr_in>.size)
  return withUnsafeMutablePointer(to: &address) { pointer in
    pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      bind(descriptor, $0, size)
      getsockname(descriptor, $0, &size)
    }
    return UInt16(bigEndian: pointer.pointee.sin_port)
  }
}

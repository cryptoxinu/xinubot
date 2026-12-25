#if DEBUG
  import CryptoKit
  import Darwin
  import Foundation
  import Synchronization
  import XinuProtocol
  import XinuSigning

  /// Carries the link between two programs of this Mac, for tests. Both sides prove their keys as the real one does, and
  /// nothing is sealed: whoever listens on the port reads everything. No release has it. The address of its "relay" is
  /// `loopback:<port>`, the port on which the host's side listens.
  public struct LoopbackCarrier: LinkCarrier {
    public init() {}

    public static func port(of relay: LinkRelay?) -> UInt16? {
      guard let url = relay?.url, url.hasPrefix("loopback:") else { return nil }
      return UInt16(url.dropFirst("loopback:".count))
    }

    public func endpoint(
      secret: Data, relay: LinkRelay?, accepts: Bool
    ) async throws -> any LinkEndpoint {
      guard let port = Self.port(of: relay) else { throw LinkError.noAnswer }
      guard let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: secret),
        let id = LinkKeys.publicKey(of: secret)
      else { throw LinkError.badKey }
      return LoopbackEndpoint(
        id: id, key: key, port: port,
        listener: accepts ? try SocketListener(boundTo: port) : nil)
    }
  }

  /// Every connection of the port begins with one of these lines. A call has a connection of its own that lasts as long as
  /// it does, and each stream has another.
  private struct Line: Codable {
    var key: LinkKey?
    var nonce: String?
    var signature: String?
    var stream: String?
    var closed: Bool?
    var word: String?

    /// The host signs the caller's number and the caller that of the host, each with its part.
    static func text(_ part: String, _ nonce: String, _ caller: LinkKey, _ host: LinkKey) -> Data {
      Data(["xinu loopback", part, nonce, caller, host].joined(separator: "\n").utf8)
    }
  }

  private func isSigned(_ signature: String?, _ text: Data, by key: LinkKey) -> Bool {
    let raw = stride(from: 0, to: key.utf8.count, by: 2).compactMap {
      UInt8(key.dropFirst($0).prefix(2), radix: 16)
    }
    guard let signature = signature.flatMap(bytes(ofBase64url:)),
      let key = try? Curve25519.Signing.PublicKey(rawRepresentation: raw)
    else { return false }
    return key.isValidSignature(signature, for: text)
  }

  final class LoopbackEndpoint: LinkEndpoint {
    let id: LinkKey
    private let key: Curve25519.Signing.PrivateKey
    private let port: UInt16
    private let listener: SocketListener?
    private let place = Told(true)
    private let calls: AsyncStream<LoopbackCall>
    private let ring: AsyncStream<LoopbackCall>.Continuation
    /// By name, from the moment the name is given out. Nil inside when the caller did not prove its key.
    private let guests = Mutex<[String: Once<LoopbackConnection?>]>([:])
    private let reached = Mutex(false)

    init(id: LinkKey, key: Curve25519.Signing.PrivateKey, port: UInt16, listener: SocketListener?) {
      self.id = id
      self.key = key
      self.port = port
      self.listener = listener
      (calls, ring) = AsyncStream.makeStream()
      guard let listener else { return }
      Task { [weak self] in
        while let socket = await listener.next() {
          guard let self else { return socket.abort(.cut) }
          Task { await self.take(Framed(socket)) }
        }
      }
    }

    var isOnRelay: Bool { listener != nil || reached.withLock { $0 } }
    func places() -> AsyncStream<Bool> { place.values() }

    func dial(_ host: LinkKey) async throws -> any LinkConnection {
      let control = Framed(try SocketStream.connect(port: port))
      reached.withLock { $0 = true }
      let nonce = base64url(LinkKeys.newSecret())
      try await control.say(Line(key: id, nonce: nonce))
      let answer = try await control.line()
      guard let theirs = answer.nonce,
        isSigned(answer.signature, Line.text("host", nonce, id, host), by: host)
      else {
        control.abort(.cut)
        // Somebody else is there. For whoever dialled this key, nobody is.
        throw LinkError.away
      }
      let signature = try key.signature(for: Line.text("caller", theirs, id, host))
      try await control.say(Line(signature: base64url(signature)))
      return LoopbackConnection(peer: host, control: control, name: theirs, port: port)
    }

    /// One connection of the port: a new call, or a stream of a call that was answered.
    private func take(_ socket: Framed) async {
      guard let first = try? await socket.line() else { return socket.abort(.cut) }
      if let name = first.stream {
        // The first stream may overtake the end of the handshake, which came over another connection.
        guard case let guest?? = await guests.withLock({ $0[name] })?.wait() else {
          return socket.abort(.cut)
        }
        return guest.arrived(socket)
      }
      guard let caller = first.key, let nonce = first.nonce, LinkKeys.isPublicKey(caller) else {
        return socket.abort(.cut)
      }
      ring.yield(
        LoopbackCall(claimed: caller) { [weak self] in
          guard let self else { throw LinkError.cut }
          return try await greet(socket, caller, nonce)
        } drop: {
          socket.abort(.cut)
        })
    }

    private func greet(
      _ socket: Framed, _ caller: LinkKey, _ nonce: String
    ) async throws -> LoopbackConnection {
      let name = base64url(LinkKeys.newSecret())
      let signature = try key.signature(for: Line.text("host", nonce, caller, id))
      let known = Once<LoopbackConnection?>()
      guests.withLock { $0[name] = known }
      do {
        try await socket.say(Line(nonce: name, signature: base64url(signature)))
        let answer = try await socket.line()
        guard isSigned(answer.signature, Line.text("caller", name, caller, id), by: caller) else {
          throw LinkError.cut
        }
      } catch {
        guests.withLock { _ = $0.removeValue(forKey: name) }
        known.set(nil)
        throw error
      }
      let guest = LoopbackConnection(peer: caller, control: socket, name: name, port: nil)
      known.set(guest)
      Task { [weak self] in
        _ = await guest.ended()
        self?.guests.withLock { _ = $0.removeValue(forKey: name) }
      }
      return guest
    }

    func next() async -> (any LinkCall)? {
      for await call in calls { return call }
      return nil
    }

    func close() {
      listener?.close()
      ring.finish()
      place.end()
      for guest in guests.withLock({ Array($0.values) }) { guest.value??.close(.lost) }
    }
  }

  private struct LoopbackCall: LinkCall {
    let claimed: LinkKey?
    let greet: @Sendable () async throws -> any LinkConnection
    let dropped: @Sendable () -> Void

    init(
      claimed: LinkKey, greet: @escaping @Sendable () async throws -> any LinkConnection,
      drop: @escaping @Sendable () -> Void
    ) {
      self.claimed = claimed
      self.greet = greet
      dropped = drop
    }
    func answer() async throws -> any LinkConnection { try await greet() }
    func drop() { dropped() }
  }

  final class LoopbackConnection: LinkConnection {
    let peer: LinkKey
    var isDirect: Bool { false }
    private let control: Framed
    private let name: String
    /// Nil at the host's side, which opens no streams.
    private let port: UInt16?
    private let way = Told(false)
    private let over = Once<LinkClose>()
    private let streams: AsyncStream<Framed>
    private let ring: AsyncStream<Framed>.Continuation
    private let own = Mutex<[Framed]>([])

    fileprivate init(peer: LinkKey, control: Framed, name: String, port: UInt16?) {
      self.peer = peer
      self.control = control
      self.name = name
      self.port = port
      (streams, ring) = AsyncStream.makeStream()
      Task { [weak self] in
        // The only word that comes is the last one.
        let last = try? await control.line()
        self?.end(last?.closed == true ? .notListed(word: last?.word) : .lost)
      }
    }

    func ways() -> AsyncStream<Bool> { way.values() }

    func open() async throws -> any ByteStream {
      guard let port, over.value == nil else { throw LinkError.cut }
      let stream = Framed(try SocketStream.connect(port: port))
      try await stream.say(Line(stream: name))
      own.withLock { $0.append(stream) }
      if over.value != nil { stream.abort(.cut) }
      return stream
    }

    fileprivate func arrived(_ stream: Framed) {
      own.withLock { $0.append(stream) }
      if over.value != nil { stream.abort(.cut) } else { ring.yield(stream) }
    }

    func next() async -> (any ByteStream)? {
      for await stream in streams { return stream }
      return nil
    }

    func close(_ why: LinkClose) {
      guard over.value == nil else { return }
      let control = control
      if case .notListed(let word) = why {
        Task {
          try? await control.say(Line(closed: true, word: word))
          control.abort(.done)
        }
      } else {
        control.abort(.cut)
      }
      end(why)
    }

    private func end(_ why: LinkClose) {
      guard over.set(why) else { return }
      ring.finish()
      way.end()
      for stream in own.withLock({ $0 }) { stream.abort(.cut) }
    }

    func ended() async -> LinkClose { await over.wait() ?? .lost }
  }

  /// Pieces with their length before them, so that an end can be told from a cut, and the reason of an abort arrives.
  private final class Framed: ByteStream {
    private static let aborted: UInt32 = 0xFFFF_FF00
    private let socket: SocketStream
    /// Of one reader and one writer at a time.
    private let rest = Mutex(Data())
    private let isDone = Mutex(false)

    init(_ socket: SocketStream) { self.socket = socket }

    func read() async throws -> Data {
      if isDone.withLock({ $0 }) { return Data() }
      let head = try await take(4)
      let count = head.reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
      if count >= Self.aborted {
        throw count == Self.aborted + UInt32(StreamEnd.noDaemon.rawValue)
          ? LinkError.noDaemon : LinkError.cut
      }
      if count == 0 { isDone.withLock { $0 = true } }
      guard count <= LinkLimits.piece else { throw LinkError.cut }
      return try await take(Int(count))
    }

    func write(_ data: Data) async throws {
      var left = data[...]
      while !left.isEmpty {
        let piece = left.prefix(LinkLimits.piece)
        try await socket.write(Self.head(UInt32(piece.count)) + piece)
        left = left.dropFirst(piece.count)
      }
    }

    func finish() async throws { try await socket.write(Self.head(0)) }

    func abort(_ why: StreamEnd) {
      let socket = socket
      guard why == .noDaemon else { return socket.abort(why) }
      Task {
        try? await socket.write(Self.head(Self.aborted + UInt32(why.rawValue)))
        socket.abort(why)
      }
    }

    func say(_ line: Line) async throws { try await write(JSONEncoder().encode(line)) }
    func line() async throws -> Line { try JSONDecoder().decode(Line.self, from: await read()) }

    private static func head(_ count: UInt32) -> Data {
      Data([24, 16, 8, 0].map { UInt8(truncatingIfNeeded: count >> $0) })
    }

    private func take(_ count: Int) async throws -> Data {
      while true {
        let whole: Data? = rest.withLock { rest in
          guard rest.count >= count else { return nil }
          defer { rest = Data(rest.dropFirst(count)) }
          return Data(rest.prefix(count))
        }
        if let whole { return whole }
        let more = try await socket.read()
        guard !more.isEmpty else { throw LinkError.cut }
        rest.withLock { $0 += more }
      }
    }
  }

  private func withLoopback<T>(
    _ port: UInt16, _ body: (UnsafePointer<sockaddr>, socklen_t) -> T
  ) -> T {
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = port.bigEndian
    address.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
    let size = socklen_t(MemoryLayout<sockaddr_in>.size)
    return withUnsafePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { body($0, size) }
    }
  }

  extension SocketStream {
    /// On loopback a connection is made or refused at once.
    static func connect(port: UInt16) throws -> SocketStream {
      let descriptor = socket(AF_INET, SOCK_STREAM, 0)
      guard descriptor >= 0, withLoopback(port, { Darwin.connect(descriptor, $0, $1) == 0 })
      else {
        if descriptor >= 0 { Darwin.close(descriptor) }
        throw LinkError.noAnswer
      }
      return SocketStream(descriptor)
    }
  }

  extension SocketListener {
    convenience init(boundTo port: UInt16) throws {
      let descriptor = socket(AF_INET, SOCK_STREAM, 0)
      var on: Int32 = 1
      setsockopt(
        descriptor, SOL_SOCKET, SO_REUSEADDR, &on, socklen_t(MemoryLayout<Int32>.size))
      guard withLoopback(port, { Darwin.bind(descriptor, $0, $1) == 0 }) else {
        Darwin.close(descriptor)
        throw LinkError.cut
      }
      try self.init(descriptor)
    }
  }
#endif

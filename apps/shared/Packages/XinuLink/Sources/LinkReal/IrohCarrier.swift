import Foundation
import IrohLib
import LinkCore
import Synchronization
import XinuProtocol
import XinuSigning

/// The link over the library: QUIC between two keys, directly where the networks allow it and through a relay otherwise.
/// Nothing of it is published at the maker's name service (R-358), and no log of the library is ever switched on.
struct IrohCarrier: LinkCarrier {
  static let protocolName = Data("xinu/1".utf8)

  /// Those that the pinned version names itself (`iroh/src/defaults.rs`), written as the daemon writes addresses.
  static let freeRelays = ["use1-1", "usw1-1", "euc1-1", "aps1-1"].map {
    "https://\($0).relay.n0.iroh.link./"
  }

  /// How both sides look for each other on the local network. Nil, and they do not.
  var neighbours: Neighbours? = .bonjour

  func endpoint(
    secret: Data, relay: LinkRelay?, accepts: Bool
  ) async throws -> any LinkEndpoint {
    guard let id = LinkKeys.publicKey(of: secret) else { throw LinkError.badKey }
    do {
      let mode =
        try relay.map { RelayMode.custom(map: try RelayMap.fromUrls(urls: [$0.url])) }
        ?? RelayMode.disabled()
      let endpoint = try await Endpoint.bind(
        options: EndpointOptions(
          preset: presetMinimal(), secretKey: secret,
          alpns: accepts ? [Self.protocolName] : nil, relayMode: mode))
      return IrohEndpoint(
        endpoint, id: id, relay: relay?.url, accepts: accepts, neighbours: neighbours)
    } catch {
      throw LinkError.noAnswer
    }
  }
}

final class IrohEndpoint: LinkEndpoint {
  let id: LinkKey
  private let endpoint: Endpoint
  private let relay: String?
  private let neighbours: Neighbours?
  private let place = Told(false)
  /// The library stops telling when this is let go of.
  private let watch: WatchHandle
  private let hide: (@Sendable () -> Void)?

  init(
    _ endpoint: Endpoint, id: LinkKey, relay: String?, accepts: Bool, neighbours: Neighbours?
  ) {
    self.id = id
    self.endpoint = endpoint
    self.relay = relay
    self.neighbours = neighbours
    watch = endpoint.watchHomeRelay(callback: PlaceWatch(place: place))
    hide = accepts ? neighbours?.show(id, endpoint.boundSockets()) : nil
  }

  var isOnRelay: Bool { place.value }
  func places() -> AsyncStream<Bool> { place.values() }

  /// Through the relay and, when the other side is on the same network, straight to it. The first one is taken.
  func dial(_ key: LinkKey) async throws -> any LinkConnection {
    guard let id = try? EndpointId.fromString(s: key) else { throw LinkError.badKey }
    let first = Once<Result<IrohConnection, LinkError>>()
    let left = Mutex((relay == nil ? 0 : 1) + (neighbours == nil ? 0 : 1))
    @Sendable func fail() {
      let isLast = left.withLock { left in
        left -= 1
        return left <= 0
      }
      if isLast { first.set(.failure(.noAnswer)) }
    }
    @Sendable func call(_ relay: String?, _ addresses: [String]) async {
      let address = EndpointAddr(id: id, relayUrl: relay, addresses: addresses)
      guard
        let made = try? await endpoint.connect(addr: address, alpn: IrohCarrier.protocolName)
      else { return fail() }
      let connection = IrohConnection(made)
      // The library has checked it in the handshake. It is what everything above relies on.
      guard connection.peer == key else {
        connection.close(.lost)
        return fail()
      }
      if !first.set(.success(connection)) { connection.close(.lost) }
    }
    if let relay { Task { await call(relay, []) } }
    if let neighbours {
      Task {
        guard let addresses = await neighbours.find(key), first.value == nil else {
          return fail()
        }
        // With the relay beside it, so that the connection lives on when this device leaves the network.
        await call(relay, addresses)
      }
    }
    guard relay != nil || neighbours != nil else { throw LinkError.noAnswer }
    guard let result = await first.wait() else {
      // Whoever let go of it wants no connection any more.
      if !first.set(.failure(.cut)), case .success(let late)? = first.value { late.close(.lost) }
      throw CancellationError()
    }
    return try result.get()
  }

  func next() async -> (any LinkCall)? {
    guard let incoming = await endpoint.acceptNext() else { return nil }
    guard case .relay(_, let caller)? = try? await incoming.remoteAddr() else {
      return IrohCall(incoming: incoming, claimed: nil)
    }
    return IrohCall(incoming: incoming, claimed: hex(caller))
  }

  func close() {
    hide?()
    place.end()
    // It tells the other sides first, so it is held until that is done.
    Task { [endpoint] in try? await endpoint.close() }
  }
}

/// Only the relay's own word counts: it has taken this side in.
private final class PlaceWatch: HomeRelayCallback {
  private let place: Told<Bool>
  init(place: Told<Bool>) { self.place = place }
  func onChange(statuses: [RelayStatus]) async throws {
    place.set(statuses.contains(where: \.isConnected))
  }
}

private struct IrohCall: LinkCall {
  let incoming: Incoming
  let claimed: LinkKey?

  func answer() async throws -> any LinkConnection {
    do { return IrohConnection(try await incoming.accept().connect()) } catch {
      throw LinkError.cut
    }
  }

  /// Without effect once it was answered.
  func drop() { Task { [incoming] in try? await incoming.refuse() } }
}

final class IrohConnection: LinkConnection {
  /// The codes with which a connection is closed. Our reason is the daemon's word.
  private enum Code: Int64 {
    case done = 0
    case notListed = 1
    case lost = 2
  }

  let peer: LinkKey
  private let connection: Connection
  private let way: Told<Bool>
  private let watch: WatchHandle
  private let over = Once<LinkClose>()

  init(_ connection: Connection) {
    self.connection = connection
    peer = hex(connection.remoteId())
    way = Told(PathWatch.isDirect(connection.paths()) ?? false)
    watch = connection.watchPaths(callback: PathWatch(way: way))
    try? connection.setMaxConcurrentBiStreams(count: UInt64(LinkLimits.streams))
    Task { [over, way] in
      let reason = await connection.closed()
      over.set(Self.meaning(of: reason))
      way.end()
    }
  }

  var isDirect: Bool { way.value }
  func ways() -> AsyncStream<Bool> { way.values() }

  func open() async throws -> any ByteStream {
    guard over.value == nil, let stream = try? await connection.openBi() else {
      throw LinkError.cut
    }
    return IrohStream(stream)
  }

  func next() async -> (any ByteStream)? {
    guard let stream = try? await connection.acceptBi() else { return nil }
    return IrohStream(stream)
  }

  func close(_ why: LinkClose) {
    guard over.set(why) else { return }
    way.end()
    let (code, word): (Code, String) =
      switch why {
      case .done: (.done, "")
      case .notListed(let word): (.notListed, word ?? "")
      case .lost: (.lost, "")
      }
    try? connection.close(errorCode: code.rawValue, reason: Data(word.utf8))
  }

  func ended() async -> LinkClose { await over.wait() ?? .lost }

  /// The binding gives the reason as a sentence only: "closed by peer: 1", or with a word "closed by peer: … (code 1)".
  /// The code stands behind the word, so no word can pass for another code.
  static func meaning(of reason: String) -> LinkClose {
    let start = "closed by peer: "
    guard reason.hasPrefix(start) else { return .lost }
    let said = String(reason.dropFirst(start.count))
    if said == "\(Code.done.rawValue)" { return .done }
    if said == "\(Code.notListed.rawValue)" { return .notListed(word: nil) }
    let end = " (code \(Code.notListed.rawValue))"
    return said.hasSuffix(end) ? .notListed(word: String(said.dropLast(end.count))) : .lost
  }
}

private final class PathWatch: PathChangeCallback {
  private let way: Told<Bool>
  init(way: Told<Bool>) { self.way = way }

  /// Nil while none is chosen, as for a moment between two of them.
  static func isDirect(_ paths: [PathSnapshot]) -> Bool? {
    paths.first(where: \.isSelected).map { !$0.isRelay }
  }

  func onChange(paths: [PathSnapshot]) async throws {
    if let isDirect = Self.isDirect(paths) { way.set(isDirect) }
  }
}

final class IrohStream: ByteStream {
  private enum Side { case read, write }
  private struct State {
    var isOver = false
    /// All of this side's bytes were given to the library, which still delivers them.
    var isFinished = false
    var waiting: [Side: @Sendable () -> Void] = [:]
  }

  private let sending: SendStream
  private let receiving: RecvStream
  private let state = Mutex(State())

  init(_ stream: BiStream) {
    sending = stream.send()
    receiving = stream.recv()
  }

  func read() async throws -> Data {
    let receiving = receiving
    return try await call(.read) {
      try await receiving.read(sizeLimit: UInt32(LinkLimits.piece))
    }
  }

  func write(_ data: Data) async throws {
    let sending = sending
    var left = data[...]
    while !left.isEmpty {
      let piece = Data(left.prefix(LinkLimits.piece))
      try await call(.write) { try await sending.writeAll(buf: piece) }
      left = left.dropFirst(piece.count)
    }
  }

  func finish() async throws {
    let sending = sending
    state.withLock { $0.isFinished = true }
    try await call(.write) { try await sending.finish() }
  }

  /// A call of the library ends only by itself, and holds its half of the stream until then. So whoever waits here is
  /// woken at once, and the other side hears of it as soon as that half is free. The halves are apart for this reason.
  func abort(_ why: StreamEnd) {
    let (waiting, resets): ([@Sendable () -> Void], Bool) = state.withLock { state in
      guard !state.isOver else { return ([], false) }
      state.isOver = true
      // A reset would take back what is still on its way.
      return (Array(state.waiting.values), why != .done || !state.isFinished)
    }
    for wake in waiting { wake() }
    if resets { Task { [sending] in try? await sending.reset(errorCode: why.rawValue) } }
    Task { [receiving] in try? await receiving.stop(errorCode: why.rawValue) }
  }

  private func call<T: Sendable>(
    _ side: Side, _ work: @escaping @Sendable () async throws -> T
  ) async throws -> T {
    let first = Once<Result<T, LinkError>>()
    let isOver = state.withLock { state in
      if !state.isOver { state.waiting[side] = { first.set(.failure(.cut)) } }
      return state.isOver
    }
    guard !isOver else { throw LinkError.cut }
    defer { state.withLock { $0.waiting[side] = nil } }
    Task {
      do { first.set(.success(try await work())) } catch {
        first.set(.failure(Self.meaning(of: error)))
      }
    }
    guard let result = await first.wait() else { throw LinkError.cut }
    return try result.get()
  }

  /// The binding names the code of the other side in the text of the error only.
  private static func meaning(of error: any Error) -> LinkError {
    guard let said = (error as? IrohError)?.message() else { return .cut }
    let code = StreamEnd.noDaemon.rawValue
    return said == "Reset(\(code))" || said == "Stopped(\(code))" ? .noDaemon : .cut
  }
}

private func hex(_ id: EndpointId) -> LinkKey {
  id.toBytes().map { String(format: "%02x", $0) }.joined()
}

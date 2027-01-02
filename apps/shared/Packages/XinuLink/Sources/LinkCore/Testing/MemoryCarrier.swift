#if DEBUG
  import Foundation
  import Synchronization
  import XinuProtocol
  import XinuSigning

  /// A network in memory whose relays can fail. All endpoints of one net find each other.
  public final class MemoryNet: LinkCarrier {
    public struct Faults: Sendable {
      /// How long each piece is under way.
      public var delay: Duration = .zero
      /// Nothing arrives any more, and nobody says so.
      public var stalls = false
      /// The relays that do not answer at all.
      public var deadRelays: Set<String> = []
      /// These let nothing through any more, and nobody says so.
      public var silentRelays: Set<String> = []
      /// These take a connection and pass nothing on.
      public var takesOnly: Set<String> = []
      /// These lose every piece of more than 1,000 bytes, and nobody says so.
      public var losesLarge: Set<String> = []
      /// A direct way exists, so no relay carries anything.
      public var isDirect = false
      /// A caller that never ends its handshake.
      public var silentCallers: Set<LinkKey> = []

      public init() {}
    }
    private struct Place: Hashable {
      let relay: String?
      let key: LinkKey
    }
    private struct State {
      var hosts: [Place: MemoryEndpoint] = [:]
      /// All that are open, of both sides.
      var endpoints: [MemoryEndpoint] = []
      var connections: [MemoryConnection] = []
      var dials: [LinkKey] = []
      var dialled: [String] = []
      var made = 0
      var carried = Data()
    }
    private let told = Mutex(Faults())
    private let state = Mutex(State())

    public init() {}

    public var faults: Faults { told.withLock { $0 } }
    public func change(_ change: (inout Faults) -> Void) {
      let now = told.withLock { faults in
        change(&faults)
        return faults
      }
      let (open, endpoints) = state.withLock { ($0.connections, $0.endpoints) }
      for one in open { one.way.set(now.isDirect) }
      for one in endpoints { one.place.set(!now.deadRelays.contains(one.relay ?? "")) }
    }
    /// The keys that were dialled, in their order.
    public var dials: [LinkKey] { state.withLock { $0.dials } }
    /// The relays over which they were, in the same order.
    public var dialled: [String] { state.withLock { $0.dialled } }
    /// So many endpoints were opened, of both sides.
    public var endpointsMade: Int { state.withLock { $0.made } }
    /// Connections that have not ended.
    public var open: Int { state.withLock { $0.connections.count { !$0.isOver } } / 2 }

    /// Nothing arrives any more over what is open now, and nobody says so. A new connection works.
    public func deaden() {
      for one in state.withLock({ $0.connections }) { one.line.isDead.withLock { $0 = true } }
    }

    /// Every connection ends at once, or each over this relay, as when that hangs up.
    public func cut(_ relay: String? = nil) {
      let all = state.withLock { state in
        let gone = state.connections.filter { relay == nil || $0.line.relay == relay }
        state.connections.removeAll { one in gone.contains { $0 === one } }
        return gone
      }
      for one in all { one.end(.lost) }
    }

    public func endpoint(
      secret: Data, relay: LinkRelay?, accepts: Bool
    ) async throws -> any LinkEndpoint {
      guard let id = LinkKeys.publicKey(of: secret) else { throw LinkError.badKey }
      let endpoint = MemoryEndpoint(net: self, id: id, relay: relay?.url)
      state.withLock { state in
        state.endpoints.append(endpoint)
        state.made += 1
        if accepts { state.hosts[Place(relay: relay?.url, key: id)] = endpoint }
      }
      return endpoint
    }

    fileprivate func isAlive(_ relay: String?) -> Bool {
      let faults = faults
      return !faults.stalls
        && relay.map {
          !faults.deadRelays.contains($0) && !faults.silentRelays.contains($0)
        } ?? true
    }

    fileprivate func host(_ key: LinkKey, on relay: String?) -> MemoryEndpoint? {
      state.withLock { state in
        state.dials.append(key)
        state.dialled.append(relay ?? "")
        return state.hosts[Place(relay: relay, key: key)]
      }
    }
    fileprivate func add(_ pair: [MemoryConnection]) {
      state.withLock { $0.connections += pair }
    }
    fileprivate func remove(_ endpoint: MemoryEndpoint) {
      state.withLock { state in
        let place = Place(relay: endpoint.relay, key: endpoint.id)
        if state.hosts[place] === endpoint { state.hosts[place] = nil }
        state.endpoints.removeAll { $0 === endpoint }
      }
    }
    /// For ever, when nothing arrives.
    fileprivate func travel(_ line: MemoryLine, _ count: Int) async throws {
      func isLost(_ relay: String) -> Bool {
        let faults = faults
        return !faults.isDirect
          && (faults.silentRelays.contains(relay) || faults.takesOnly.contains(relay)
            || count > 1000 && faults.losesLarge.contains(relay))
      }
      while faults.stalls || line.isDead.withLock({ $0 }) || line.relay.map(isLost) == true {
        try await Task.sleep(for: .milliseconds(20))
      }
      if faults.delay > .zero { try await Task.sleep(for: faults.delay) }
    }
  }

  /// What the two ends of a connection share.
  final class MemoryLine: Sendable {
    let isDead = Mutex(false)
    let relay: String?
    init(_ relay: String?) { self.relay = relay }
  }

  final class MemoryEndpoint: LinkEndpoint {
    let id: LinkKey
    let relay: String?
    let place: Told<Bool>
    private let net: MemoryNet
    private let calls: AsyncStream<MemoryCall>
    private let ring: AsyncStream<MemoryCall>.Continuation
    private let own = Mutex<[MemoryConnection]>([])

    init(net: MemoryNet, id: LinkKey, relay: String?) {
      self.net = net
      self.id = id
      self.relay = relay
      place = Told(!net.faults.deadRelays.contains(relay ?? ""))
      (calls, ring) = AsyncStream.makeStream()
    }

    var isOnRelay: Bool { net.isAlive(relay) }
    func places() -> AsyncStream<Bool> { place.values() }

    func dial(_ key: LinkKey) async throws -> any LinkConnection {
      let host = net.host(key, on: relay)
      guard net.isAlive(relay) else {
        // As the library does, it takes no notice of a cancellation.
        try? await Task.detached { try await Task.sleep(for: .seconds(30)) }.value
        throw LinkError.noAnswer
      }
      guard let host else {
        try? await Task.detached { try await Task.sleep(for: .seconds(30)) }.value
        throw LinkError.away
      }
      let (here, there) = MemoryConnection.pair(
        net: net, caller: id, host: key, relay: relay)
      net.add([here, there])
      own.withLock { $0.append(here) }
      host.own.withLock { $0.append(there) }
      let call = MemoryCall(net: net, claimed: id, connection: there)
      host.ring.yield(call)
      guard await call.answered.wait() == true else {
        here.end(.lost)
        throw LinkError.cut
      }
      return here
    }

    func next() async -> (any LinkCall)? {
      for await call in calls { return call }
      return nil
    }

    func close() {
      net.remove(self)
      ring.finish()
      place.end()
      for one in own.withLock({ $0 }) { one.end(.lost) }
    }
  }

  private final class MemoryCall: LinkCall {
    let claimed: LinkKey?
    let answered = Once<Bool>()
    private let net: MemoryNet
    private let connection: MemoryConnection

    init(net: MemoryNet, claimed: LinkKey, connection: MemoryConnection) {
      self.net = net
      self.claimed = claimed
      self.connection = connection
    }

    func answer() async throws -> any LinkConnection {
      while net.faults.silentCallers.contains(connection.peer) {
        try await Task.sleep(for: .milliseconds(20))
      }
      answered.set(true)
      return connection
    }
    func drop() { answered.set(false) }
  }

  final class MemoryConnection: LinkConnection {
    let peer: LinkKey
    let way: Told<Bool>
    let line: MemoryLine
    private let net: MemoryNet
    private let over = Once<LinkClose>()
    private let streams: AsyncStream<MemoryStream>
    private let ring: AsyncStream<MemoryStream>.Continuation
    private let own = Mutex<[MemoryStream]>([])
    private weak let other: MemoryConnection?

    private init(net: MemoryNet, peer: LinkKey, line: MemoryLine, other: MemoryConnection?) {
      self.net = net
      self.peer = peer
      self.other = other
      self.line = line
      way = Told(net.faults.isDirect)
      (streams, ring) = AsyncStream.makeStream()
      back = Mutex(nil)
    }
    /// The end that was made first learns of the second.
    private let back: Mutex<MemoryConnection?>

    static func pair(
      net: MemoryNet, caller: LinkKey, host: LinkKey, relay: String?
    ) -> (caller: MemoryConnection, host: MemoryConnection) {
      let line = MemoryLine(relay)
      let here = MemoryConnection(net: net, peer: host, line: line, other: nil)
      let there = MemoryConnection(net: net, peer: caller, line: line, other: here)
      here.back.withLock { $0 = there }
      return (here, there)
    }

    private var others: MemoryConnection? { other ?? back.withLock { $0 } }

    var isDirect: Bool { net.faults.isDirect }
    var isOver: Bool { over.value != nil }
    func ways() -> AsyncStream<Bool> { way.values() }

    func open() async throws -> any ByteStream {
      guard !isOver, let others else { throw LinkError.cut }
      let (here, there) = MemoryStream.pair(net, line)
      own.withLock { $0.append(here) }
      others.own.withLock { $0.append(there) }
      others.ring.yield(there)
      if isOver { here.abort(.cut) }
      return here
    }

    func next() async -> (any ByteStream)? {
      for await stream in streams { return stream }
      return nil
    }

    func close(_ why: LinkClose) {
      others?.end(why)
      end(why)
    }

    func end(_ why: LinkClose) {
      guard over.set(why) else { return }
      ring.finish()
      way.end()
      for stream in own.withLock({ $0 }) { stream.abort(.cut) }
      back.withLock { $0 = nil }
    }

    func ended() async -> LinkClose { await over.wait() ?? .lost }
  }

  /// Both directions of a stream. Each holds one piece until it was read.
  final class MemoryStream: ByteStream {
    private let coming: Pipe
    private let going: Pipe

    private init(coming: Pipe, going: Pipe) {
      self.coming = coming
      self.going = going
    }

    static func pair(_ net: MemoryNet, _ line: MemoryLine) -> (MemoryStream, MemoryStream) {
      let (a, b) = (Pipe(net, line), Pipe(net, line))
      return (MemoryStream(coming: a, going: b), MemoryStream(coming: b, going: a))
    }

    func read() async throws -> Data { try await coming.read() }
    func write(_ data: Data) async throws {
      var rest = data[...]
      while !rest.isEmpty {
        try await going.write(Data(rest.prefix(LinkLimits.piece)))
        rest = rest.dropFirst(LinkLimits.piece)
      }
    }
    func finish() async throws { try await going.write(Data()) }
    func abort(_ why: StreamEnd) {
      coming.end(why)
      going.end(why)
    }

    private final class Pipe: Sendable {
      private struct State {
        var piece: Data?
        var isFinished = false
        var end: StreamEnd?
        var change = Once<Bool>()
      }
      private let state = Mutex(State())
      private let net: MemoryNet
      private let line: MemoryLine

      init(_ net: MemoryNet, _ line: MemoryLine) {
        self.net = net
        self.line = line
      }

      private enum Step {
        case done(Data)
        case wait(Once<Bool>)
        case failed(LinkError)
      }

      func read() async throws -> Data {
        while true {
          let step: Step = state.withLock { state in
            if let piece = state.piece {
              state.piece = nil
              if !piece.isEmpty { Self.tell(&state) }
              if piece.isEmpty { state.isFinished = true }
              return .done(piece)
            }
            if state.isFinished { return .done(Data()) }
            if let end = state.end { return .failed(end == .noDaemon ? .noDaemon : .cut) }
            return .wait(state.change)
          }
          switch step {
          case .done(let piece): return piece
          case .failed(let error): throw error
          case .wait(let change):
            if await change.wait() == nil { throw LinkError.cut }
          }
        }
      }

      func write(_ piece: Data) async throws {
        try await net.travel(line, piece.count)
        while true {
          let step: Step = state.withLock { state in
            if let end = state.end { return .failed(end == .noDaemon ? .noDaemon : .cut) }
            guard state.piece == nil else { return .wait(state.change) }
            state.piece = piece
            Self.tell(&state)
            return .done(piece)
          }
          switch step {
          case .done: return
          case .failed(let error): throw error
          case .wait(let change):
            if await change.wait() == nil { throw LinkError.cut }
          }
        }
      }

      func end(_ why: StreamEnd) {
        state.withLock { state in
          if state.end == nil { state.end = why }
          // What had arrived before an orderly end can still be read.
          if why != .done { state.piece = nil }
          Self.tell(&state)
        }
      }

      private static func tell(_ state: inout State) {
        state.change.set(true)
        state.change = Once()
      }
    }
  }
#endif

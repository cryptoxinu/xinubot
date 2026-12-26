import Foundation
import LinkCore
import Synchronization
import XinuProtocol
import XinuSync

/// Which way the bytes take now, as the connection itself says (R-353, point 2).
public enum LinkState: Sendable, Equatable {
  case direct, own, free
  case none(Reason)

  public enum Reason: Sendable, Equatable {
    case offline, signInPage, unreachable
  }
}

/// The way to one host over the link: it dials the key of the QR code and no other. An HTTP request and a WebSocket are
/// one stream each, and nothing of them is changed on the way.
public final class LinkTransport: Transport {
  /// How long nothing of a request may move, in either direction, before it is given up.
  static let patience: Duration = .seconds(20)
  /// A message with many large files is some hundred requests, and the host takes only so many streams at once. The
  /// others wait here, so that a word, a Stop and the open stream never wait behind them.
  static let uploads = 8
  private let turns = Slots(LinkTransport.uploads)

  private let line: LinkLine
  private let network: any NetworkReport
  private let clock: any Clock<Duration>

  /// `secret` is this device's link key, or while pairing the one that the code gives.
  public init(
    to place: LinkPlace, secret: Data, carrier: any LinkCarrier,
    network: any NetworkReport = NetworkWatch(), clock: any Clock<Duration> = ContinuousClock()
  ) {
    self.network = network
    self.clock = clock
    line = LinkLine(to: place, secret: secret, carrier: carrier, clock: clock)
  }

  deinit { line.close() }

  public var path: PathState { network.path }
  public var isCostly: Bool { network.isCostly }

  public var pathChanges: AsyncStream<PathState> {
    let changes = network.changes
    let line = line
    let (stream, one) = AsyncStream.makeStream(
      of: PathState.self, bufferingPolicy: .bufferingNewest(1))
    let task = Task {
      for await path in changes {
        // Known here before anybody asks for the next request. Without a network there is nobody to ask.
        if Self.reason(path) == nil { line.doubt() }
        one.yield(path)
      }
      one.finish()
    }
    one.onTermination = { _ in task.cancel() }
    return stream
  }

  /// The way in use now.
  public var state: LinkState { state(line.state.value) }

  /// The present state, then each change.
  public var states: AsyncStream<LinkState> {
    let values = line.state.values()
    let (stream, one) = AsyncStream.makeStream(
      of: LinkState.self, bufferingPolicy: .bufferingNewest(1))
    let task = Task { [weak self] in
      for await value in values {
        guard let state = self?.state(value) else { break }
        one.yield(state)
      }
      one.finish()
    }
    one.onTermination = { _ in task.cancel() }
    return stream
  }

  private func state(_ value: LinkState) -> LinkState {
    guard case .none = value else { return value }
    return switch network.path {
    case .noInternet: .none(.offline)
    case .signInPage: .none(.signInPage)
    case .open, .unreachable: value
    }
  }

  /// How many requests with a body wait for a place.
  var inLine: Int { turns.inLine }

  public func woke() { line.doubt() }
  public func close() { line.close() }

  public func send(_ request: WireRequest) async throws -> WireAnswer {
    guard request.body.count > LinkLimits.piece else {
      return try await exchange(request, to: nil)
    }
    try await turns.take()
    defer { turns.give() }
    try Task.checkCancellation()
    return try await exchange(request, to: nil)
  }

  public func fetch(_ request: WireRequest, to file: BodyFile) async throws -> WireAnswer {
    try await exchange(request, to: file)
  }

  private func exchange(_ request: WireRequest, to file: BodyFile?) async throws -> WireAnswer {
    do {
      return try await withStream { opened in
        try await opened.http.watched(Self.patience, clock) {
          try await opened.http.exchange(request, to: file)
        }
      }
    } catch LinkError.noDaemon {
      // As a server would say it whose program does not answer.
      return WireAnswer(status: 503, headers: [:], body: Data())
    }
  }

  public func open(_ request: WireRequest) async throws -> any Socket {
    do {
      return try await withStream(keeping: true) { opened in
        // The socket holds this transport, whose connection it needs.
        try await opened.http.watched(Self.patience, clock) {
          try await LinkSocket.open(opened.http, request) { await self.reason($0, opened.way) }
        }
      }
    } catch LinkError.noDaemon {
      throw TransportError.hostSilent
    }
  }

  /// A stream for one request. It ends with it, unless it is kept.
  private func withStream<T: Sendable>(
    keeping: Bool = false, _ work: (Opened) async throws -> T
  ) async throws -> T {
    if let error = Self.reason(network.path) { throw error }
    let opened = try await stream()
    defer { opened.way.requests.leave() }
    do {
      let result = try await withTaskCancellationHandler {
        try await work(opened)
      } onCancel: {
        opened.http.stream.abort(.cut)
      }
      if !keeping { opened.http.stream.abort(.done) }
      return result
    } catch {
      opened.http.stream.abort(.cut)
      if Task.isCancelled { throw CancellationError() }
      // Silence for so long: of this one request, or of all that goes over it.
      if error as? LinkError == .noAnswer { line.doubt(opened.way) }
      throw await reason(error, opened.way)
    }
  }

  /// The first try may meet a connection that ended a moment ago. Nothing was sent then, so there is one more.
  private func stream() async throws -> Opened {
    var last: any Error = LinkError.cut
    for _ in 0..<2 {
      let way: LinkLine.Way
      do { way = try await line.way() } catch { throw await reason(error, nil) }
      way.requests.enter()
      do {
        let connection = way.connection
        let stream = try await limited(
          LinkLimits.dial, clock, late: { $0.abort(.cut) }, { try await connection.open() })
        return Opened(http: HttpStream(stream: stream, pulse: Pulse(in: way.pulse)), way: way)
      } catch {
        way.requests.leave()
        if error is CancellationError { throw error }
        last = await reason(error, way)
        line.drop(way)
        if case TransportError.notListed = last { throw last }
      }
    }
    throw last
  }

  private struct Opened {
    let http: HttpStream
    let way: LinkLine.Way
  }

  private static func reason(_ path: PathState) -> TransportError? {
    switch path {
    case .noInternet: .noInternet
    case .signInPage: .signInPage
    case .open, .unreachable: nil
    }
  }

  /// What the app is told. A connection that broke off may know more than the stream that broke with it.
  private func reason(_ error: any Error, _ way: LinkLine.Way?) async -> any Error {
    if error is TransportError || error is AnswerTooLarge || error is CancellationError {
      return error
    }
    if let network = Self.reason(network.path) { return network }
    if case LinkError.noDaemon = error { return error }
    if let way, case LinkError.cut = error {
      let connection = way.connection
      let end = try? await limited(.milliseconds(500), clock) { await connection.ended() }
      if case .notListed(let word)? = end { return TransportError.notListed(word: word) }
    }
    return switch error as? LinkError {
    case .noAnswer where way == nil, .notBuilt: TransportError.unreachable
    case .notListed(let word): TransportError.notListed(word: word)
    default: TransportError.hostSilent
    }
  }
}

/// Holds one connection to the host and makes a new one when that is needed.
final class LinkLine: Sendable {
  /// How long the present connection has to show that it lives before another one is dialled beside it.
  static let question: Duration = .seconds(1)
  /// How long it has to be silent before it is left (R-355, point 2).
  static let silence: Duration = .seconds(3)

  /// A dialled way. It is never dialled a second time: after a loss the library waits up to 16 seconds between its own
  /// attempts, and a fresh endpoint does not (R-355, point 5).
  final class Way: Sendable {
    let endpoint: any LinkEndpoint
    let connection: any LinkConnection
    let relay: LinkRelay
    /// Everything that moves over it.
    let pulse = Pulse()
    let requests = Present()

    init(_ endpoint: any LinkEndpoint, _ connection: any LinkConnection, _ relay: LinkRelay) {
      self.endpoint = endpoint
      self.connection = connection
      self.relay = relay
    }

    func close() {
      connection.close(.done)
      endpoint.close()
    }

    func state(isDirect: Bool) -> LinkState {
      isDirect ? .direct : relay.kind == .own ? .own : .free
    }
  }

  private typealias Dial = Once<Result<Way, any Error>>
  private struct State {
    var way: Way?
    var isDoubted = false
    var dialling: Dial?
    /// Another one has taken their place, and requests on them have not ended yet.
    var leaving: [Way] = []
    var isClosed = false
  }

  /// `none` says nothing about the network of this device. The transport knows that.
  let state = Told(LinkState.none(.unreachable))
  private let place: LinkPlace
  private let secret: Data
  private let carrier: any LinkCarrier
  private let clock: any Clock<Duration>
  private let now = Mutex(State())

  init(to place: LinkPlace, secret: Data, carrier: any LinkCarrier, clock: any Clock<Duration>) {
    self.place = place
    self.secret = secret
    self.carrier = carrier
    self.clock = clock
  }

  func close() {
    let ways = now.withLock { now in
      now.isClosed = true
      defer { (now.way, now.leaving) = (nil, []) }
      return now.leaving + [now.way].compactMap(\.self)
    }
    for way in ways { way.close() }
    state.end()
  }

  /// What is open now has to show that it lives before anything else goes over it. It is asked at once, since whoever
  /// waits for an answer on a dead one asks for nothing more. `way` is the one that is meant, or the present one.
  func doubt(_ way: Way? = nil) {
    let asks = now.withLock { now in
      guard let present = now.way, way == nil || way === present else { return false }
      now.isDoubted = true
      return now.dialling == nil
    }
    if asks { Task { _ = try? await self.way() } }
  }

  func drop(_ way: Way) {
    let wasUsed = now.withLock { now in
      guard now.way === way else { return false }
      (now.way, now.isDoubted) = (nil, false)
      return true
    }
    way.close()
    if wasUsed { state.set(.none(.unreachable)) }
  }

  /// The present connection, or a new one. Everybody who asks meanwhile waits for the same one.
  func way() async throws -> Way {
    let (dial, isMine): (Dial, Bool) = now.withLock { now in
      if let dial = now.dialling { return (dial, false) }
      let dial = Dial()
      if let way = now.way, !now.isDoubted {
        dial.set(.success(way))
        return (dial, false)
      }
      now.dialling = dial
      return (dial, true)
    }
    if isMine {
      // Apart from the caller, who may leave while others wait.
      Task {
        let result: Result<Way, any Error>
        do { result = .success(try await self.next()) } catch { result = .failure(error) }
        self.now.withLock { $0.dialling = nil }
        dial.set(result)
      }
    }
    guard let result = await dial.wait() else { throw CancellationError() }
    return try result.get()
  }

  private func next() async throws -> Way {
    let old = now.withLock { $0.way }
    let way: Way
    if let old {
      way = try await judge(old)
      if way === old {
        now.withLock { $0.isDoubted = false }
        return old
      }
    } else {
      way = try await dial()
    }
    let (isClosed, former) = now.withLock { now -> (Bool, Way?) in
      guard !now.isClosed else { return (true, nil) }
      let former = now.way
      if let former { now.leaving.append(former) }
      (now.way, now.isDoubted) = (way, false)
      return (false, former)
    }
    if isClosed {
      way.close()
      throw LinkError.cut
    }
    follow(way)
    if let former { leave(former) }
    return way
  }

  /// The old connection, or a new one that answered while the old one said nothing. The new one is dialled beside it,
  /// so that a slow line which lives loses nothing by the question.
  private func judge(_ old: Way) async throws -> Way {
    let first = Once<Result<Way, any Error>>()
    let mayDial = Once<Bool>()
    let asking = Task {
      if await self.lives(old) { first.set(.success(old)) }
      // It has answered, or it has ended, or its time is over.
      mayDial.set(true)
    }
    let timer = Task {
      if (try? await self.clock.sleep(for: Self.question)) != nil { mayDial.set(true) }
    }
    Task {
      _ = await mayDial.wait()
      timer.cancel()
      guard first.value == nil else { return }
      do {
        let new = try await self.dial()
        if !first.set(.success(new)) { new.close() }
      } catch {
        // Nobody else answers either. Then the old one is not left, unless it ends by itself.
        await asking.value
        first.set(.failure(error))
      }
    }
    guard let result = await first.wait() else { throw CancellationError() }
    return try result.get()
  }

  /// Another one has taken its place. What is under way on it may finish, for as long as it moves.
  private func leave(_ way: Way) {
    Task {
      await way.pulse.still(for: Self.silence, looks: 6, clock) { way.requests.count > 0 }
      now.withLock { $0.leaving.removeAll { $0 === way } }
      way.close()
    }
  }

  /// Any answer of the daemon will do, a refusal included, and so does the word that no daemon is there.
  private func lives(_ way: Way) async -> Bool {
    let (connection, clock) = (way.connection, clock)
    let answer = try? await limited(Self.silence, clock) {
      let stream = try await connection.open()
      defer { stream.abort(.done) }
      let http = HttpStream(stream: stream, pulse: Pulse())
      do {
        _ = try await http.exchange(
          WireRequest(method: "GET", path: "/v1/hello", headers: [:], body: Data()))
      } catch LinkError.noDaemon {}
      return true
    }
    return answer == true
  }

  /// All relays side by side, since a key that is not on one of them gives no answer for a long time.
  private func dial() async throws -> Way {
    let relays = place.relays.filter { $0.kind == .own || $0.kind == .free }
    let first = Once<Result<Way, any Error>>()
    let failures = Mutex<[any Error]>([])
    // Whoever waited for its turn while the line was closed asks only now.
    guard !now.withLock({ $0.isClosed }) else { throw LinkError.cut }
    guard !relays.isEmpty else { throw LinkError.noAnswer }
    for relay in relays {
      Task {
        do {
          let way = try await self.dial(over: relay)
          if !first.set(.success(way)) { way.close() }
        } catch {
          let all = failures.withLock {
            $0.append(error)
            return $0
          }
          if all.count == relays.count { first.set(.failure(Self.best(all))) }
        }
      }
    }
    guard let result = await first.wait() else { throw CancellationError() }
    return try result.get()
  }

  private func dial(over relay: LinkRelay) async throws -> Way {
    let (carrier, secret, host) = (carrier, secret, place.id)
    let made = Once<any LinkEndpoint>()
    do {
      return try await limited(
        LinkLimits.dial, clock, late: { $0.close() },
        {
          let endpoint = try await carrier.endpoint(secret: secret, relay: relay, accepts: false)
          made.set(endpoint)
          return Way(endpoint, try await endpoint.dial(host), relay)
        })
    } catch {
      let endpoint = made.value
      defer { endpoint?.close() }
      // The relay took this side, so what is missing is the host.
      if error as? LinkError == .noAnswer, endpoint?.isOnRelay == true { throw LinkError.away }
      throw error
    }
  }

  /// The failure that says most.
  private static func best(_ errors: [any Error]) -> any Error {
    let known = errors.compactMap { $0 as? LinkError }
    return known.first { if case .notListed = $0 { true } else { false } }
      ?? known.first { $0 == .away } ?? known.first ?? errors[0]
  }

  private func follow(_ way: Way) {
    state.set(way.state(isDirect: way.connection.isDirect))
    Task { [weak self] in
      for await isDirect in way.connection.ways() {
        guard let self, now.withLock({ $0.way === way }) else { break }
        state.set(way.state(isDirect: isDirect))
      }
      _ = await way.connection.ended()
      self?.drop(way)
    }
  }
}

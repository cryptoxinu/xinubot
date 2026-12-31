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
public final class LinkTransport: RelayedTransport {
  /// How long nothing of a request may move, in either direction, before it is given up.
  static let patience: Duration = .seconds(20)
  /// A request that has no answer for so long puts the line in doubt (R-355, point 2). The request goes on.
  static let doubt: Duration = .seconds(4)
  /// A message with many large files is some hundred requests, and the host takes only so many streams at once. The
  /// others wait here, so that a word, a Stop and the open stream never wait behind them.
  static let uploads = 8
  private let turns = Slots(LinkTransport.uploads)

  private let line: LinkLine
  /// Makes one more like this one, by another plan.
  private let another: @Sendable (LinkPlan) -> LinkTransport
  private let network: any NetworkReport
  private let clock: any Clock<Duration>

  /// `secret` is this device's link key, or while pairing the one that the code gives. `others`: free relays that
  /// everybody knows, for a host that is on none of those that are known here. `choice`: else the one of the place.
  public init(
    to place: LinkPlace, secret: Data, carrier: any LinkCarrier, choice: LinkChoice? = nil,
    others: [String] = [], network: any NetworkReport = NetworkWatch(),
    clock: any Clock<Duration> = ContinuousClock()
  ) {
    self.network = network
    self.clock = clock
    line = LinkLine(
      to: place.id, by: LinkPlan(choice: choice ?? place.choice ?? .auto, relays: place.relays),
      secret: secret,
      carrier: carrier, others: others, clock: clock)
    another = { plan in
      LinkTransport(
        to: LinkPlace(id: place.id, relays: plan.relays), secret: secret, carrier: carrier,
        choice: plan.choice, others: others, network: network, clock: clock)
    }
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

  public var way: LinkWay { LinkWay(state) }

  public var wayChanges: AsyncStream<LinkWay> {
    let states = states
    let (stream, one) = AsyncStream.makeStream(
      of: LinkWay.self, bufferingPolicy: .bufferingNewest(1))
    let task = Task {
      for await state in states { one.yield(LinkWay(state)) }
      one.finish()
    }
    one.onTermination = { _ in task.cancel() }
    return stream
  }

  public func pinDaemon(_ publicKey: String) { line.pinDaemon(publicKey) }
  public func follow(_ plan: LinkPlan) { line.follow(plan) }
  public func apart(_ plan: LinkPlan) -> any Transport {
    let trial = another(plan)
    if let key = line.pinned { trial.pinDaemon(key) }
    return trial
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

  public func woke() { line.woke() }
  public func rested() { line.rested() }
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
          try await opened.way.exchange(request, over: opened.http, to: file)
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
    let doubt = Task { [line, clock] in
      guard (try? await clock.sleep(for: Self.doubt)) != nil else { return }
      line.doubt(opened.way)
    }
    defer {
      doubt.cancel()
      opened.way.requests.leave()
    }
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
      if error as? LinkError == .noAnswer { line.mistrust(opened.way) }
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
    if let way, case LinkError.cut = error, case .notListed(let word)? = await way.end(clock) {
      return TransportError.notListed(word: word)
    }
    return switch error as? LinkError {
    case .noAnswer where way == nil, .notBuilt: TransportError.unreachable
    case .notListed(let word): TransportError.notListed(word: word)
    default: TransportError.hostSilent
    }
  }
}

extension LinkWay {
  init(_ state: LinkState) {
    self =
      switch state {
      case .direct: .direct
      case .own: .own
      case .free: .free
      case .none: .none
      }
  }
}

/// Holds one connection to the host and makes a new one when that is needed.
final class LinkLine: Sendable {
  /// How long the present connection has to show that it lives before another one is dialled beside it.
  static let question: Duration = .seconds(1)
  /// How long it has to be silent before it is left (R-355, point 2).
  static let silence: Duration = .seconds(3)
  /// When a second relay is asked, where the first has not answered yet and nothing was lost (13.18).
  static let second: Duration = .seconds(2.5)
  /// How long the relay may be gone from under a connection before that counts as lost.
  static let gone: Duration = .seconds(1)
  /// Two seconds to notice, one to doubt, two left for the replacement to answer.
  static let look: Duration = .seconds(2)
  /// Before a daemon that has too many greetings at once is greeted again. It counts them by the second.
  static let busy: Duration = .milliseconds(700)
  /// A better one is looked for every five minutes.
  static let looksForBetter = 150
  /// Two full packets. The question whether a way lives is so large, and so is its answer, since a sick relay can pass
  /// small packets and lose large ones (R-355, point 2).
  static let fill = ["x-xinu-fill": String(repeating: "x", count: 2400)]

  /// A dialled way. It is never dialled a second time: after a loss the library waits up to 16 seconds between its own
  /// attempts, and a fresh endpoint does not (R-355, point 5).
  final class Way: Sendable {
    let endpoint: any LinkEndpoint
    let connection: any LinkConnection
    let relay: LinkRelay
    /// Everything that moves over it.
    let pulse = Pulse()
    let requests = Present()
    let signedBy = Mutex<String?>(nil)

    init(_ endpoint: any LinkEndpoint, _ connection: any LinkConnection, _ relay: LinkRelay) {
      self.endpoint = endpoint
      self.connection = connection
      self.relay = relay
    }

    /// The first greeting comes from the app. Later ones may come from the line itself.
    func exchange(_ request: WireRequest, over http: HttpStream, to file: BodyFile? = nil)
      async throws -> WireAnswer
    {
      var answer = try await http.exchange(request, to: file)
      if request.path == "/v1/hello" {
        answer.onVerifiedGreeting = { [weak self] key in
          self?.signedBy.withLock { $0 = key }
        }
      }
      return answer
    }

    func close() {
      connection.close(.done)
      endpoint.close()
    }

    /// How the connection ended, if it has or does in a moment. Nil while it goes on.
    func end(_ clock: any Clock<Duration>) async -> LinkClose? {
      let connection = connection
      return try? await limited(.milliseconds(500), clock) { await connection.ended() }
    }

    func state(isDirect: Bool) -> LinkState {
      isDirect ? .direct : relay.kind == .own ? .own : .free
    }
  }

  private typealias Dial = Once<Result<Way, any Error>>
  private struct State {
    var plan: LinkPlan
    var pinned: String?
    /// The app is in front.
    var watch: Task<Void, Never>?
    /// There was a connection before, so the next is wanted at once.
    var hadOne = false
    /// A better way is being tried.
    var isMoving = false
    var way: Way?
    var isDoubted = false
    /// So many requests on it had no answer in all their time.
    var silences = 0
    var dialling: Dial?
    /// Another one has taken their place, and requests on them have not ended yet.
    var leaving: [Way] = []
    var isClosed = false
  }

  /// `none` says nothing about the network of this device. The transport knows that.
  let state = Told(LinkState.none(.unreachable))
  private let host: LinkKey
  private let secret: Data
  private let carrier: any LinkCarrier
  private let others: [String]
  private let clock: any Clock<Duration>
  private let now: Mutex<State>

  var pinned: String? { now.withLock { $0.pinned } }
  func pinDaemon(_ key: String) { now.withLock { $0.pinned = key } }

  init(
    to host: LinkKey, by plan: LinkPlan, secret: Data, carrier: any LinkCarrier, others: [String],
    clock: any Clock<Duration>
  ) {
    self.host = host
    self.secret = secret
    self.carrier = carrier
    self.others = others
    self.clock = clock
    now = Mutex(State(plan: plan))
  }

  func close() {
    let ways = now.withLock { now in
      now.isClosed = true
      now.watch?.cancel()
      now.watch = nil
      defer { (now.way, now.leaving) = (nil, []) }
      return now.leaving + [now.way].compactMap(\.self)
    }
    for way in ways { way.close() }
    state.end()
  }

  /// The app is in front: what is open is asked at once, and then every few seconds, so that a dead line is noticed also
  /// where nobody waits for an answer.
  func woke() {
    doubt()
    now.withLock { now in
      guard now.watch == nil, !now.isClosed else { return }
      now.watch = Task { [weak self, clock] in
        Task { [weak self] in await self?.better() }
        var looks = 0
        while (try? await clock.sleep(for: Self.look)) != nil {
          guard let self else { return }
          self.doubt()
          looks += 1
          if looks % Self.looksForBetter == 0 || self.isElsewhere {
            Task { [weak self] in await self?.better() }
          }
        }
      }
    }
  }

  func rested() {
    now.withLock { now in
      now.watch?.cancel()
      now.watch = nil
    }
  }

  func follow(_ plan: LinkPlan) {
    let isNew = now.withLock { now in
      guard now.plan != plan else { return false }
      now.plan = plan
      return true
    }
    if isNew { Task { await self.better() } }
  }

  /// On a relay that the owner no longer wants, or that is none of the host's any more.
  private var isElsewhere: Bool {
    now.withLock { now in now.way.map { !now.plan.ways.contains($0.relay) } ?? false }
  }

  /// Takes the relay that comes first in the plan, once it has answered beside the present one (R-354, and R-355 point
  /// 3). What is under way on the present one ends there, so that no file is cut.
  private func better() async {
    let relays: [LinkRelay]? = now.withLock { now in
      guard let way = now.way, !now.isMoving, !now.isClosed, let first = now.plan.ways.first
      else { return nil }
      let isAllowed = now.plan.ways.contains(way.relay)
      // A direct connection costs nobody anything, over whichever relay it began.
      guard !isAllowed || way.relay.kind != first.kind && !way.connection.isDirect else {
        return nil
      }
      now.isMoving = true
      return isAllowed ? [first] : now.plan.ways
    }
    if let relays { _ = await move(over: relays) }
  }

  /// A request on it had no answer in all its time. Whatever it says to the question whether it lives: where another
  /// relay is allowed and the daemon answers over that, it takes over.
  func mistrust(_ way: Way) {
    // Before the caller hears of the silence: it may ask again at once, and that must not go over a dead line. A question
    // that is under way may have been answered before the line died, so its answer does not count any more.
    now.withLock { if $0.way === way { $0.silences += 1 } }
    doubt(way)
    let others: [LinkRelay] = now.withLock { now in
      guard now.way === way, !now.isMoving, !now.isClosed, !way.connection.isDirect else {
        return []
      }
      let others = now.plan.ways.filter { $0 != way.relay }
      now.isMoving = !others.isEmpty
      return others
    }
    guard !others.isEmpty else { return }
    Task {
      if await !self.move(over: others) { self.doubt(way) }
    }
  }

  /// Whoever calls it has set `isMoving`. False when none of them leads to the daemon.
  private func move(over relays: [LinkRelay]) async -> Bool {
    guard let new = try? await dial(over: relays, atOnce: true, isProven: true) else {
      now.withLock { $0.isMoving = false }
      return false
    }
    var old: Way?
    var isWanted = false
    // Whoever asks whether the present one lives, as at each opening, hears that first. Then this one takes its place:
    // given up here, it would be missed until the next look in five minutes.
    while true {
      let question = now.withLock { now -> Dial? in
        if let question = now.dialling, !now.isClosed, !Task.isCancelled { return question }
        now.isMoving = false
        old = now.way
        isWanted =
          now.dialling == nil && !now.isClosed && now.plan.ways.contains(new.relay)
          && old?.relay != new.relay
        return nil
      }
      guard let question else { break }
      _ = await question.wait()
    }
    if !isWanted || !take(new, insteadOf: old) { new.close() }
    return true
  }

  /// False when it came too late: the line was closed, or has another connection by now.
  private func take(_ way: Way, insteadOf old: Way?) -> Bool {
    let isTaken = now.withLock { now in
      guard !now.isClosed, now.way === old else { return false }
      if let former = now.way { now.leaving.append(former) }
      (now.way, now.isDoubted, now.hadOne) = (way, false, true)
      return true
    }
    guard isTaken else { return false }
    follow(way)
    if let old { leave(old) }
    return true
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
        self.now.withLock { if $0.dialling === dial { $0.dialling = nil } }
        dial.set(result)
      }
    }
    guard let result = await dial.wait() else { throw CancellationError() }
    return try result.get()
  }

  private func next() async throws -> Way {
    var way: Way
    while true {
      let (old, silences, hadOne) = now.withLock { ($0.way, $0.silences, $0.hadOne) }
      guard let old else {
        way = try await dial(isLoss: hadOne)
        break
      }
      way = try await judge(old)
      if way !== old { break }
      // Together, so that whoever hears of a silence from here on asks anew and does not join this question.
      let holds = now.withLock { now in
        guard now.way === old, now.silences == silences else { return false }
        (now.isDoubted, now.dialling) = (false, nil)
        return true
      }
      if holds { return old }
    }
    // The present one may have ended, or given way to a better one, while this one was dialled.
    let former = now.withLock { $0.way }
    if take(way, insteadOf: former) { return way }
    way.close()
    guard let present = now.withLock({ $0.isClosed ? nil : $0.way }) else { throw LinkError.cut }
    return present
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
        let new = try await self.dial(isLoss: true)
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

  /// Only a fresh greeting signed by the daemon proves a candidate. The paired app supplies its pinned key.
  private func lives(_ way: Way) async -> Bool {
    let clock = clock
    let answer: Bool? = try? await limited(Self.silence, clock) { [self] in
      while true {
        do {
          try await greet(way)
          return true
        } catch DaemonError.unsigned(let refusal) {
          // A busy daemon still answers. Its refusal proves life only on the line it already signed for.
          let key = way.signedBy.withLock { $0 }
          if let key, now.withLock({ $0.way === way && $0.pinned == key }) { return true }
          // Any other line is greeted again while it has time.
          guard refusal.code == .timeout else { return false }
          try await clock.sleep(for: Self.busy)
        }
      }
    }
    return answer == true
  }

  /// One greeting, with a number of its own.
  private func greet(_ way: Way) async throws {
    let stream = try await way.connection.open()
    defer { stream.abort(.done) }
    let http = HttpStream(stream: stream, pulse: Pulse())
    try await checkLinkGreeting(pinned: pinned) { request in
      var padded = request
      padded.headers.merge(Self.fill) { _, value in value }
      return try await way.exchange(padded, over: http)
    }
  }

  /// By the plan. After a loss all relays at once, and the first over which the daemon has answered; a relay that takes
  /// a connection need not pass anything on. A host that is on none of them may have moved to another free one (R-358).
  private func dial(isLoss: Bool) async throws -> Way {
    let plan = now.withLock { $0.plan }
    do {
      return try await dial(over: plan.ways, atOnce: isLoss, isProven: isLoss)
    } catch let error as LinkError where error == .away || error == .noAnswer {
      let known = Set(plan.relays.map(\.url))
      let others = others.filter { !known.contains($0) }.map { LinkRelay(kind: .free, url: $0) }
      guard plan.choice != .own, !others.isEmpty,
        let way = try? await dial(over: others, atOnce: true, isProven: true)
      else { throw error }
      return way
    }
  }

  /// Side by side, since a key that is not on a relay gives no answer for a long time. Without `atOnce` each waits for
  /// the one before it, for a while or until that has failed.
  private func dial(over relays: [LinkRelay], atOnce: Bool, isProven: Bool) async throws -> Way {
    let first = Once<Result<Way, any Error>>()
    let failures = Mutex<[any Error]>([])
    // Whoever waited for its turn while the line was closed asks only now.
    guard !now.withLock({ $0.isClosed }) else { throw LinkError.cut }
    guard !relays.isEmpty else { throw LinkError.noAnswer }
    var before: Once<Bool>?
    for relay in relays {
      let (turn, mine) = (before, Once<Bool>())
      before = mine
      Task {
        if !atOnce, let turn { _ = await turn.wait() }
        let timer = Task {
          if (try? await self.clock.sleep(for: Self.second)) != nil { mine.set(true) }
        }
        defer {
          timer.cancel()
          mine.set(true)
        }
        guard first.value == nil else { return }
        do {
          let way = try await self.dial(over: relay)
          if isProven { try await self.prove(way) }
          if !first.set(.success(way)) { way.close() }
        } catch {
          let all = failures.withLock {
            $0.append(error)
            return $0
          }
          // When the host itself sends this device away, no other relay leads any further.
          let isSentAway = if case LinkError.notListed = error { true } else { false }
          if isSentAway || all.count == relays.count { first.set(.failure(Self.best(all))) }
        }
      }
    }
    guard let result = await first.wait() else { throw CancellationError() }
    return try result.get()
  }

  /// Returns once the daemon has answered over it, and closes it otherwise. A host that sends this device away says so,
  /// and that is never taken for one that cannot be reached.
  private func prove(_ way: Way) async throws {
    if await lives(way) { return }
    let end = await way.end(clock)
    way.close()
    if case .notListed(let word)? = end { throw LinkError.notListed(word: word) }
    throw LinkError.noAnswer
  }

  private func dial(over relay: LinkRelay) async throws -> Way {
    let (carrier, secret, host) = (carrier, secret, host)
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
    Task { [weak self, clock] in
      for await isOn in way.endpoint.places() {
        guard self?.isPresent(way) == true else { return }
        if isOn { continue }
        try? await clock.sleep(for: Self.gone)
        // Its relay is gone, and nothing else carries it. A direct connection goes on without one.
        if !way.endpoint.isOnRelay, !way.connection.isDirect { self?.drop(way) }
      }
    }
    Task { [weak self] in
      for await isDirect in way.connection.ways() {
        guard let self, isPresent(way) else { break }
        state.set(way.state(isDirect: isDirect))
      }
      _ = await way.connection.ended()
      self?.drop(way)
    }
  }

  private func isPresent(_ way: Way) -> Bool { now.withLock { $0.way === way } }
}

import Foundation
import Observation
import XinuProtocol
import XinuSecurity
import XinuStore

/// Which relay may carry what finds no direct way, and the owner's choice between them (R-353 to R-355, R-363). The
/// choice is one for the installation: the daemon keeps it, and each device follows by itself.
@MainActor @Observable
public final class Connection {
  public enum Failure: Error, Equatable {
    /// Nothing was changed. What was open is open still.
    case noAnswer(LinkRelay.Kind)
    /// Somebody else changed it a moment ago, and `view` has what holds now.
    case changedMeanwhile
    case notLive
    /// The daemon says why not.
    case refused(String)
  }

  /// How long the daemon may take to prove itself over the new way (R-354).
  static let trial: Duration = .seconds(5)

  /// What the daemon said last. Nil before that, and with a daemon that knows no relays.
  public private(set) var view: LinkView?
  /// What carries the bytes now. Nil for a host that is found by a name.
  public private(set) var way: LinkWay?
  /// The choice that is being tried.
  public private(set) var trying: LinkChoice?

  /// The Mac's own key of the link. A relay of one's own lets nobody else be a host. It is no secret.
  public let hostKey: LinkKey?

  @ObservationIgnored private let engine: SyncEngine
  @ObservationIgnored private let line: (any RelayedTransport)?
  @ObservationIgnored private let transport: any Transport
  @ObservationIgnored private let clock: any Clock<Duration>
  /// Writes down what the daemon said, so that the next start finds the host, and can ask the owner without it.
  @ObservationIgnored private let keep: @Sendable (LinkView) async -> Void
  @ObservationIgnored private var plan: LinkPlan?
  @ObservationIgnored private var watching: Task<Void, Never>?
  /// How many events were heard. An answer that was on its way meanwhile may be older than the last one.
  @ObservationIgnored private var events = 0
  /// The sync stands still, as behind the cover of a held app or once the workspace is closed. Only whoever stopped it
  /// starts it again.
  @ObservationIgnored var isPaused = false

  init(
    engine: SyncEngine, transport: any Transport, identity: Identity, clock: any Clock<Duration>,
    keep: @escaping @Sendable (LinkView) async -> Void
  ) {
    self.engine = engine
    line = transport as? any RelayedTransport
    self.transport = transport
    self.clock = clock
    self.keep = keep
    way = line?.way
    if case .link(let place) = identity.place { hostKey = place.id } else { hostKey = nil }
    view = identity.link
    if let view { follow(view) }
  }

  /// Whether each byte costs the owner, as on mobile data.
  var isCostly: Bool { transport.isCostly }

  func open() async {
    await engine.whenLinkChanges { [weak self] view in await self?.heard(view) }
    await engine.whenLive { [weak self] in await self?.read() }
    guard let changes = line?.wayChanges else { return }
    watching = Task { [weak self] in
      for await way in changes { self?.way = way }
    }
  }

  func close() {
    isPaused = true
    watching?.cancel()
  }

  // MARK: What holds

  /// The daemon's present word. It counts whatever was known before, for a restored one begins again.
  public func read() async { await read(over: nil) }

  /// `other`: a way that was greeted a moment ago, since the present one may be the dead one. Asked a second time when
  /// the answer was lost, or when an event came while it was on its way.
  private func read(over other: (any Transport)?) async {
    for _ in 0..<2 {
      let before = events
      let data: Data? =
        if let other {
          try? await engine.read("/link", over: other, within: Self.trial, clock)
        } else { try? await engine.read("/link") }
      guard let data, let view = try? JSONDecoder().decode(LinkView.self, from: data),
        events == before
      else { continue }
      return await take(view)
    }
  }

  /// An event may be an old one that is read late, and then the answer to `read` puts it right.
  private func heard(_ view: LinkView) async {
    events += 1
    if view.rev >= self.view?.rev ?? view.rev { await take(view) }
  }

  private func take(_ view: LinkView) async {
    guard self.view != view else { return }
    self.view = view
    follow(view)
    await keep(view)
  }

  private func follow(_ view: LinkView) {
    let plan = LinkPlan(choice: view.choice, relays: view.relays)
    // A host that is on no relay yet says nothing of where it is found.
    guard let line, !view.relays.isEmpty, plan != self.plan else { return }
    self.plan = plan
    line.follow(plan)
  }

  // MARK: The owner's word

  /// The new way is dialled beside the old one and has to lead to the daemon first. The choice itself goes over it, so
  /// both ends have used it before it counts (R-354).
  public func choose(_ choice: LinkChoice) async throws {
    guard let view else { throw Failure.notLive }
    guard trying == nil, choice != view.choice else { return }
    trying = choice
    defer { trying = nil }
    let body: JSONObject = [
      "choice": .string(choice.rawValue), "rev": .integer(Int64(view.rev)),
    ]
    switch choice {
    case .own: try await send("PUT /link/choice", body, over: .own)
    case .free: try await send("PUT /link/choice", body, over: .free)
    default: try await send("PUT /link/choice", body, over: await wayOut())
    }
  }

  /// The first relay over which the daemon answers, when nothing is live: the choice that holds may name one that is down,
  /// and a change would never leave this device. Nil while the line itself will do, or when none answers.
  private func wayOut() async -> LinkRelay.Kind? {
    if await engine.isLive { return nil }
    for kind in [LinkRelay.Kind.free, .own] {
      if await leads(over: kind) { return kind }
    }
    return nil
  }

  /// 10 GB more over our relay, for this month alone. When nothing is left there, the question goes over the free relay
  /// and nothing else does (R-363).
  public func allowMore() async throws {
    guard let view, let spend = view.spend else { throw Failure.notLive }
    let body: JSONObject = [
      "month": .string(spend.month), "rev": .integer(Int64(view.rev)),
    ]
    try await send("POST /link/more", body, over: await engine.isLive ? nil : .free)
  }

  /// Whether this device gets through to the host over that relay now.
  public func leads(over kind: LinkRelay.Kind) async -> Bool {
    guard let other = apart(kind) else { return false }
    defer { other.close() }
    return (try? await engine.greet(over: other, within: Self.trial, clock)) != nil
  }

  private func apart(_ kind: LinkRelay.Kind) -> (any Transport)? {
    guard let line, let view,
      let plan = LinkPlan(choice: view.choice, relays: view.relays).only(kind)
    else { return nil }
    return line.apart(plan)
  }

  private func send(
    _ route: String, _ body: JSONObject, over kind: LinkRelay.Kind?
  ) async throws {
    let known = view?.rev
    let mutation = Mutation(kind: .other, route: route, body: body)
    var other: (any Transport)?
    if let kind, line != nil {
      guard let way = apart(kind) else { throw Failure.noAnswer(kind) }
      do { try await engine.greet(over: way, within: Self.trial, clock) } catch {
        way.close()
        throw Failure.noAnswer(kind)
      }
      other = way
    }
    defer { other?.close() }
    let data: Data
    do {
      data =
        if let other { try await engine.now(mutation, over: other) } else {
          try await engine.now(mutation)
        }
    } catch {
      // It may have been carried out, and only its answer was lost. Or somebody else was quicker, and this device did not
      // hear it because its way is gone: without the new `rev` no later choice would count either.
      await read(over: other)
      await retryUnlessLive()
      guard case DaemonError.refused(let body) = error, body.code == .conflict else {
        throw Failure.notLive
      }
      if view?.rev != known { throw Failure.changedMeanwhile }
      throw Failure.refused(body.message)
    }
    guard let new = try? JSONDecoder().decode(LinkView.self, from: data) else {
      throw DaemonError.unreadable
    }
    await take(new)
    // Without a line there was nothing to keep, and the new plan leads somewhere.
    await retryUnlessLive()
  }

  private func retryUnlessLive() async { if await !engine.isLive { await retry() } }

  /// Begins again, but never while the sync is paused. The app can be locked at each step that waits here, so this looks
  /// again after every one of them, which `engine.retry()` cannot.
  func retry() async {
    guard !isPaused else { return }
    await engine.stop()
    while !isPaused {
      await engine.start()
      guard isPaused else { return }
      await engine.stop()
    }
  }
}

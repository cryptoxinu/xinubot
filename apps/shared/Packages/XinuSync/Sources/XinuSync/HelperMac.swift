import Foundation
import Observation
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuVerify

/// This Mac as a helper of the owner's bot (L30, R-683): it shows one code, the owner's phone lets it in with one
/// signature, and from then on it is there for the host by itself, over the same link as the phones. It holds no key that
/// approves. What it may do is chosen on the phone and nowhere here.
@MainActor @Observable
public final class HelperMac {
  public enum State: Sendable, Equatable {
    /// It helps nobody.
    case alone
    case connecting, connected
    /// The host does not answer. It is tried again without anybody doing something.
    case away
    case noInternet
    /// What answers did not prove that it is the host of the pairing.
    case notVerified
    /// The clock of this Mac is wrong by so many seconds.
    case clock(Int)
    case tooOld(LinkState.TooOld)
    /// The owner has removed it. Nothing of the pairing is left here.
    case removed
    /// The pairing cannot be read or used, so only a new one helps.
    case unreadable
  }

  public private(set) var state: State = .alone
  /// The code that is shown now, and how far it is.
  public private(set) var offering: Offering?
  public var isPaired: Bool { loop != nil }

  private let name: String
  private let version: String
  private let identities: any IdentityStore
  private let vault: any KeyVault
  private let transport: Ways
  private let offers: OfferWays
  private let work: any HelperWork
  private let clock: any Clock<Duration>
  private let now: @Sendable () -> Date
  private var loop: Task<Void, Never>?
  private var nap: Task<Void, Never>?

  /// `vault` and `identities` belong to this pairing alone: what is in them goes with it.
  public init(
    name: String, version: String, identities: any IdentityStore, vault: any KeyVault,
    transport: @escaping Ways,
    place: @escaping @Sendable (_ secret: Data) async throws -> any OfferPlace,
    work: any HelperWork, clock: any Clock<Duration> = ContinuousClock(),
    now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.name = name
    self.version = version
    self.identities = identities
    self.vault = vault
    self.transport = transport
    offers = OfferWays(place: place, hasHost: { false })
    self.work = work
    self.clock = clock
    self.now = now
  }

  /// Goes on with the pairing that is there. What a pairing left that came to nothing goes away.
  public func start() {
    guard loop == nil, offering == nil else { return }
    do {
      guard let record = try identities.load() else { return }
      if let identity = record.identity { follow(identity) } else { try erase() }
    } catch { state = .unreadable }
  }

  /// The Mac woke, or its network is another one. What was open may be dead.
  public func woke() { nap?.cancel() }

  /// This app ends. The pairing stays.
  public func stop() async {
    await offering?.cancel()
    offering = nil
    loop?.cancel()
    nap?.cancel()
    await loop?.value
    loop = nil
  }

  // MARK: Pairing

  /// Shows a code that the owner's phone scans. Only a Mac that helps nobody does.
  public func offer() {
    guard loop == nil, offering == nil, state != .unreadable else { return }
    let offering = Offering(
      name: name, kind: .node, vault: vault, ways: offers, clock: clock, now: now,
      onKeys: { [weak self] in
        guard let self, self.offering === $0 else { throw PairingFailure.declined }
        try identities.save(.unpaired(to: $1))
      },
      onFailed: { [weak self] in
        guard let self, (try? vault.destroy($0)) != nil else { return }
        // When its keys cannot be removed the record stays, and the next start tries again.
        try? identities.clear()
      },
      onDone: { [weak self] in
        guard let self, self.offering === $0 else { throw PairingFailure.declined }
        try accept($1)
      })
    self.offering = offering
    offering.show()
  }

  public func endOffer() async {
    guard let ending = offering else { return }
    await ending.cancel()
    if offering === ending { offering = nil }
  }

  private func accept(_ identity: Identity) throws {
    try identities.save(.paired(identity))
    try? vault.destroy(allBut: [identity.keys])
    offering = nil
    follow(identity)
  }

  /// The owner ends it at this Mac. The phone shows it as away until it is removed there too.
  public func leave() async throws {
    await stop()
    try await work.forget()
    try erase()
    state = .alone
  }

  private func erase() throws {
    try vault.destroy(allBut: [])
    try identities.clear()
  }

  // MARK: The line

  private func follow(_ identity: Identity) {
    state = .connecting
    loop = Task { [weak self] in await self?.run(identity) }
  }

  private func run(_ identity: Identity) async {
    guard let signer = try? vault.signers(identity.keys).device,
      let secret = try? vault.linkSecret(identity.keys),
      let way = transport(identity.place, secret)
    else {
      state = .unreadable
      loop = nil
      return
    }
    defer { way.close() }
    let daemon = Daemon(
      transport: way, signer: signer, deviceId: identity.deviceId, daemonPub: identity.daemonPub,
      now: now)
    let paths = Task { [weak self] in
      for await path in way.pathChanges where path == .open { self?.woke() }
    }
    defer { paths.cancel() }
    var pauses = Pauses.helping
    while !Task.isCancelled {
      way.woke()
      var why = State.away
      do { try await connect(daemon, identity) } catch { why = await reason(error, daemon) }
      if Task.isCancelled { break }
      if state == .connected { pauses.reset() }
      if why == .removed {
        do {
          try await work.forget()
          try erase()
        } catch {
          state = .unreadable
          await rest(pauses.next())
          continue
        }
        (state, loop) = (.removed, nil)
        return
      }
      state = why
      await rest(pauses.next())
    }
  }

  private func connect(_ daemon: Daemon, _ identity: Identity) async throws {
    let epoch = identity.epoch
    _ = try await daemon.hello()
    let socket = try await daemon.stream("/node", epoch: epoch, after: 0)
    let system = ProcessInfo.processInfo.operatingSystemVersion
    try await HelperLine(socket, clock: clock).run(
      work, identity: identity,
      hello: NodeHelloParams(
        protocolVersion: ProtocolRange.own.max, appVersion: version,
        osVersion: "\(system.majorVersion).\(system.minorVersion).\(system.patchVersion)",
        challenge: UUID().uuidString),
      opened: { [weak self] in await self?.opened() })
  }
  private func opened() { state = .connected }

  /// Not all helpers and phones of a host that comes back call in the same moment.
  private func rest(_ pause: Duration) async {
    let nap = Task { [clock] in
      _ = try? await clock.sleep(for: pause * Double.random(in: 0.8...1.2))
    }
    self.nap = nap
    await withTaskCancellationHandler {
      await nap.value
    } onCancel: {
      nap.cancel()
    }
  }

  /// Only a word that the pinned key signed takes the pairing away.
  private func reason(_ error: any Error, _ daemon: Daemon) async -> State {
    switch error {
    case TransportError.noInternet, TransportError.signInPage: return .noInternet
    case TransportError.notListed(let word):
      return word.map(daemon.isGone) == true ? .removed : .away
    case DaemonError.notVerified: return .notVerified
    case DaemonError.clock(let seconds): return .clock(seconds)
    case DaemonError.tooOld(let side): return .tooOld(side)
    default: return await isRemoved(daemon) ? .removed : .away
    }
  }

  /// A line that was closed says nothing that is signed. An ordinary question does: no other one is open to this Mac.
  private func isRemoved(_ daemon: Daemon) async -> Bool {
    do {
      _ = try await daemon.send("GET", "/nodes")
    } catch DaemonError.refused(let body) { return body.code == .deviceRevoked } catch {}
    return false
  }
}

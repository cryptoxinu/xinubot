import Foundation
import Observation
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore
import XinuVerify

/// The app without its screens: paired or not, locked or open, and what happens at each change. Both apps use it.
@MainActor @Observable
public final class Client {
  public enum Phase {
    case starting
    case unpaired
    /// Content waits behind Face ID.
    case locked
    case open(Workspace)
    case broken
  }

  public static let awayLimit: TimeInterval = 5 * 60

  public private(set) var phase: Phase = .starting
  /// The app is not in front, so nothing may show in the app switcher.
  public private(set) var isCovered = false
  public private(set) var pairing: Pairing?
  /// Set after a wipe that the daemon asked for.
  public private(set) var wasRevoked = false

  @ObservationIgnored public let platform: Platform
  @ObservationIgnored private let identities: any IdentityStore
  @ObservationIgnored private let transport: @Sendable (String) -> (any Transport)?
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let now: @Sendable () -> Date
  @ObservationIgnored private var leftAt: Date?
  @ObservationIgnored private var asking = false
  /// Closing the Face ID prompt makes the app active again. That must not bring the next prompt.
  @ObservationIgnored private var hasAsked = false
  @ObservationIgnored private var watching: Task<Void, Never>?

  public init(
    platform: Platform, identities: any IdentityStore,
    transport: @escaping @Sendable (String) -> (any Transport)? = {
      URLSessionTransport(host: $0)
    }, clock: any Clock<Duration> = ContinuousClock(),
    now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.platform = platform
    self.identities = identities
    self.transport = transport
    self.clock = clock
    self.now = now
  }

  public func start() async {
    guard case .starting = phase else { return }
    watching = Task { [weak self, events = platform.session.events] in
      for await event in events { await self?.take(event) }
    }
    do {
      guard try identities.load() != nil else {
        phase = .unpaired
        return
      }
      phase = .locked
      await unlock()
    } catch { phase = .broken }
  }

  // MARK: Lock

  public func unlock() async {
    guard case .locked = phase, !asking else { return }
    asking = true
    hasAsked = true
    defer { asking = false }
    guard await platform.session.authenticateOwner(reason: "Open Xinu Bot") else { return }
    do { try await openWorkspace() } catch { phase = .broken }
  }

  private func openWorkspace() async throws {
    guard let identity = try identities.load(), let transport = transport(identity.host) else {
      phase = .unpaired
      return
    }
    let workspace = try Workspace(
      platform: platform, store: Store(platform.mirror.open()), identity: identity,
      transport: transport, clock: clock, now: now,
      onEpoch: { [weak self] in await self?.epochChanged($0) },
      onRevoked: { [weak self] in await self?.wipe(revoked: true) })
    leftAt = nil
    phase = .open(workspace)
    await workspace.open()
  }

  private func closeWorkspace() async {
    guard case .open(let workspace) = phase else { return }
    phase = .locked
    hasAsked = false
    await workspace.close()
    platform.mirror.lock()
  }

  func take(_ event: SessionEvent) async {
    switch event {
    case .inactive:
      // Face ID itself makes the app inactive for a moment.
      if !asking, !isSigning { isCovered = true }
    case .sleep:
      isCovered = true
      leftAt = leftAt ?? now()
      hasAsked = false
      if case .open(let workspace) = phase { await workspace.pauseSync() }
    case .active, .wake:
      await comeBack()
      isCovered = false
    case .locked: await closeWorkspace()
    case .unlocked: break
    }
  }

  private var isSigning: Bool {
    if case .open(let workspace) = phase { workspace.isAskingOwner } else { false }
  }

  private func comeBack() async {
    if let leftAt, now().timeIntervalSince(leftAt) >= Self.awayLimit { await closeWorkspace() }
    leftAt = nil
    switch phase {
    case .open(let workspace): await workspace.resumeSync()
    case .locked where !hasAsked: await unlock()
    default: break
    }
  }

  // MARK: Pairing

  public func beginPairing(_ reason: PairingReason) {
    pairing = Pairing(
      reason, vault: platform.keys, identities: identities, transport: transport, clock: clock,
      now: now, onDone: { [weak self] in try await self?.paired($0, before: $1, reason) })
  }

  public func endPairing() async {
    await pairing?.cancel()
    pairing = nil
  }

  private func paired(
    _ identity: Identity, before old: DeviceId?, _ reason: PairingReason
  ) async throws {
    wasRevoked = false
    if case .open(let workspace) = phase { await workspace.close() }
    if reason != .first {
      let store = try Store(platform.mirror.open())
      if reason == .afterRestore {
        try await store.setNeedsLedger(true)
      } else {
        try await store.becomeAnotherDevice()
      }
      try await store.askForSnapshot()
      try store.close()
    }
    try await openWorkspace()
    if reason == .newKeys, let old, case .open(let workspace) = phase {
      // It ends the old approval key too. Until the Mac has taken it, it waits in the outbox.
      try await workspace.outbox.enqueue(
        Mutation(kind: .other, route: "POST /devices/\(old)/revoke"))
    }
    pairing = nil
  }

  private func epochChanged(_ epoch: Int) {
    guard var identity = try? identities.load() else { return }
    identity.epoch = epoch
    try? identities.save(identity)
  }

  // MARK: Wipe

  /// Removes store, keys, files and notifications. The keys go first: without them nothing here can speak for the
  /// owner, whatever fails later.
  public func wipe(revoked: Bool = false) async {
    try? platform.keys.destroy()
    try? identities.clear()
    await platform.notifier.withdraw(platform.notifier.delivered())
    await platform.notifier.setBadge(0)
    if case .open(let workspace) = phase {
      phase = .unpaired
      try? await workspace.store.erase()
      // The engine may be the caller, so it is not waited for.
      Task { await workspace.close() }
    }
    try? platform.mirror.destroy()
    wasRevoked = revoked
    phase = .unpaired
  }
}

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
    /// The pairing has ended and what it left is being removed.
    case removing
    /// Something of it could not be removed. No new pairing begins before that is done.
    case notRemoved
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
    guard watching == nil else { return }
    watching = Task { [weak self, events = platform.session.events] in
      for await event in events { await self?.take(event) }
    }
    do {
      switch try identities.load() {
      case .paired(let identity):
        // Of a pairing that was cut off, or of the device id before this one. They speak for nobody.
        try? platform.keys.destroy(allBut: identity.keys)
        phase = .locked
        await unlock()
      case .leaving(let revoked): await remove(revoked)
      // A first pairing that was cut off may have left keys. Nothing else may be here without a pairing either.
      case nil: await remove(false)
      }
    } catch { phase = .broken }
  }

  // MARK: Lock

  public func unlock() async {
    guard case .locked = phase, !asking else { return }
    asking = true
    hasAsked = true
    defer { asking = false }
    guard await platform.session.authenticateOwner(reason: "Open Xinu Bot") else { return }
    do { try await openWorkspace() } catch {
      if case .locked = phase { phase = .broken }
    }
  }

  private func openWorkspace(former: DeviceId? = nil) async throws {
    guard let identity = try identities.identity(), let transport = transport(identity.host) else {
      throw KeyVaultError.noKeys
    }
    let store = try Store(platform.mirror.open(identity.pairing), of: identity.pairing)
    try await store.speak(as: identity.deviceId, former: former, at: now().millis)
    let workspace = try Workspace(
      platform: platform, store: store, identity: identity, transport: transport, clock: clock,
      now: now, onEpoch: { [weak self] in await self?.epochChanged($0, for: identity.keys) },
      onRevoked: { [weak self] in await self?.revoked(identity.keys) })
    // A wipe may have begun while the store was opened.
    guard isPresent(identity.keys) else {
      await workspace.close()
      return
    }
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

  /// One pairing at a time, and a first one only where nothing of an earlier one is left. Returns whether it began.
  @discardableResult
  public func beginPairing(_ reason: PairingReason) -> Bool {
    guard pairing == nil else { return false }
    var current: Identity?
    switch (reason, phase) {
    case (.first, .unpaired): break
    case (.newKeys, .open), (.afterRestore, .open):
      current = try? identities.identity()
      guard current != nil else { return false }
    default: return false
    }
    pairing = Pairing(
      reason, current: current, vault: platform.keys, transport: transport, clock: clock, now: now,
      onDone: { [weak self] in try await self?.accept($1, from: $0) })
    return true
  }

  public func endPairing() async {
    guard let ending = pairing else { return }
    await ending.cancel()
    if pairing === ending { pairing = nil }
  }

  /// Both sides have said yes. Saving the identity is the one step that counts: before it nothing has changed, and
  /// after it the next opening does what is left, also when the app was ended in between.
  private func accept(_ identity: Identity, from pairing: Pairing) async throws {
    let present = try identities.load()
    guard self.pairing === pairing, follows(identity, present) else {
      throw PairingFailure.declined
    }
    var former: DeviceId?
    if case .paired(let old) = present { former = old.deviceId }
    try identities.save(.paired(identity))
    wasRevoked = false
    // An old key that stays belongs to a device that is about to be revoked. The next start tries again.
    try? platform.keys.destroy(allBut: identity.keys)
    if case .open(let workspace) = phase { await workspace.close() }
    do { try await openWorkspace(former: former) } catch {
      if isPresent(identity.keys) { phase = .broken }
    }
    self.pairing = nil
  }

  /// A first pairing follows on nothing. New keys follow on the same pairing with the same daemon.
  private func follows(_ identity: Identity, _ present: PairingRecord?) -> Bool {
    switch present {
    case nil: true
    case .paired(let old): old.pairing == identity.pairing && old.daemonPub == identity.daemonPub
    case .leaving: false
    }
  }

  /// A late word from an earlier link changes nothing.
  private func isPresent(_ keys: KeyRef) -> Bool { (try? identities.identity())?.keys == keys }

  private func epochChanged(_ epoch: Int, for keys: KeyRef) {
    guard isPresent(keys), var identity = try? identities.identity() else { return }
    identity.epoch = epoch
    // The snapshot names the epoch again, so a write that fails is made up for at the next one.
    try? identities.save(.paired(identity))
  }

  private func revoked(_ keys: KeyRef) async {
    if isPresent(keys) { await wipe(revoked: true) }
  }

  // MARK: Wipe

  /// Ends the pairing and removes keys, store, files and notifications. It needs no network. First the record says that
  /// the pairing is over, so a wipe that is cut off goes on at the next start.
  public func wipe(revoked: Bool = false) async {
    if case .removing = phase { return }
    // The second try of a removal that the daemon asked for.
    let revoked = revoked || (try? identities.load()) == .leaving(revoked: true)
    pairing?.abandon()
    pairing = nil
    let before = phase
    phase = .removing
    do { try identities.save(.leaving(revoked: revoked)) } catch {
      phase = .notRemoved
      if case .open(let workspace) = before { await workspace.close() }
      return
    }
    if case .open(let workspace) = before {
      // The engine is the caller when the daemon ended the pairing, so it is not waited for then.
      if !revoked { await workspace.pauseSync() }
      // The folder goes below. This empties the store also where that fails.
      try? await workspace.store.erase()
      let closing = Task { await workspace.close() }
      if !revoked { await closing.value }
    }
    await remove(revoked)
  }

  /// Each step can be done again. The keys go first: without them nothing here can speak for the owner.
  private func remove(_ revoked: Bool) async {
    phase = .removing
    await platform.notifier.withdraw(platform.notifier.delivered())
    await platform.notifier.setBadge(0)
    let steps: [() throws -> Void] = [
      { try self.platform.keys.destroy(allBut: nil) }, { try self.platform.mirror.destroy() },
    ]
    let failed = steps.count { (try? $0()) == nil }
    guard failed == 0, (try? identities.clear()) != nil else {
      phase = .notRemoved
      return
    }
    wasRevoked = revoked
    phase = .unpaired
  }
}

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
  static let noticeLimit: Duration = .seconds(3)

  public private(set) var phase: Phase = .starting
  /// The app is not in front, so nothing may show in the app switcher.
  public private(set) var isCovered = false
  public private(set) var pairing: Pairing?
  /// Set after a wipe that the daemon asked for.
  public private(set) var wasRevoked = false

  @ObservationIgnored public let platform: Platform
  @ObservationIgnored private let identities: any IdentityStore
  @ObservationIgnored private let transport: Ways
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let now: @Sendable () -> Date
  @ObservationIgnored private var leftAt: Date?
  @ObservationIgnored private var asking = false
  /// Closing the Face ID prompt makes the app active again. That must not bring the next prompt.
  @ObservationIgnored private var hasAsked = false
  @ObservationIgnored private var watching: Task<Void, Never>?
  /// The app left the screen and still sends what waits.
  @ObservationIgnored private var leaving: Task<Void, Never>?
  @ObservationIgnored private let carrier: UploadCarrier

  /// `carrier` is the one that `transport` gives to its ways, so that nothing is left in it when the pairing ends.
  public init(
    platform: Platform, identities: any IdentityStore,
    carrier: UploadCarrier = UploadCarrier(), transport: @escaping Ways,
    clock: any Clock<Duration> = ContinuousClock(),
    now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.platform = platform
    self.identities = identities
    self.carrier = carrier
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
      case .paired(let identity), .refreshing(let identity, _):
        // Of a refresh that was cut off, or of the device id before this one. They speak for nobody.
        if (try? platform.keys.destroy(allBut: identity.keys)) != nil {
          try? identities.save(.paired(identity))
        }
        phase = .locked
        await unlock()
      case .moving(_, let identity):
        // What the device keeps is moved when it is opened, and until then the record says so.
        try? platform.keys.destroy(allBut: identity.keys)
        phase = .locked
        await unlock()
      case .wiping(_, let revoked): await remove(revoked)
      // A first pairing that was cut off may have left keys. Nothing else may be here without a pairing either.
      case .unpaired, nil: await remove(false)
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
    let record = try identities.load()
    guard let identity = record?.identity, identity.isBound else { throw KeyVaultError.noKeys }
    // Without a way what is here can still be read, and the owner is asked to pair again.
    let secret = try? platform.keys.linkSecret(identity.keys)
    let transport = transport(identity.place, secret) ?? NoWay()
    var move: Store.Move?
    if case .moving(let before, _) = record {
      try platform.mirror.move(before.pairing, to: identity.pairing)
      move = Store.Move(from: before.pairing, device: identity.deviceId, epoch: identity.epoch)
    }
    let store = try Store(
      platform.mirror.open(identity.pairing), of: identity.pairing, moving: move)
    if move != nil { try identities.save(.paired(identity)) }
    try await store.speak(as: identity.deviceId, former: former, at: now().millis)
    let workspace = try Workspace(
      platform: platform, store: store, identity: identity, transport: transport, clock: clock,
      now: now, onEpoch: { [weak self] in await self?.epochChanged($0, for: identity.keys) },
      onRevoked: { [weak self] in await self?.revoked(identity.keys) },
      onSecret: { [weak self] in await self?.gaveSecret(identity.keys) })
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
    leaving?.cancel()
    phase = .locked
    hasAsked = false
    await workspace.close()
    platform.mirror.lock()
  }

  func take(_ event: SessionEvent) async {
    switch event {
    case .inactive:
      // Face ID itself makes the app inactive for a moment.
      guard !asking, !isSigning else { return }
      isCovered = true
      if case .open(let workspace) = phase { await workspace.left() }
    case .input:
      if case .open(let workspace) = phase { await workspace.touched() }
    case .sleep:
      isCovered = true
      leftAt = leftAt ?? now()
      hasAsked = false
      leave()
    case .active, .wake:
      await comeBack()
      isCovered = false
    case .locked: await closeWorkspace()
    case .unlocked: break
    }
  }

  /// So long a message still goes out after the app left the screen. Larger files the system carries on.
  static let lastWords: Duration = .seconds(25)

  /// Sends what waits, as far as the system gives time for it, and then stands still.
  private func leave() {
    guard case .open(let workspace) = phase, leaving == nil else { return }
    leaving = Task {
      let release = platform.session.stayAwake { self.leaving?.cancel() }
      await workspace.sendWhatWaits(within: Self.lastWords)
      await workspace.pauseSync()
      release()
      leaving = nil
    }
  }

  /// The system carried files up while the app was away, and gives it a moment. Their messages go now. A locked app
  /// stays locked, and sends them when it is opened.
  public func filesArrived() async {
    guard case .open(let workspace) = phase, leftAt != nil else { return }
    await leaving?.value
    guard leftAt != nil else { return }
    await workspace.resumeSync()
    leave()
    await leaving?.value
  }

  private var isSigning: Bool {
    if case .open(let workspace) = phase { workspace.isAskingOwner } else { false }
  }

  private func comeBack() async {
    leaving?.cancel()
    await leaving?.value
    if let leftAt, now().timeIntervalSince(leftAt) >= Self.awayLimit { await closeWorkspace() }
    leftAt = nil
    pairing?.woke()
    switch phase {
    case .open(let workspace):
      await workspace.resumeSync()
      await workspace.touched()
    case .locked where !hasAsked: await unlock()
    default: break
    }
  }

  // MARK: Pairing

  public enum PairingStart: Sendable {
    case begun
    /// Another pairing is under way.
    case busy
    /// This device belongs to a Mac, or is still being freed from one, or has not looked yet. Unpair first.
    case alreadyPaired
  }

  /// One pairing at a time, and a first one only where nothing of an earlier one is left.
  @discardableResult
  public func beginPairing(_ reason: PairingReason) -> PairingStart {
    guard pairing == nil else { return .busy }
    var current: Identity?
    var former: FormerMac?
    switch (reason, phase) {
    case (.first, .unpaired): break
    case (.newKeys, .open(let workspace)), (.afterRestore, .open(let workspace)):
      current = try? identities.identity()
      former = workspace.former
      guard current != nil else { return .alreadyPaired }
    default: return .alreadyPaired
    }
    pairing = Pairing(
      reason, current: current, former: former, vault: platform.keys, transport: transport,
      clock: clock, now: now,
      onKeys: { [weak self] in
        guard let self else { throw PairingFailure.declined }
        try willMake($1, for: $0)
      },
      onFailed: { [weak self] in self?.forget($0) },
      onDone: { [weak self] in try await self?.accept($1, from: $0) })
    return .begun
  }

  /// Written down before the first key is made, so that a start after a crash knows what is left over.
  private func willMake(_ keys: KeyRef, for pairing: Pairing) throws {
    guard self.pairing === pairing else { throw PairingFailure.declined }
    switch try identities.load() {
    case .unpaired, nil: try identities.save(.unpaired(to: keys))
    case .paired(let identity), .refreshing(let identity, _):
      guard identity.pairing == keys.pairing || pairing.reason == .afterRestore else {
        throw PairingFailure.alreadyPaired
      }
      try identities.save(.refreshing(identity, to: keys))
    case .moving, .wiping: throw PairingFailure.alreadyPaired
    }
  }

  /// A pairing came to nothing. When its keys cannot be removed the record stays, and the next start tries again.
  private func forget(_ keys: KeyRef) {
    guard !isPresent(keys), (try? platform.keys.destroy(keys)) != nil else { return }
    switch try? identities.load() {
    case .unpaired(let to) where to == keys: try? identities.clear()
    case .refreshing(let identity, let to) where to == keys: try? identities.save(.paired(identity))
    default: break
    }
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
    guard self.pairing === pairing, follows(identity, present, pairing.reason) else {
      throw PairingFailure.declined
    }
    var former = present?.identity?.deviceId
    if pairing.reason == .afterRestore, let before = present?.identity {
      try identities.save(.moving(from: before, to: identity))
      // The daemon knows by `rePair` which device this was. There is nothing left of it to revoke.
      former = nil
    } else {
      try identities.save(.paired(identity))
    }
    wasRevoked = false
    // An old key that stays belongs to a device that is about to be revoked. The next start tries again.
    try? platform.keys.destroy(allBut: identity.keys)
    if case .open(let workspace) = phase { await workspace.close() }
    do { try await openWorkspace(former: former) } catch {
      if isPresent(identity.keys) { phase = .broken }
    }
    self.pairing = nil
  }

  /// Only the keys that the record announced can become the present ones, and only for the same daemon, or for the one
  /// that proved to be its successor.
  private func follows(
    _ identity: Identity, _ present: PairingRecord?, _ reason: PairingReason
  ) -> Bool {
    switch present {
    case .unpaired(let keys): keys == identity.keys && identity.isBound
    case .refreshing(let old, let keys):
      keys == identity.keys && identity.isBound
        && (old.daemonPub == identity.daemonPub || reason == .afterRestore)
    case .paired, .moving, .wiping, nil: false
    }
  }

  /// A late word from an earlier link changes nothing.
  private func isPresent(_ keys: KeyRef) -> Bool { (try? identities.identity())?.keys == keys }

  private func epochChanged(_ epoch: Int, for keys: KeyRef) {
    // The snapshot names the epoch again, so a write that fails is made up for at the next one.
    note(keys) { $0.epoch = epoch }
  }

  private func gaveSecret(_ keys: KeyRef) { note(keys) { $0.gaveSecret = true } }

  private func note(_ keys: KeyRef, _ change: (inout Identity) -> Void) {
    guard isPresent(keys), let record = try? identities.load(), var identity = record.identity
    else { return }
    change(&identity)
    try? identities.save(record.with(identity))
  }

  private func revoked(_ keys: KeyRef) async {
    if isPresent(keys) { await wipe(revoked: true) }
  }

  // MARK: Wipe

  /// Ends the pairing and removes keys, store, files and notifications. It needs no network. First the record says that
  /// the pairing is over, so a wipe that is cut off goes on at the next start.
  public func wipe(revoked: Bool = false) async {
    if case .removing = phase { return }
    let record = try? identities.load()
    var (name, revoked) = (record?.identity?.pairing, revoked)
    // The second try of a removal.
    if case .wiping(let before, let wasRevoked) = record {
      (name, revoked) = (before, revoked || wasRevoked)
    }
    pairing?.abandon()
    pairing = nil
    let before = phase
    phase = .removing
    do { try identities.save(.wiping(name, revoked: revoked)) } catch {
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
    let steps: [() throws -> Void] = [
      { try self.platform.keys.destroy(allBut: nil) }, { try self.platform.mirror.destroy() },
    ]
    let failed = steps.count { (try? $0()) == nil }
    await carrier.drop()
    await removeNotices()
    guard failed == 0, (try? identities.clear()) != nil else {
      phase = .notRemoved
      return
    }
    wasRevoked = revoked
    phase = .unpaired
  }

  /// Those on the screen and those set for later. A service of the system shows them, and it can stand still: then they
  /// go as soon as it answers, and nobody waits for it.
  private func removeNotices() async {
    let (done, finish) = AsyncStream<Void>.makeStream()
    Task { [notifier = platform.notifier] in
      await notifier.withdraw(notifier.delivered() + notifier.pending())
      await notifier.setBadge(0)
      finish.finish()
    }
    let limit = Task { [clock] in
      try? await clock.sleep(for: Self.noticeLimit)
      finish.finish()
    }
    for await _ in done {}
    limit.cancel()
  }
}

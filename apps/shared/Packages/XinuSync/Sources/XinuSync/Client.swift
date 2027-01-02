import Foundation
import Observation
import Synchronization
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore
import XinuVerify

/// When the app closes by itself, beside the lock of the system. An iPhone locks itself soon. A Mac can stand open on a
/// desk, so there the app does not wait for that.
public struct LockRules: Sendable {
  /// So long without a touch of the owner. It does not run while the owner looks at something that goes on by itself.
  let idle: Duration?
  /// Before the device sleeps, and not some minutes after.
  let onSleep: Bool
  /// Whoever has unlocked the device is taken for the owner. The app asks once after its start, and coming back to it
  /// asks for nothing more: the first touch opens it. An iPhone goes from hand to hand while it is open.
  let trustsDevice: Bool

  public static let phone = LockRules(idle: nil, onSleep: false, trustsDevice: false)
  public static let mac = LockRules(idle: .seconds(5 * 60), onSleep: true, trustsDevice: true)
}

/// How this device hears what a bot wants of its owner while nobody looks at the app.
public enum NoticeWay: Sendable {
  /// Through Apple, also when the app was ended.
  case push
  /// Over a line that the app keeps open for as long as it runs. A Mac has no address at Apple.
  case line
}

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
  /// Nothing of it may show: the app is not in front, or the owner has yet to say that it is them.
  public var isCovered: Bool { isOutOfSight || isHeld }
  /// The app switcher can show a picture of it.
  private var isOutOfSight = false
  /// The device was locked or the app was left while the owner spoke in a call through it. The call goes on behind the
  /// cover. Nothing else does, and nothing is shown, before whoever comes back has proved that they are the owner.
  public var isHeld: Bool { if case .open = phase { mustAsk } else { false } }
  /// In front of the cover stands somebody who can be asked.
  public var asksOnCover: Bool { isHeld && !isOutOfSight }
  private var mustAsk = false
  public private(set) var pairing: Pairing?
  /// The other way in: this device shows a code.
  public private(set) var offering: Offering?
  /// Set after a wipe that the daemon asked for.
  public private(set) var wasRevoked = false
  /// The try-out on the Mac, over the open app.
  public private(set) var tryOut: Workspace?
  /// Why the last one closed by itself. Nil once another is opened.
  public private(set) var tryOutEnd: TryOutEnd?
  /// What the Mac said of the one that was opened last. It stays after its end, which is of that one alone.
  public private(set) var tryOutStatus: TryStatus?

  /// The lock (R-703). It does nothing where the daemon has none.
  public let lock: AppLock
  /// Whether the owner is home, as this phone tells it. Nil on a device that stays where it is.
  public private(set) var home: HomeDesk?

  @ObservationIgnored public let platform: Platform
  @ObservationIgnored let identities: any IdentityStore
  @ObservationIgnored private let transport: Ways
  @ObservationIgnored private let offers: OfferWays
  @ObservationIgnored private let locks: LockRules
  @ObservationIgnored private let noticeWay: NoticeWay
  @ObservationIgnored private var listening: NoticeLine?
  /// Ends when nothing more comes to the screen from the lines before this one.
  @ObservationIgnored private var silencing: Task<Void, Never>?
  /// The device is awake and the app does not end, so there is somebody to tell.
  @ObservationIgnored private var mayListen = true
  @ObservationIgnored let clock: any Clock<Duration>
  @ObservationIgnored let now: @Sendable () -> Date
  @ObservationIgnored private let setsUpVault: Bool
  @ObservationIgnored private var leftAt: Date?
  /// Rises whenever the app goes out of hand, so that a face from before that opens nothing after it.
  @ObservationIgnored private var partings = 0
  /// Rises whenever the app closes, also while it is closed already: then it may be on its way to be open.
  @ObservationIgnored private var closings = 0
  /// Ends when nobody touched the app for the time in `locks`.
  @ObservationIgnored private var idling: Task<Void, Never>?
  /// Something of the windows can be seen.
  @ObservationIgnored private var isSeen = true
  /// Of all apps this one has the keyboard.
  @ObservationIgnored private var isInFront = false
  /// The app was open since its start, so the owner was asked.
  @ObservationIgnored private var wasOpen = false
  /// Behind the lock, on a Mac that writes nothing to its disk, with what the daemon has not got yet.
  @ObservationIgnored private var resting: Workspace?
  @ObservationIgnored private var asking = false
  /// The owner ends the pairing here. The word of the Mac that it is over comes back on the way, and is no news then.
  @ObservationIgnored private var isLeaving = false
  /// Behind another app, or the screen is dark: the connection is closed, and what is sent opens it for a moment.
  @ObservationIgnored private var isAway = false
  /// So many things are on their way over it all the same: the answers of notices, and what waited when the app left.
  @ObservationIgnored private var carrying = 0
  /// Closing the Face ID prompt makes the app active again. That must not bring the next prompt.
  @ObservationIgnored private var hasAsked = false
  @ObservationIgnored private var watching: Task<Void, Never>?
  /// The app left the screen and still sends what waits.
  @ObservationIgnored private var leaving: Task<Void, Never>?
  @ObservationIgnored private let carrier: UploadCarrier
  /// The store is open at most once at a time.
  @ObservationIgnored private var storeTurn: Task<Void, Never>?
  /// Where the owner wants to go: a notice was tapped, or an address of the app. It waits here while the app is locked,
  /// and the open app takes it out.
  public var destination: AppLink?

  /// `carrier` is the one that `transport` gives to its ways, so that nothing is left in it when the pairing ends.
  public init(
    platform: Platform, identities: any IdentityStore,
    carrier: UploadCarrier = UploadCarrier(), transport: @escaping Ways, offers: OfferWays = .none,
    locks: LockRules = .phone, notices: NoticeWay = .push,
    clock: any Clock<Duration> = ContinuousClock(),
    now: @escaping @Sendable () -> Date = { Date() }, setsUpVault: Bool = VaultSetUp.isOn
  ) {
    self.platform = platform
    self.identities = identities
    self.carrier = carrier
    self.transport = transport
    self.offers = offers
    self.locks = locks
    noticeWay = notices
    self.clock = clock
    self.now = now
    lock = AppLock(clock: clock, now: now)
    self.setsUpVault = setsUpVault
    home = platform.home.map { watch in
      HomeDesk(watch, clock: clock, now: now) { [weak self] said in
        guard let self else { throw CancellationError() }
        try await tell(said)
      }
    }
  }

  public func start() async {
    guard watching == nil else { return }
    lock.heard((try? identities.identity())?.lock)
    watching = Task { [weak self, events = platform.session.events] in
      for await event in events { await self?.take(event) }
    }
    do {
      switch try identities.load() {
      case .paired(let identity), .refreshing(let identity, _):
        // Of a refresh that was cut off, or of the device id before this one. They speak for nobody.
        if (try? platform.keys.destroy(allBut: identity.allKeys)) != nil {
          try? identities.save(.paired(identity))
        }
        phase = .locked
        listen()
        await unlock()
      case .moving(_, let identity, _):
        // What the device keeps is moved when it is opened, and until then the record says so.
        try? platform.keys.destroy(allBut: identity.allKeys)
        phase = .locked
        listen()
        await unlock()
      case .wiping(_, let revoked): await remove(revoked)
      // A first pairing that was cut off may have left keys. Nothing else may be here without a pairing either.
      case .unpaired, nil: await remove(false)
      }
    } catch { phase = .broken }
  }

  // MARK: Lock

  /// `byCode`: the owner chose the code of the device instead of their face. That shows the bots and proves no order.
  public func unlock(byCode: Bool = false) async {
    if isHeld { return await letIn(byCode: byCode) }
    guard case .locked = phase, !asking else { return }
    asking = true
    hasAsked = true
    defer { asking = false }
    let parting = partings
    if !(locks.trustsDevice && wasOpen) {
      guard await isOwner(byCode: byCode) else { return }
    }
    // It was locked again while it asked, so this answer opens nothing.
    guard parting == partings else { return }
    await unlocked(since: parting)
  }

  /// Takes the cover off an app that was held during a call. It asks for what opens a locked one, and until then the sync
  /// stands still.
  private func letIn(byCode: Bool = false) async {
    guard isHeld, !isOutOfSight, !asking else { return }
    asking = true
    hasAsked = true
    defer { asking = false }
    let parting = partings
    if !(locks.trustsDevice && wasOpen) {
      guard await isOwner(byCode: byCode) else { return }
    }
    guard parting == partings else { return }
    // The call was over meanwhile, and the app closed with it.
    if case .locked = phase { return await unlocked(since: parting) }
    guard isHeld, case .open(let workspace) = phase else { return }
    mustAsk = false
    await workspace.resumeSync()
    guard parting == partings else { return }
    await tryOut?.resumeSync()
    await workspace.lockOpened()
    guard parting == partings else { return }
    waitForTouch()
    await inFront?.touched()
  }

  /// "Hang up" on the cover. That one order goes to the Mac and nothing beside it: nobody has proved that they are the
  /// owner, so the sync stands still, and whatever waits here goes on waiting.
  public func endHeldCall() async {
    guard isHeld, case .open(let workspace) = phase else { return }
    await workspace.hangsUp?()
  }

  /// The PIN of the owner, which only the Mac knows.
  public func unlock(pin: String) async -> PinTry {
    guard case .locked = phase, !asking else { return .failed }
    let parting = partings
    let said = try? await borrow { workspace, _ in
      guard await workspace.isLive(within: Self.pinReach, while: { true }) else {
        return PinTry.noLink
      }
      return await workspace.tryPin(pin)
    }
    guard said == .open else { return said ?? .failed }
    guard parting == partings else { return .failed }
    asking = true
    hasAsked = true
    defer { asking = false }
    await unlocked(since: parting)
    if case .open = phase { return .open }
    return .failed
  }

  private static let pinReach: Duration = .seconds(10)

  private func unlocked(since parting: Int) async {
    do { try await openWorkspace(since: parting) } catch {
      if case .locked = phase { phase = .broken }
    }
  }

  /// With a lock the look that opens the app opens its session too, so it is one. Whatever keeps that from working, the
  /// system asks as it does without a lock, and the app opens.
  private func isOwner(byCode: Bool) async -> Bool {
    if lock.isOn, !byCode, !offers.hasHost(), let identity = try? identities.identity(),
      (try? platform.keys.approvalState(identity.keys)) == .usable
    {
      let owner = LockOwner(
        vault: platform.keys, keys: identity.keys, deviceId: identity.deviceId,
        epoch: identity.epoch)
      switch await lock.open(owner, reason: "Open Xinu Bot") {
      case .yes: return true
      case .cancelled: return false
      case .notRecognised, .impossible: break
      }
    }
    // The system may show the app as active again after this, and that is no reason to ask once more.
    lock.hasAsked = true
    return await platform.session.authenticateOwner(reason: "Open Xinu Bot")
  }

  /// Opening takes a moment, and the app can be locked in it. Then nothing is shown, whatever was open by then is closed
  /// again, and whoever comes back is asked anew. `parting`: when the owner was asked, or paired this device.
  private func openWorkspace(former: DeviceId? = nil, since parting: Int) async throws {
    let closing = closings
    let isLate: @MainActor () -> Bool = { parting != self.partings || closing != self.closings }
    try await alone {
      do { try await self.openNow(former: former, isLate: isLate) } catch {
        guard isLate() else { throw error }
        self.staysClosed()
      }
    }
  }

  /// It was locked before anything of it was shown.
  private func staysClosed() {
    // One that rests behind the lock still needs it.
    if resting == nil { platform.mirror.lock() }
    switch phase {
    case .removing, .notRemoved: return
    default: break
    }
    guard (try? identities.identity())?.isBound == true else { return }
    phase = .locked
    (hasAsked, mustAsk) = (false, false)
    listen()
  }

  private func openNow(former: DeviceId?, isLate: @escaping @MainActor () -> Bool) async throws {
    // After each step that waited: what was true before it may not be any more.
    func goesOn() throws { if isLate() { throw CancellationError() } }
    if let workspace = resting {
      try goesOn()
      resting = nil
      show(workspace)
      // It may wait a while before its next try to reach the Mac.
      if !workspace.link.isLive { await workspace.retry() }
      // Whoever locks it from here on closes it too.
      guard isShown(workspace) else { return }
      await workspace.resumeSync()
      guard isShown(workspace) else { return }
      await workspace.lockOpened()
      guard isShown(workspace) else { return }
      return await workspace.touched()
    }
    let record = try identities.load()
    guard let identity = record?.identity, identity.isBound else { throw KeyVaultError.noKeys }
    let transport = way(of: identity)
    let store = try store(of: identity, record)
    do {
      try await store.speak(as: identity.deviceId, former: former, at: now().millis)
      try goesOn()
      await takeFromShelf(into: store, of: identity)
      try goesOn()
      try await store.dropOldMirror(at: now().millis)
      try goesOn()
    } catch {
      try? store.close()
      throw error
    }
    let workspace = try Workspace(
      platform: platform, store: store, identity: identity, identities: identities,
      transport: transport, earlier: identity.earlier.flatMap { watch($0, by: identity.keys) },
      clock: clock, now: now, setsUpVault: setsUpVault,
      onEpoch: { [weak self] in await self?.epochChanged($0, for: identity.keys) },
      onRevoked: { [weak self] in await self?.revoked(identity.keys) },
      onSecret: { [weak self] in await self?.gaveSecret(identity.keys) },
      onLink: { [weak self] in await self?.heard($0, for: identity.keys) },
      hasHost: offers.hasHost, lock: lock)
    // A wipe may have begun while the store was opened.
    guard isPresent(identity.keys) else {
      await workspace.close()
      return
    }
    show(workspace)
    listen()
    await workspace.lockOpened()
    guard isShown(workspace) else { return }
    await workspace.open()
  }

  private func isShown(_ workspace: Workspace) -> Bool {
    if case .open(let present) = phase { present === workspace } else { false }
  }

  private func show(_ workspace: Workspace) {
    leftAt = nil
    wasOpen = true
    mustAsk = false
    phase = .open(workspace)
    workspace.onWatched = { [weak self] in self?.waitForTouch() }
    workspace.onLine = { [weak self] in await self?.leftTheLine() }
    workspace.isInSight = isSeen
    waitForTouch()
  }

  // MARK: The try-out

  /// The owner looks at the try-out instead of the bots. It goes over the way of the open app, and what it says is kept
  /// for as long as it is open and nowhere on the disk. It is of the one copy that the Mac names now: when another one is
  /// there later, this visit is over, and nothing of it goes into that one.
  public func openTryOut() async throws {
    guard case .open(let real) = phase, tryOut == nil else { return }
    guard let identity = try identities.identity()?.inTryOut else { throw KeyVaultError.noKeys }
    let status = try await JSONDecoder().decode(TryStatus.self, from: real.read("/try"))
    guard status.state == .on, let copy = status.id else {
      (tryOutEnd, tryOutStatus) = (.gone, status)
      return
    }
    let quiet = platform.forTryOut
    let store = try Store(quiet.mirror.open(identity.pairing), of: identity.pairing)
    try await store.speak(as: identity.deviceId, former: nil, at: now().millis)
    let workspace = try Workspace(
      platform: quiet, store: store, identity: identity, identities: LentIdentity(identity),
      transport: LentWay(real: real.way), earlier: nil, clock: clock, now: now, setsUpVault: false,
      onEpoch: { _ in }, onRevoked: {}, onSecret: {}, onLink: { _ in }, tryOut: copy,
      onTryOutEnd: { [weak self] in await self?.tryOutEnded($0) })
    // The app may have closed, and another tap may have been faster.
    guard case .open(let present) = phase, present === real, tryOut == nil else {
      return await workspace.close()
    }
    tryOutEnd = nil
    tryOutStatus = status
    tryOut = workspace
    workspace.onWatched = { [weak self] in self?.waitForTouch() }
    // Nobody looks at the bots meanwhile, so what they want comes as a notice.
    await real.left()
    await workspace.open()
  }

  /// Back to the bots. The try-out itself stays on the Mac.
  public func closeTryOut() async {
    guard let workspace = tryOut else { return }
    tryOut = nil
    await workspace.close()
    if case .open(let real) = phase { await real.touched() }
  }

  private func tryOutEnded(_ end: TryOutEnd) {
    guard tryOut != nil else { return }
    tryOutEnd = end
    // Its engine is the caller, so that is not waited for.
    Task { await closeTryOut() }
  }

  private func watch(_ earlier: EarlierPairing, by keys: KeyRef) -> EarlierMacWatch? {
    guard now().millis - earlier.since < EarlierMacWatch.limit else {
      forget(earlier, by: keys)
      return nil
    }
    guard let transport = transport(earlier.place, earlier.linkSecret),
      let signer = try? platform.keys.signers(earlier.keys ?? keys).device
    else { return nil }
    if let choice = earlier.choice, case .link(let place) = earlier.place {
      (transport as? any RelayedTransport)?.follow(LinkPlan(choice: choice, relays: place.relays))
    }
    return EarlierMacWatch(
      daemon: Daemon(
        transport: transport, signer: signer, deviceId: earlier.deviceId,
        daemonPub: earlier.daemonPub, epoch: earlier.epoch, now: now)
    ) { [weak self] in self?.forget(earlier, by: keys) }
  }

  /// What was kept for the earlier Mac goes, a key of its own included. The next start removes one that stays.
  private func forget(_ earlier: EarlierPairing, by keys: KeyRef) {
    note(keys) { $0.earlier = nil }
    if let own = earlier.keys { try? platform.keys.destroy(own) }
  }

  /// New keys for the same Mac end nothing between the owner and the earlier one. That one knows only the old device key.
  private func kept(_ present: Identity) throws -> EarlierPairing? {
    guard var earlier = present.earlier, earlier.keys == nil else { return present.earlier }
    let own = KeyRef(for: present.pairing)
    try platform.keys.carry(from: present.keys, to: own)
    earlier.keys = own
    return earlier
  }

  /// Without a way what is here can still be read, and the owner is asked to pair again.
  func way(of identity: Identity) -> any Transport {
    transport(identity.place, try? platform.keys.linkSecret(identity.keys)) ?? NoWay()
  }

  /// The record says that the store still has to move until it has, for this can be cut off at any step and done again.
  private func store(of identity: Identity, _ record: PairingRecord?) throws -> Store {
    guard case .moving(let before, _, let isProven) = record else {
      return try Store(platform.mirror.open(identity.pairing), of: identity.pairing)
    }
    try platform.mirror.move(before.pairing, to: identity.pairing)
    let store = try Store(
      platform.mirror.open(identity.pairing), of: identity.pairing,
      moving: Store.Move(
        from: before.pairing, device: identity.deviceId, epoch: identity.epoch, isProven: isProven))
    try identities.save(.paired(identity))
    return store
  }

  /// Whether the owner is home, which a phone says also when it is locked.
  private func tell(_ said: HomeBook.Said) async throws {
    var body: JSONObject = [
      "clientOpId": .string(UUID().uuidString.lowercased()), "state": .string(said.word.rawValue),
      "at": .integer(Int64(said.at.millis)),
    ]
    if let home = said.home { body["home"] = .string(home) }
    let request = body
    try await direct { let _: Done = try await $0.call("POST", "/house/presence", request) }
  }

  /// Whether this device belongs to a server at all, which can be told without opening anything.
  var isPairedOutside: Bool { (try? identities.identity())?.isBound == true }

  /// Speaks to the server without the store, which a locked phone cannot read: that is how it is when its owner leaves,
  /// and when they touch a control on the locked screen.
  func direct<Answer: Sendable>(
    _ work: @MainActor (Daemon) async throws -> Answer
  ) async throws -> Answer {
    guard let identity = try identities.identity(), identity.isBound else {
      throw KeyVaultError.noKeys
    }
    let open = present
    let way = open?.way ?? self.way(of: identity)
    defer { if open == nil { Task { await way.close() } } }
    var daemon = Daemon(
      transport: way, signer: try platform.keys.signers(identity.keys).device,
      deviceId: identity.deviceId, daemonPub: identity.daemonPub, epoch: identity.epoch, now: now)
    daemon.spoken.max = try await daemon.hello()
    return try await work(daemon)
  }

  /// One after the other: two that open the store at the same moment would each see half of what the other does.
  func alone(_ work: @escaping @MainActor () async throws -> Void) async throws {
    let before = storeTurn
    let mine = Task {
      await before?.value
      try await work()
    }
    storeTurn = Task { _ = await mine.result }
    try await mine.value
  }

  // MARK: From a notice

  /// Whether the owner wants words on the notices of this device.
  public var showsWords: Bool { (try? identities.identity())?.previews == true }

  /// So long the system lets the app work after an answer on a notice.
  public static let answerLimit: Duration = .seconds(25)
  private static let sendLimit: Duration = .seconds(18)

  /// Puts into the outbox what the owner answered on a notice, or said on the Watch. A locked or closed app does it too:
  /// it opens the store for a moment, sends what is there and closes it again. Where the store cannot be opened, as on a
  /// phone that is locked, it goes past it (`Passing.swift`). It shows nothing and asks for no face, so nothing that has to
  /// be signed can go this way.
  ///
  /// `isKept` is called once it stands in the outbox, long before it is sent. Returns false when it could not reach the
  /// Mac in this time. Then it waits here and goes when the app is opened.
  public func carry(
    _ mutation: Mutation, id: UUID = UUID(), by way: OutsideWay = .notice,
    isKept: @escaping @MainActor () -> Void = {}
  ) async throws -> Bool {
    try await outcome(of: mutation, id: id, by: way, isKept: isKept) != .waits
  }

  /// The same, and what became of it.
  func outcome(
    of mutation: Mutation, id: UUID, by way: OutsideWay,
    isKept: @escaping @MainActor () -> Void = {}
  ) async throws -> Workspace.Outcome {
    guard mutation.kind != .decision else { throw WorkspaceError.cannotApprove }
    // One moment for the words and for the row that keeps them: what this device does meanwhile counts from the row.
    let time = now()
    let mutation = marked(mutation.said(at: time), by: way)
    if let workspace = present {
      return try await carry(mutation, id, way, at: time, over: workspace, isKept)
    }
    var (wasRevoked, isInOutbox, outcome) = (false, false, Workspace.Outcome.waits)
    let stands: @MainActor () -> Void = {
      isInOutbox = true
      isKept()
    }
    do {
      try await alone {
        if let workspace = self.present {
          outcome = try await self.carry(
            mutation, id, way, at: time, over: workspace, stands)
        } else {
          (wasRevoked, outcome) = try await self.carryQuietly(
            mutation, id, at: time, stands)
        }
      }
    } catch  where platform.shelf != nil && !isInOutbox {
      return try await pass(mutation, id, at: time, isKept) ? .arrived : .waits
    }
    if wasRevoked { await wipe(revoked: true) }
    return outcome
  }

  private func carry(
    _ mutation: Mutation, _ id: UUID, _ way: OutsideWay, at time: Date, over workspace: Workspace,
    _ isKept: @MainActor () -> Void
  ) async throws -> Workspace.Outcome {
    try await workspace.keep(mutation, as: id, at: time)
    isKept()
    guard isUnseen || resting === workspace else {
      // In front of the owner the app itself shows what waits. Someone who looks at the Watch does not see that.
      if way == .notice { return .arrived }
      guard workspace.link.isLive else { return .waits }
      return await workspace.outcome(of: id, within: Self.sendLimit)
    }
    carrying += 1
    await workspace.resumeForAMoment()
    let outcome = await workspace.outcome(of: id, within: Self.sendLimit)
    await carried(over: workspace)
    return outcome
  }

  /// Nobody sees the open app, and its connection is closed.
  private var isUnseen: Bool { isAway || isHeld }

  /// One of them has ended. The connection closes after the last, unless the owner is back.
  private func carried(over workspace: Workspace) async {
    carrying -= 1
    guard isUnseen, carrying == 0 else { return }
    await workspace.pauseSync()
    // Somebody came while it was closing.
    guard !isUnseen || carrying > 0, case .open(let present) = phase, present === workspace else {
      return
    }
    await workspace.resumeSync()
  }

  /// Also returns whether the daemon ended this pairing meanwhile.
  private func carryQuietly(
    _ mutation: Mutation, _ id: UUID, at time: Date, _ isKept: @escaping @MainActor () -> Void
  ) async throws -> (wasRevoked: Bool, outcome: Workspace.Outcome) {
    var outcome = Workspace.Outcome.waits
    let wasRevoked = try await quietly { workspace in
      try await workspace.keep(mutation, as: id, at: time)
      isKept()
      await workspace.open(isInFront: false)
      outcome = await workspace.outcome(of: id, within: Self.sendLimit)
    }
    return (wasRevoked, outcome)
  }

  /// The system woke the app for a moment and nobody looks at it: after a push, for its refresh, or when an answer on a
  /// notice has gone out. The work is done when the Mac is there soon. Returns false for the app in front, which keeps
  /// itself up to date.
  @discardableResult
  public func wake(
    within limit: Duration = .seconds(8), _ work: @escaping @MainActor (Workspace) async -> Void
  ) async -> Bool {
    if let workspace = present { return await wake(workspace, within: limit, work) }
    var (wasRevoked, isDone) = (false, true)
    // A phone that is locked cannot read what is kept here, and does it at the next wake.
    try? await alone {
      if let workspace = self.present {
        isDone = await self.wake(workspace, within: limit, work)
        return
      }
      wasRevoked = try await self.quietly { workspace in
        await workspace.open(isInFront: false)
        // The owner opens the app meanwhile, and waits for this to end.
        if await workspace.isLive(within: limit, while: { !self.asking }) { await work(workspace) }
      }
    }
    if wasRevoked { await wipe(revoked: true) }
    return isDone
  }

  private func wake(
    _ workspace: Workspace, within limit: Duration, _ work: @MainActor (Workspace) async -> Void
  ) async -> Bool {
    // One that goes on behind the lock is not in front of anybody either.
    let isUnseen = { self.isUnseen || self.resting === workspace }
    guard isUnseen() else { return false }
    carrying += 1
    await workspace.resumeForAMoment()
    if await workspace.isLive(within: limit, while: isUnseen) { await work(workspace) }
    await carried(over: workspace)
    return true
  }

  /// For work that was asked for outside the app: with the workspace that is open, or with one that is open for this
  /// alone. Nothing is shown and no face is asked for, so nothing can be signed. The second argument says whether it may
  /// still wait: the owner may open the app meanwhile, and that has to wait for the end of this.
  func borrow<Value: Sendable>(
    connects: Bool = true,
    _ work: @escaping @MainActor (Workspace, @escaping @MainActor () -> Bool) async throws -> Value
  ) async throws -> Value {
    if let workspace = present { return try await lend(workspace, connects, work) }
    var (wasRevoked, value) = (false, Value?.none)
    try await alone {
      if let workspace = self.present {
        value = try await self.lend(workspace, connects, work)
        return
      }
      wasRevoked = try await self.quietly { workspace in
        if connects { await workspace.open(isInFront: false) }
        value = try await work(workspace) { !self.asking }
      }
    }
    if wasRevoked { await wipe(revoked: true) }
    guard let value else { throw CancellationError() }
    return value
  }

  private func lend<Value: Sendable>(
    _ workspace: Workspace, _ connects: Bool,
    _ work: @MainActor (Workspace, @escaping @MainActor () -> Bool) async throws -> Value
  ) async throws -> Value {
    guard connects, isUnseen || resting === workspace else {
      return try await work(workspace) { true }
    }
    carrying += 1
    await workspace.resumeForAMoment()
    do {
      let value = try await work(workspace) { true }
      await carried(over: workspace)
      return value
    } catch {
      await carried(over: workspace)
      throw error
    }
  }

  /// Over a store that is open for this alone and closed again. Returns whether the daemon ended this pairing meanwhile.
  private func quietly(_ work: @MainActor (Workspace) async throws -> Void) async throws -> Bool {
    guard let record = try identities.load(), let identity = record.identity, identity.isBound
    else { throw KeyVaultError.noKeys }
    // Never two ways to the host at once.
    stopListening()
    defer { listen() }
    let transport = way(of: identity)
    let store = try store(of: identity, record)
    try await store.speak(as: identity.deviceId, former: nil, at: now().millis)
    await takeFromShelf(into: store, of: identity)
    let revoked = Mutex(false)
    let workspace = try Workspace(
      platform: platform, store: store, identity: identity, identities: identities,
      transport: transport, earlier: nil, clock: clock, now: now, setsUpVault: setsUpVault,
      onEpoch: { [weak self] in await self?.epochChanged($0, for: identity.keys) },
      onRevoked: { revoked.withLock { $0 = true } },
      onSecret: { [weak self] in await self?.gaveSecret(identity.keys) },
      onLink: { [weak self] in await self?.heard($0, for: identity.keys) }, lock: lock)
    do { try await work(workspace) } catch {
      await workspace.close()
      throw error
    }
    await workspace.close()
    platform.mirror.lock()
    return revoked.withLock { $0 }
  }

  /// A push that shows nothing: it takes notices away that were answered on another device.
  public func tookBack(_ body: PushBody) async {
    guard body.kind == PushReader.withdraw else { return }
    await platform.notifier.withdraw(answered: body.ids ?? [])
    await platform.notifier.withdraw(body.held ?? [])
    if let badge = body.badge { await platform.notifier.setBadge(badge) }
  }

  /// The one that is open, or that goes on behind the lock.
  var present: Workspace? {
    if case .open(let workspace) = phase { workspace } else { resting }
  }

  private func closeWorkspace() async {
    // One that is still being opened is not shown any more.
    closings += 1
    guard case .open(let workspace) = phase else { return }
    leaving?.cancel()
    phase = .locked
    (hasAsked, mustAsk) = (false, false)
    idling?.cancel()
    // Letting this Mac in would open it, and nobody is at it.
    if offering?.isFirst == false {
      offering?.abandon()
      offering = nil
    }
    // The first touch may come at once, and must not find the store half closed.
    try? await alone {
      await self.closeTryOut()
      // Nothing of it is on a disk, so what the daemon has not got yet would be gone with it.
      if !workspace.keepsData, await workspace.hasUnsent {
        // A wipe may have begun meanwhile.
        if case .locked = self.phase {
          self.resting = workspace
          if let stage = workspace.openSignIn { await workspace.dropSignIn(stage) }
          return await workspace.left()
        }
      }
      await workspace.close()
      self.platform.mirror.lock()
      if case .locked = self.phase { self.listen() }
    }
  }

  // MARK: The line of the notices

  /// On a Mac, open or closed, for as long as it is paired. An app that is open has a way to the host already, and the
  /// host knows this device by one key, so the line takes that one.
  func listen() {
    stopListening()
    let workspace = present
    guard noticeWay == .line, mayListen, let identity = try? identities.identity(),
      identity.isBound, let signer = try? platform.keys.signers(identity.keys).device
    else { return }
    let line = NoticeLine(
      daemon: Daemon(
        transport: workspace?.way ?? way(of: identity), signer: signer,
        deviceId: identity.deviceId, daemonPub: identity.daemonPub, epoch: identity.epoch, now: now
      ),
      isItsOwn: workspace == nil, files: platform.files, notifier: platform.notifier, clock: clock,
      preview: { [identities, pictures = workspace?.keepsData == true] in
        identities.preview($0, for: identity.keys, pictures: pictures)
      },
      isAttended: { [weak self] in await self?.isAttended ?? false },
      onRevoked: { [weak self] in await self?.revoked(identity.keys) })
    listening = line
    Task { await line.start() }
  }

  func stopListening() {
    guard let line = listening else { return }
    listening = nil
    silencing = Task { [silencing] in
      await line.stop()
      await silencing?.value
    }
  }

  /// The owner sits before the open app and sees there what a notice would say.
  private var isAttended: Bool {
    if case .open(let workspace) = phase, !isHeld { isSeen && workspace.isAttended } else { false }
  }

  /// The time begins anew at each touch, and stands still while the owner looks at something that goes on by itself.
  /// `isLast`: what was on its way when the time was over had one more.
  private func waitForTouch(isLast: Bool = false) {
    idling?.cancel()
    guard let limit = locks.idle, case .open(let workspace) = phase,
      !workspace.isOnTheLine,
      !(isSeen && (workspace.isWatched || tryOut?.isWatched == true))
    else { return }
    idling = Task { [weak self, weak workspace, clock] in
      guard (try? await clock.sleep(for: limit)) != nil, !Task.isCancelled else { return }
      // From here on it closes the app, and that must not end with the wait.
      self?.idling = nil
      if !isLast, workspace?.isSending == true || self?.tryOut?.isSending == true {
        self?.waitForTouch(isLast: true)
      } else {
        await self?.closeWorkspace()
      }
    }
  }

  private func windows(areSeen: Bool) {
    guard areSeen != isSeen else { return }
    isSeen = areSeen
    guard case .open(let workspace) = phase else { return }
    workspace.isInSight = areSeen
    tryOut?.isInSight = areSeen
    if workspace.isWatched || tryOut?.isWatched == true { waitForTouch() }
  }

  func take(_ event: SessionEvent) async {
    if event == .active { isInFront = true }
    if [.inactive, .behind, .sleep].contains(event) { isInFront = false }
    switch event {
    case .inactive:
      // Face ID itself makes the app inactive for a moment.
      guard !asking, !isSigning else { return }
      isOutOfSight = true
      await inFront?.left()
    case .input:
      lock.touched()
      // It closed by itself on an unlocked Mac, or the owner has just unlocked it.
      if case .locked = phase, locks.trustsDevice, wasOpen { return await unlock() }
      if isHeld {
        if locks.trustsDevice { await letIn() }
        return
      }
      waitForTouch()
      await inFront?.touched()
    case .sleep:
      isOutOfSight = true
      isAway = true
      leftAt = leftAt ?? now()
      hasAsked = false
      mayListen = false
      partings += 1
      lock.close()
      if await staysOnTheLine() { return stopListening() }
      if locks.onSleep { await closeWorkspace() } else { sendLastWords() }
      stopListening()
    case .behind: await inFront?.left()
    case .active:
      isAway = false
      // The system asks over the cover. What lies behind it stays there until the answer.
      if isHeld { isOutOfSight = false }
      await comeBack(asks: true)
      isOutOfSight = false
    case .wake:
      // The owner may be with another app, or not have unlocked the Mac yet. The question waits until they come here.
      isAway = false
      await comeBack(asks: false)
      isOutOfSight = false
    case .locked:
      partings += 1
      lock.close()
      if await !staysOnTheLine() { await closeWorkspace() }
    case .hidden:
      windows(areSeen: false)
      if case .open(let workspace) = phase { await workspace.left() }
    case .seen:
      windows(areSeen: true)
      if isInFront, !isHeld, case .open(let workspace) = phase { await workspace.touched() }
    case .unlocked: break
    }
  }

  /// Whoever puts the phone to their ear, or into a pocket, does not hang up. The sound goes on. The rest stands still
  /// behind the cover, as if it were closed: who comes back is asked first. False: nobody speaks in a call.
  private func staysOnTheLine() async -> Bool {
    guard case .open(let workspace) = phase, workspace.isOnTheLine else { return false }
    (mustAsk, hasAsked) = (true, false)
    await tryOut?.pauseSync()
    await workspace.pauseSync()
    // They may have come back, or hung up, while it was closing.
    if !workspace.isOnTheLine { await leftTheLine() }
    return true
  }

  /// Without the call nothing keeps a held app open any more.
  private func leftTheLine() async {
    guard mustAsk else { return waitForTouch() }
    await closeWorkspace()
  }

  /// What the owner looks at: the bots, or the try-out over them.
  private var inFront: Workspace? {
    if case .open(let workspace) = phase { tryOut ?? workspace } else { nil }
  }

  /// So long a message still goes out after the app left the screen. Larger files the system carries on.
  static let lastWords: Duration = .seconds(25)

  /// Sends what waits, as far as the system gives time for it, and then stands still. It is not called `leave`: in an
  /// async function that name means `leave(about:)`, which unpairs the device.
  private func sendLastWords() {
    guard case .open(let workspace) = phase, leaving == nil else { return }
    carrying += 1
    leaving = Task {
      let release = platform.session.stayAwake { self.leaving?.cancel() }
      await tryOut?.pauseSync()
      await workspace.sendWhatWaits(within: Self.lastWords)
      await carried(over: workspace)
      release()
      leaving = nil
    }
  }

  /// The system carried files up while the app was away, and gives it a moment. Their messages go now. A locked app
  /// stays locked, and sends them when it is opened.
  public func filesArrived() async {
    guard case .open(let workspace) = phase, isAway, !isHeld else { return }
    await leaving?.value
    guard isAway, !isHeld else { return }
    await workspace.resumeSync()
    sendLastWords()
    await leaving?.value
  }

  private var isSigning: Bool {
    if case .open(let workspace) = phase { workspace.isAskingOwner } else { false }
  }

  private func comeBack(asks: Bool) async {
    leaving?.cancel()
    await leaving?.value
    if let leftAt, now().timeIntervalSince(leftAt) >= Self.awayLimit,
      await !staysOnTheLine()
    {
      await closeWorkspace()
    }
    leftAt = nil
    if !mayListen {
      mayListen = true
      listen()
    }
    pairing?.woke()
    switch phase {
    case .open where mustAsk:
      if asks, !hasAsked { await letIn() }
    case .open(let workspace):
      await workspace.resumeSync()
      await tryOut?.resumeSync()
      if asks {
        waitForTouch()
        await inFront?.touched()
        askOnReturn(workspace)
      }
    case .locked where asks && !hasAsked: await unlock()
    default: break
    }
  }

  /// A phone goes from hand to hand, so with a lock it looks again who came back. The bots are there meanwhile, and an
  /// owner who puts the question away is asked at the next order and not before.
  private func askOnReturn(_ workspace: Workspace) {
    lock.touched()
    guard lock.isOn, !lock.isOpen, !lock.hasAsked, !locks.trustsDevice else { return }
    lock.hasAsked = true
    Task { await workspace.openLock(reason: "Open Xinu Bot") }
  }

  // MARK: Pairing

  public enum PairingStart: Sendable {
    case begun
    /// Another pairing is under way.
    case busy
    /// This device belongs to a Mac, or is still being freed from one, or has not looked yet. Unpair first.
    case alreadyPaired
  }

  /// One pairing at a time, and a first one only where nothing of an earlier one is left. A device that is paired says
  /// `newKeys`, and the code that is scanned decides what comes of it.
  /// `invitation`: from the one who runs the computer of a bot. It is for a device that belongs to nobody yet.
  @discardableResult
  public func beginPairing(
    _ reason: PairingReason, invitation: Invitation? = nil
  ) -> PairingStart {
    guard pairing == nil, offering == nil else { return .busy }
    var current: Identity?
    var former: FormerMac?
    switch (reason, phase) {
    case (.first, .unpaired): break
    case (.newKeys, .open(let workspace)):
      current = try? identities.identity()
      former = workspace.former
      guard current != nil else { return .alreadyPaired }
    default: return .alreadyPaired
    }
    pairing = Pairing(
      reason, invitation: invitation, current: current, former: former, vault: platform.keys,
      transport: transport,
      clock: clock, now: now,
      onKeys: { [weak self] in
        guard let self else { throw PairingFailure.declined }
        try willMake($1, for: $0)
      },
      onFailed: { [weak self] in self?.forget($0) },
      onDone: { [weak self] in try await self?.accept($1, from: $0) })
    return .begun
  }

  /// A Mac has no camera for a code. It shows its own, and a device that can approve scans that (L35, rule 2). One that
  /// is paired asks so for a new approval key, or to be let in again.
  @discardableResult
  public func beginOffer(name: String) -> PairingStart {
    guard pairing == nil, offering == nil else { return .busy }
    var before: PairedBefore?
    switch phase {
    case .unpaired: break
    case .open(let workspace):
      guard let identity = try? identities.identity() else { return .alreadyPaired }
      before = self.before(identity, workspace)
    default: return .alreadyPaired
    }
    let offering = Offering(
      name: name, before: before, vault: platform.keys, ways: offers, clock: clock, now: now,
      onKeys: { [weak self] in
        guard let self, self.offering === $0 else { throw PairingFailure.declined }
        if $0.isFirst { try note(firstKeys: $1) } else { try note($1, isMove: $0.reason.isMove) }
      },
      onFailed: { [weak self] in self?.forget($0) },
      onDone: { [weak self] in try await self?.accept($1, from: $0) })
    self.offering = offering
    offering.show()
    return .begun
  }

  /// On a live line the daemon knows this Mac, so only the right to approve is asked for anew.
  private func before(_ identity: Identity, _ workspace: Workspace) -> PairedBefore {
    var counts: (@MainActor (String) async -> Bool)?
    if workspace.link.isLive {
      counts = { [weak workspace] in await workspace?.counts(approvalKey: $0) ?? false }
    }
    return PairedBefore(
      identity: identity, mayApprove: workspace.hostMayApprove, counts: counts,
      isSuccessor: { [weak self] in
        await self?.isSuccessor(of: identity, at: $0, $1, by: $2) ?? false
      })
  }

  private func isSuccessor(
    of before: Identity, at place: LinkPlace, _ daemonPub: String, by linkSecret: Data
  ) async -> Bool {
    guard let way = transport(.link(place), linkSecret),
      let secret = try? platform.keys.continuitySecret(before.keys)
    else { return false }
    defer { way.close() }
    return (try? await Daemon.isSuccessor(way, daemonPub: daemonPub, secret: secret)) ?? false
  }

  public func endOffer() async {
    guard let ending = offering else { return }
    await ending.cancel()
    if offering === ending { offering = nil }
  }

  private func note(firstKeys keys: KeyRef) throws {
    switch try identities.load() {
    case .unpaired, nil: try identities.save(.unpaired(to: keys))
    case .paired, .refreshing, .moving, .wiping: throw PairingFailure.alreadyPaired
    }
  }

  private func accept(_ identity: Identity, from offering: Offering) async throws {
    let present = try identities.load()
    guard self.offering === offering, follows(identity, present, offering.reason) else {
      throw PairingFailure.declined
    }
    // What this Mac heard while the code was shown holds.
    let new = offering.isRenewal ? present?.identity?.with(keys: identity.keys) : nil
    try await become(new ?? identity, after: present, offering.reason)
    self.offering = nil
  }

  /// Written down before the first key is made, so that a start after a crash knows what is left over.
  private func willMake(_ keys: KeyRef, for pairing: Pairing) throws {
    guard self.pairing === pairing else { throw PairingFailure.declined }
    try note(keys, isMove: pairing.reason.isMove)
  }

  private func note(_ keys: KeyRef, isMove: Bool) throws {
    switch try identities.load() {
    case .unpaired, nil: try identities.save(.unpaired(to: keys))
    case .paired(let identity), .refreshing(let identity, _):
      guard identity.pairing == keys.pairing || isMove else {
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
    try await become(identity, after: present, pairing.reason)
    self.pairing = nil
  }

  private func become(
    _ identity: Identity, after present: PairingRecord?, _ reason: PairingReason
  ) async throws {
    var identity = identity
    if reason == .newKeys, let before = present?.identity {
      identity.earlier = try? kept(before)
    }
    var former = present?.identity?.deviceId
    if reason.isMove, let before = present?.identity {
      try identities.save(
        .moving(from: before, to: identity, isProven: reason == .afterRestore))
      // The restore ended every device from before it, and another daemon never had this one. There is nothing to revoke.
      former = nil
    } else {
      try identities.save(.paired(identity))
    }
    await begin(identity, former: former)
    home?.tellAnew()
  }

  /// The identity counts already. What is left can be done again at the next start.
  private func begin(_ identity: Identity, former: DeviceId?) async {
    let parting = partings
    (wasRevoked, isLeaving) = (false, false)
    lock.close()
    lock.heard(identity.lock)
    // An old key that stays belongs to a device that is about to be revoked. The next start tries again.
    try? platform.keys.destroy(allBut: identity.allKeys)
    await closeTryOut()
    if case .open(let workspace) = phase { await workspace.close() }
    do { try await openWorkspace(former: former, since: parting) } catch {
      if isPresent(identity.keys) { phase = .broken }
    }
  }

  /// Only the keys that the record announced can become the present ones, and only for the same daemon, or for the one
  /// that proved to be its successor, or for the one where the owner begins anew.
  private func follows(
    _ identity: Identity, _ present: PairingRecord?, _ reason: PairingReason
  ) -> Bool {
    switch present {
    case .unpaired(let keys): keys == identity.keys && identity.isBound
    case .refreshing(let old, let keys):
      keys == identity.keys && identity.isBound
        && (old.daemonPub == identity.daemonPub || reason.isMove)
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

  private func heard(_ link: LinkView, for keys: KeyRef) {
    note(keys) {
      $0.link = link
      if case .link(let place) = $0.place, !link.relays.isEmpty {
        $0.place = .link(LinkPlace(id: place.id, relays: link.relays))
      }
    }
  }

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

  /// How many things in the vault can be seen on this device alone, so that the owner knows it before it goes. Without the
  /// Mac it is not known, which is nil.
  public func seenOnlyHere() async -> Int? {
    guard case .open(let workspace) = phase, workspace.link.isLive, let desk = workspace.secrets,
      let own = desk.ownDevice
    else { return nil }
    return await desk.seenOnly(on: own)
  }

  /// "Unpair". The Mac hears it first, so that it forgets this device and where its notices went. Where it cannot be
  /// reached, or does not take it, this device goes all the same: the owner may be about to give it away.
  ///
  /// Gives the devices that only this one could still be asked about (R-541). Then nothing has happened yet, and the
  /// next call says of them what the owner said.
  public func leave(about: [WhoseDevice] = []) async -> [OpenDevice] {
    if case .open(let workspace) = phase, workspace.link.isLive || workspace.link == .connecting {
      isLeaving = true
      do { try await workspace.leave(about: about) } catch DaemonError.refused(let body) {
        isLeaving = false
        if !body.whoseFirst.isEmpty { return body.whoseFirst }
        // Another device was faster with an answer. What is open now is asked anew.
        if !about.isEmpty { return await leave() }
      } catch {}
    }
    await wipe()
    return []
  }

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
    offering?.abandon()
    (pairing, offering) = (nil, nil)
    let before = present
    resting = nil
    lock.close()
    lock.heard(nil)
    phase = .removing
    do { try identities.save(.wiping(name, revoked: revoked)) } catch {
      phase = .notRemoved
      stopListening()
      await before?.close()
      return
    }
    stopListening()
    await closeTryOut()
    if let workspace = before {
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
      { try self.platform.keys.destroy(allBut: []) }, { try self.platform.mirror.destroy() },
      { try self.identities.noticePictures?.clear() }, { try self.platform.shelf?.clear() },
    ]
    let failed = steps.count { (try? $0()) == nil }
    await carrier.drop()
    await platform.alarms?.forget()
    home?.forget()
    await removeNotices()
    guard failed == 0, (try? identities.clear()) != nil else {
      phase = .notRemoved
      return
    }
    wasRevoked = revoked && !isLeaving
    phase = .unpaired
  }

  /// The app on the Mac ends, and with it all that it shows outside its window.
  public func quit() async {
    mayListen = false
    lock.close()
    stopListening()
    await removeNotices()
    await closeWorkspace()
    let before = resting
    resting = nil
    await before?.close()
  }

  /// Those on the screen and those set for later. A service of the system shows them, and it can stand still: then they
  /// go as soon as it answers, and nobody waits for it.
  private func removeNotices() async {
    let (done, finish) = AsyncStream<Void>.makeStream()
    Task { [notifier = platform.notifier, silencing] in
      await silencing?.value
      await notifier.unregister()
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

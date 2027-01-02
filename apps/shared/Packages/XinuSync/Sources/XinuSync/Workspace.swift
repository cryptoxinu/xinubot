import Foundation
import Observation
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore
import XinuVaultBox
import XinuVerify

public enum WorkspaceError: Error, Equatable {
  case tooLarge
  /// One message has more bytes than the daemon takes.
  case messageTooLong(Int)
  /// This device has no approval key, or its key died with a change of the enrolled face.
  case cannotApprove
  /// Nobody signs in a try-out (R-569).
  case onlyTryOut
  /// The owner closed Face ID. Nothing was signed.
  case notSigned
  /// The owner put the question for their face or finger away. The words are where they were.
  case notOpened
  /// What was signed changed or was answered while Face ID was asked. The signature is gone.
  case askedNoLonger
  case wrongBytes
}

/// Everything the screens need while the app is paired and open. No screen gets a key: signing goes through `decide`,
/// `renew` and `submit`, and each shows Face ID.
@MainActor @Observable
public final class Workspace {
  public nonisolated static let largestFile = 50 * 1024 * 1024
  /// So long after the last touch the daemon hears that nobody is there.
  static let idleAfter: Duration = .seconds(60)
  /// One message as it is sent, files not counted.
  public static let largestMessage = 1_000_000
  /// Room for the revision and the id of the operation.
  private static let messageMargin = 128

  public nonisolated let store: Store
  /// The notices of the system.
  public nonisolated let notices: any Notifier
  /// Its alarms. Nil on a device that has none.
  public nonisolated let alarms: (any AlarmSetter)?
  public let ownerState: OwnerState
  public let outbox: any Outbox
  public let live: LiveTexts
  public let connection: Connection
  /// The owner's own numbers of Apple Health, and the switch for them.
  public let healthDays: HealthDays
  public let news: News
  /// What still holds everything back after the owner's last word on a pause, in the words of the Mac. Nil: nothing.
  public private(set) var stillHeld: String?
  /// What the stream says of the house.
  public let house: HouseFeed
  /// What is said in the calls that run now.
  public let calls: CallFeed
  /// Whether this phone may say roughly where it is.
  public let nearMe: NearMe
  /// How far the files of waiting messages are.
  public let shares: UploadShares
  /// Nil when no restored Mac took over, or when nothing is to be asked about the one before it any more.
  public let earlier: EarlierMacWatch?
  public let deviceId: DeviceId
  /// It shows the try-out on the Mac, and not the owner's bots.
  public nonisolated let isTryOut: Bool
  /// The vault. It is there for as long as the workspace.
  public private(set) var secrets: VaultDesk!
  public private(set) var link: LinkState = .connecting
  public private(set) var lastContact: Date?
  /// Whether this device can sign what permits something, and if not, why.
  public private(set) var approving: Approving
  public var canApprove: Bool { approving == .yes }
  /// The owner signed that a Mac with Xinu Host on it may approve, as far as this app has heard it.
  private(set) var hostMayApprove = false
  /// While the owner is still asked about this device: where they answer.
  @ObservationIgnored private var sayFirst: String?
  /// New devices of which the daemon takes no "It was me" from this one, and why. A "no" it always takes.
  public private(set) var notByMe: [DeviceId: String] = [:]
  @ObservationIgnored private let hasHost: @MainActor @Sendable () -> Bool
  /// Xinu Host is on this very Mac, so what lies in a folder here can be read there too.
  public var isOnHost: Bool { hasHost() }
  /// Only the demo daemon accepts a folder until the importer passes its release checks.
  public var takesAssistants: Bool {
    #if DEBUG
      usesFakeTransport
    #else
      false
    #endif
  }
  @ObservationIgnored private var isLookingForHost = false
  /// The Face ID prompt of a signature is up. It makes the app inactive for a moment.
  @ObservationIgnored var isAskingOwner = false
  /// Nil in a try-out, where nobody signs and nothing is done.
  public let lock: AppLock?
  /// An owner can always inspect and stop an existing order. Signing waits for the joint review.
  public let textOrders: TextOrders
  public var textSigning: TextOrders? { textOrders.signingEnabled && !isTryOut ? textOrders : nil }

  /// The stage of a sign-in at a site that still waits for something of this device (`SiteSignIn.swift`).
  @ObservationIgnored var openSignIn: String?

  @ObservationIgnored public let now: @Sendable () -> Date
  /// `VaultSetUp.isOn`, except in tests and the demo.
  @ObservationIgnored public let setsUpVault: Bool
  @ObservationIgnored let engine: SyncEngine
  @ObservationIgnored let uploads: Uploads
  @ObservationIgnored let vault: any KeyVault
  @ObservationIgnored let keys: KeyRef
  /// The key of Xinu Host from the QR code, under which it says whom the vault may be closed for.
  @ObservationIgnored let hostSignPub: String?
  @ObservationIgnored let daemonPub: String
  @ObservationIgnored private let identities: any IdentityStore
  @ObservationIgnored private let ownNotices: OwnNotices
  @ObservationIgnored private var lastNoticeChange: Task<Void, Never>?
  @ObservationIgnored private let buildEnds: Date?
  /// The person has not read yet who runs the computer of their bots. No page but that one is shown.
  public var awaitsNotice: Bool { !isTryOut && (link == .noticeWaits || noticeIsOpen) }
  private var noticeIsOpen: Bool
  /// Who runs the computer of the bots, when that is somebody else. Nil: it is the owner's own Mac.
  public private(set) var hostedBy: String?
  /// False on a Mac whose disk is not encrypted: what is here goes when the app closes.
  public let keepsData: Bool
  /// What the daemon has as the address of this device since the app was opened.
  @ObservationIgnored private var registered: PushRegistration?
  @ObservationIgnored private var registering: Task<Void, Never>?
  @ObservationIgnored private var registersAgain = false
  /// Called on each connection, also after a snapshot, for which the link never says that it was away.
  @ObservationIgnored public var onLive: (@MainActor @Sendable () async -> Void)?
  /// It never opens again. What was on its way to it may still arrive.
  @ObservationIgnored private(set) var isClosed = false
  /// Its pairing has ended, or another workspace has taken its place. Nothing of it may be written anywhere any more.
  public var isOver: Bool { isClosed }
  /// Whether the system lets the app show notices.
  public private(set) var noticePermission: NoticePermission = .notAsked
  /// Whether notices on this device have the bot's name and words. Off at the start (S2).
  public private(set) var showsPreviews: Bool
  /// What the owner has to hear about the log of all that was done.
  public private(set) var auditNote: AuditNote?
  /// Devices that came since this one looked last, until the owner says whether they know them.
  public var newDevices: [DeviceRecord] { arrived.filter { asked[$0.id] != .open } }
  /// The standing permissions as the Mac last said them. They are here also when it cannot be reached.
  public internal(set) var permissions: StandingGrants?
  /// Those that the owner took back here, until the Mac has heard it.
  public internal(set) var takenBack: [GrantId: OutboxState] = [:]
  /// Those that the Mac ended since the app was opened. An answer that was on its way meanwhile may still have one.
  @ObservationIgnored var endedPermissions: Set<GrantId> = []
  var arrived: [DeviceRecord] = []
  /// Where a card asks about one, that card is enough.
  private var asked: [DeviceId: CardState] = [:]
  func hasAnswered(_ device: DeviceId) -> Bool { asked[device] == .resolved }
  var arrivals: [DeviceId: Millis]
  /// The last notice that the owner asked for here, by card.
  public internal(set) var notified: [CardId: CardNotice] = [:]
  /// The owner touched the app in the last minute, and it is in front.
  public private(set) var isAttended = false
  /// Some part of a window can be seen. What nobody can see asks the Mac for nothing.
  public internal(set) var isInSight = true
  /// The way to the host. Whoever else needs one uses this, as the host knows this device by one key.
  @ObservationIgnored let way: any Transport
  @ObservationIgnored private let session: any SessionGuard
  @ObservationIgnored private let links: any LinkOpener
  /// The last entry of the log that this device had seen when it was paired or started.
  @ObservationIgnored let auditSeen: Int?
  /// Nil when the daemon has it.
  @ObservationIgnored private let secret: Secret?
  @ObservationIgnored let clock: any Clock<Duration>
  /// When the last thing at home was asked for.
  @ObservationIgnored var lastTap = ContinuousClock.now
  @ObservationIgnored private var watching: [Task<Void, Never>] = []
  @ObservationIgnored private var idling: Task<Void, Never>?
  @ObservationIgnored private var talks: [ThreadId: AnyObject] = [:]

  init(
    platform: Platform, store: Store, identity: Identity, identities: any IdentityStore,
    transport: any Transport, earlier: EarlierMacWatch?, clock: any Clock<Duration>,
    now: @escaping @Sendable () -> Date, setsUpVault: Bool,
    onEpoch: @escaping @Sendable (Int) async -> Void,
    onRevoked: @escaping @Sendable () async -> Void,
    onSecret: @escaping @Sendable () async -> Void,
    onLink: @escaping @Sendable (LinkView) async -> Void,
    hasHost: @escaping @MainActor @Sendable () -> Bool = { false }, lock: AppLock? = nil,
    tryOut: String? = nil,
    onTryOutEnd: @escaping @Sendable (TryOutEnd) async -> Void = { _ in }
  ) throws {
    let isTryOut = tryOut != nil
    self.isTryOut = isTryOut
    self.lock = isTryOut ? nil : lock
    let signers = try platform.keys.signers(identity.keys)
    self.store = store
    way = transport
    self.earlier = earlier
    self.now = now
    self.setsUpVault = setsUpVault
    vault = platform.keys
    keys = identity.keys
    hostSignPub = identity.hostSignPub
    daemonPub = identity.daemonPub
    self.identities = identities
    buildEnds = platform.buildEnds
    keepsData = platform.mirror.persistent
    showsPreviews = identity.previews == true
    ownNotices = OwnNotices(
      notifier: platform.notifier,
      showsWords: { (try? identities.identity())??.previews == true })
    auditNote = identity.auditNote
    noticeIsOpen = identity.awaitsNotice == true
    hostedBy = identity.hostedBy
    arrivals = identity.arrivals ?? [:]
    session = platform.session
    links = platform.links
    auditSeen = identity.auditN
    notices = platform.notifier
    alarms = platform.alarms
    self.clock = clock
    deviceId = identity.deviceId
    textOrders = TextOrders(device: identity.deviceId)
    self.hasHost = hasHost
    approving =
      isTryOut ? .tryOut : Approving(platform.keys, identity.keys, isBarred: hasHost())
    live = LiveTexts()
    news = News()
    house = HouseFeed()
    calls = CallFeed()
    shares = UploadShares()
    uploads = Uploads(store: store, shares: shares, clock: clock)
    engine = SyncEngine(
      store: store,
      daemon: Daemon(
        transport: transport, signer: signers.device, deviceId: identity.deviceId,
        daemonPub: identity.daemonPub, epoch: identity.epoch, tryOut: tryOut, now: now),
      notifier: platform.notifier, live: live, news: news, house: house, calls: calls,
      uploads: uploads,
      notes: platform.notes, meetings: isTryOut ? nil : platform.meetings,
      files: isTryOut ? nil : platform.files, clock: clock,
      onEpoch: onEpoch,
      onRevoked: onRevoked, onTryOutEnd: onTryOutEnd)
    nearMe = NearMe(
      // A try-out hears nothing of where the owner is.
      whereabouts: isTryOut ? nil : platform.whereabouts, engine: engine,
      deviceId: identity.deviceId,
      kept: identity.nearMe)
    connection = Connection(
      engine: engine, transport: transport, identity: identity, clock: clock, keep: onLink)
    secret =
      identity.gaveSecret == true
      ? nil : Secret(vault: platform.keys, keys: identity.keys, given: onSecret)
    ownerState = OwnerState(store: store, engine: engine, clock: clock)
    outbox = StoreOutbox(store: store, engine: engine, now: now, lock: self.lock)
    healthDays = HealthDays(
      engine: engine, store: store, outbox: outbox, reader: platform.health, now: now)
    secrets = VaultDesk(workspace: self, store: store, engine: engine, clock: clock)
  }

  /// Not in front: the app was woken for a moment, and nobody looks at it.
  func open(isInFront: Bool = true) async {
    // A previous run may have ended after saving the preference but before replacing the notices.
    if isInFront && !showsPreviews {
      orderNotices { [notices] in
        await notices.hidePreviews(forPending: OwnNotices.prefix)
        await notices.hidePreviews(forPending: Notice.timers)
      }
    }
    let ownerState = ownerState
    let store = store
    // The engine keeps this for its whole life, and `ownerState` keeps the engine.
    await engine.whenLive { [weak ownerState] in
      let threads = (try? await store.threadsWithUnsentText()) ?? []
      await ownerState?.resume(threads)
    }
    await engine.whenLockSpeaks { [weak self] word in
      // The outbox does not wait for a face.
      Task { [weak self] in await self?.heard(word) }
    }
    // It is told once, also to an app that was only woken.
    news.onArrival = { [weak self] in self?.note($0, cameAt: $1) }
    if isInFront {
      // Also after a hole or a snapshot, for which the link never says that it was away.
      await engine.whenLive { [weak secrets] in await secrets?.refresh() }
      await engine.whenLive { [weak self] in await self?.lookAtLock() }
      await engine.whenLive { [weak self] in await self?.registerForPush() }
      await engine.whenLive { [weak self] in await self?.onLive?() }
      if let secret {
        await engine.whenLive { [weak engine] in
          guard let engine else { return }
          await secret.give(to: engine)
        }
      }
      if nearMe.isPossible { await openNearMe() }
      await engine.whenLive { [weak self] in await self?.checkAudit() }
      await engine.whenLive { [weak self] in await self?.checkDevices() }
      await engine.whenLive { [weak self] in await self?.lookForHost() }
      // So that one can be taken back later without a connection.
      await engine.whenLive { [weak self] in try? await self?.readPermissions() }
      news.onDevices = { [weak self] in Task { await self?.checkDevices() } }
      await orderNotices { [self] in
        await ownNotices.build(ends: buildEnds, now: now())
      }.value
      noticePermission = await notices.permission()
    }
    await connection.open()
    await healthDays.open()
    if let earlier {
      // Apart from the connection, which must not wait for a Mac that is gone.
      await engine.whenLive { [weak earlier] in
        Task { [earlier] in await earlier?.look() }
      }
    }
    let states = await engine.state
    watching = [
      Task { [weak self] in
        for await state in states {
          self?.link = state
          // It answers only once the notice is signed, on this device or on another one.
          if state.isLive { self?.heardNotice(isSigned: true) }
          if state == .noticeWaits { self?.heardNotice(isSigned: false) }
        }
      },
      Task { [weak self] in
        var isSetFor: Date?
        for await link in store.observeLink() {
          guard let self else { return }
          lastContact = link.lastContact.map(Date.init(millis:))
          guard let lastContact else { continue }
          isSetFor = await orderNotices { [ownNotices, isSetFor] in
            await ownNotices.contact(
              at: lastContact, nextExpected: link.nextExpectedAt.map(Date.init(millis:)),
              isSetFor: isSetFor)
          }.value
        }
      },
      Task { [weak self] in
        for await cards in store.observeAskedDevices() {
          guard let self else { return }
          asked = cards
          for device in arrived where cards[device.id] == .resolved { try? know(device.id) }
        }
      },
      Task { [weak self] in
        // What an earlier start of the app had set is known here too.
        var isUnsent: Bool?
        for await items in store.observeOutbox() {
          let words = items.filter { $0.state == .kept }
          guard let self else { return }
          let waits = items.contains { $0.isOnItsWay }
          if waits != isUnsent {
            isUnsent = waits
            orderNotices { [ownNotices, now] in await ownNotices.unsent(waits, now: now()) }
          }
          // A message waits until its files are there, and those go by themselves.
          hasOneOnItsWay = items.contains {
            $0.state == .sending || ($0.state == .queued && !$0.files.isEmpty)
          }
          if kept != words { kept = words }
          await followTakenBack(items)
        }
      },
      Task { [engine] in
        for await _ in await engine.daemon.transport.pathChanges { await engine.pathChanged() }
      },
      Task { [engine] in
        let changes = NotificationCenter.default.notifications(named: .NSSystemClockDidChange)
        for await _ in changes.map({ _ in }) { await engine.clockChanged() }
      },
    ]
    await uploads.serve(engine)
    if isInFront { secrets.open() }
    if !isInFront || !isInSight { await engine.set(presence: .idle) }
    await engine.start()
    if isInFront { await touched() }
  }

  private func openNearMe() async {
    nearMe.keep = { [weak self] isOn in try self?.change { $0.nearMe = isOn } }
    nearMe.isInFront = { [weak self] in self?.isAttended == true }
    await engine.whenLive { [weak nearMe] in await nearMe?.settle() }
    await engine.whenPlaceIsAsked { [weak nearMe] in await nearMe?.answer($0, at: $1) }
  }

  /// What became of something that was put into the outbox.
  enum Outcome: Sendable, Equatable {
    /// The Mac has it.
    case arrived
    /// The Mac did not take it, or it is too late. It stays in the app, with the reason.
    case refused
    /// It is on this device and goes by itself.
    case waits
  }

  /// Whether the item was on the Mac, or refused there, before the limit.
  func sent(_ id: UUID, within limit: Duration) async -> Bool {
    await outcome(of: id, within: limit) != .waits
  }

  func outcome(of id: UUID, within limit: Duration) async -> Outcome {
    let id = id.uuidString.lowercased()
    let waiting = Task { [store] () async -> Outcome in
      for await items in store.observeOutbox() {
        switch items.first(where: { $0.id == id })?.state {
        case .queued, .sending: continue
        case nil, .accepted: return .arrived
        case .refused, .expired, .held, .kept: return .refused
        }
      }
      return .waits
    }
    let watch = Task { [clock] in
      try? await clock.sleep(for: limit)
      waiting.cancel()
    }
    defer { watch.cancel() }
    return await waiting.value
  }

  /// Whether there is a verified link before the limit, and while it is still wanted.
  func isLive(within limit: Duration, while isWanted: () -> Bool) async -> Bool {
    let spent = clock.stopwatch()
    while !link.isLive {
      guard spent() < limit, isWanted(), !Task.isCancelled else { return false }
      try? await Task.sleep(for: .milliseconds(50))
    }
    return isWanted()
  }

  /// This pairing, for the one that may take its place after a restore.
  var former: FormerMac {
    FormerMac(
      waiting: { [store] in
        let left = (try? await store.outbox()) ?? []
        // What the earlier daemon took may be missing from the backup, so it waits too.
        return left.count {
          $0.mutation.kind == .message && [.queued, .sending, .accepted, .held].contains($0.state)
        }
      },
      unsent: { [store] in
        // Refused or too late, the words are still here for the owner to take, and nowhere else.
        let left = (try? await store.outbox())?.count {
          $0.state == .kept
            || $0.mutation.kind == .message && [.refused, .expired].contains($0.state)
        }
        return (left ?? 0) + ((try? await store.unsentTexts()) ?? 0)
      },
      answers: { [engine] in await engine.daemon.isThere() },
      pause: { [engine] in try await engine.daemon.pauseEverything() })
  }

  func close() async {
    isClosed = true
    onLive = nil
    for task in watching { task.cancel() }
    // What is shown of the vault goes at once, and waits for no answer.
    secrets.close()
    // The page of a site waits for a login that this device will not type any more.
    if let openSignIn { await dropSignIn(openSignIn) }
    connection.close()
    healthDays.close()
    idling?.cancel()
    earlier?.close()
    registering?.cancel()
    await engine.stop()
    await uploads.stop()
    talks = [:]
    await engine.daemon.transport.close()
    try? store.close()
  }

  /// What belongs to a talk and to no screen, such as the text that is written and the files that are read for it. There
  /// is one for each talk, as long as this workspace is open.
  public func state<State: AnyObject>(of talk: ThreadId, _ make: () -> State) -> State {
    if let known = talks[talk] as? State { return known }
    let new = make()
    talks[talk] = new
    return new
  }

  func pauseSync() async {
    secrets.left()
    connection.isPaused = true
    await engine.stop()
  }

  /// Returns when no message waits any more, or after so long, or when nothing can go now.
  func sendWhatWaits(within limit: Duration) async {
    let sent = Task { [store] in
      for await items in store.observeOutbox()
      where !items.contains(where: { $0.mutation.kind == .message && $0.isOnItsWay }) { return }
    }
    let end = Task { [clock] in
      try? await clock.sleep(for: limit)
      sent.cancel()
    }
    await withTaskCancellationHandler {
      await sent.value
    } onCancel: {
      sent.cancel()
    }
    end.cancel()
  }

  /// To send what the owner answered on a notice. Nobody is in front of the app.
  func resumeForAMoment() async {
    connection.isPaused = false
    await engine.set(presence: .idle)
    await engine.start()
  }
  func resumeSync() async {
    connection.isPaused = false
    lookAtApproving()
    await engine.start()
    // Off the way of whoever comes back: it asks the daemon.
    if hasHost() { Task { await lookForHost() } }
    await lookAtPermission()
  }

  // MARK: The right to approve

  func lookAtApproving() {
    guard !isTryOut else { return }
    let new = Approving(
      vault, keys, isBarred: hasHost() && !hostMayApprove, sayFirst: sayFirst)
    if new != approving { approving = new }
  }

  func heard(of devices: DeviceList) {
    sayFirst = devices.sayFirst
    let others = Dictionary(
      (devices.notByYou ?? []).map { ($0.deviceId, $0.why) }, uniquingKeysWith: { $1 })
    if others != notByMe { notByMe = others }
    lookAtApproving()
  }

  /// Why the daemon would take no OK of this device to this card.
  public func whyNoOK(_ card: CardRecord) -> String? {
    guard case .notice(let notice) = card.body, let device = notice.device else { return nil }
    return notByMe[device.id]
  }

  /// Xinu Host may have come to this Mac since the app looked last. Then its approval key ends, here and at the daemon,
  /// unless the owner signed on another device that this Mac may approve all the same (L35, rule 5). Until the daemon has
  /// said so, nothing can be signed here.
  public func lookForHost() async {
    lookAtApproving()
    guard hasHost(), !isLookingForHost else { return }
    isLookingForHost = true
    defer { isLookingForHost = false }
    guard let policy = try? await policy() else { return }
    hostMayApprove = policy.letsHostApprove
    lookAtApproving()
    guard !hostMayApprove, let keyId = try? vault.approvalKeyId(keys) else { return }
    do {
      try await now(
        Mutation(
          kind: .other, route: "POST /devices/\(deviceId)/drop-approval",
          body: ["keyId": .string(keyId), "hostInstalled": .bool(true)]))
    } catch DaemonError.refused(let body) where body.code == .notFound {
      // It never counted there.
    } catch {
      // It says so again at the next connection, and signs nothing until then.
      return
    }
    try? vault.destroyApproval(keys)
    lookAtApproving()
  }

  /// Whether the daemon counts this key as the one by which this device approves.
  func counts(approvalKey id: String) async -> Bool {
    guard let answer: DeviceList = try? await load("/devices") else { return false }
    return answer.devices.first { $0.id == deviceId }?.approvalKeyId == id
  }

  // MARK: Watched without a touch

  @ObservationIgnored private var watchers: Set<UUID> = []
  /// The owner looks at something that goes on without their hands, so the app does not close under their eyes.
  var isWatched: Bool { !watchers.isEmpty }
  @ObservationIgnored var onWatched: (@MainActor () -> Void)?

  /// For a bot that answers, a live picture and a talk by voice, each by its own id and for as long as it is on screen.
  public func keepOpen(_ id: UUID, while isOn: Bool) {
    let before = isWatched
    if isOn { watchers.insert(id) } else { watchers.remove(id) }
    if isWatched != before { onWatched?() }
  }

  /// The owner speaks in a call through this app. Nothing closes it under them, not even the lock of the phone: that only
  /// covers it.
  @ObservationIgnored public private(set) var isOnTheLine = false
  @ObservationIgnored var onLine: (@MainActor () async -> Void)?

  /// Ends the call for the owner, whose app is covered.
  @ObservationIgnored public private(set) var hangsUp: (@MainActor () async -> Void)?

  public func line(isOn: Bool, hangsUp: (@MainActor () async -> Void)? = nil) {
    self.hangsUp = isOn ? hangsUp : nil
    guard isOn != isOnTheLine else { return }
    isOnTheLine = isOn
    guard !isOn else { return }
    Task { await onLine?() }
  }

  @ObservationIgnored private var hasOneOnItsWay = false
  /// Something is on its way to the daemon at this moment, as a large file.
  var isSending: Bool { hasOneOnItsWay && link.isLive }

  /// The daemon does not have all that the owner wrote and tapped here, or has begun to write on a card.
  var hasUnsent: Bool {
    get async {
      let waiting =
        (try? await store.outbox())?.contains {
          $0.state != .accepted && $0.mutation.kind != .opening
        } ?? false
      if waiting { return true }
      if (try? await store.hasHalfWritten()) == true { return true }
      return (try? await store.threadsWithUnsentText())?.isEmpty == false
    }
  }

  // MARK: Presence

  /// The owner touched something, or came back. Without another touch for a while they count as away.
  func touched() async {
    // Activation can arrive before the window comes back into view.
    guard isInSight else { return }
    // The lid is open again.
    if approving == .resting { lookAtApproving() }
    idling?.cancel()
    if !isAttended { isAttended = true }
    idling = Task { [weak self, engine, clock] in
      try? await clock.sleep(for: Self.idleAfter)
      guard !Task.isCancelled else { return }
      self?.isAttended = false
      self?.nearMe.withdraw()
      await engine.set(presence: .idle)
    }
    await engine.set(presence: .active)
  }

  /// The app is no longer in front.
  func left() async {
    secrets.left()
    idling?.cancel()
    isAttended = false
    nearMe.withdraw()
    await engine.set(presence: .idle)
  }

  /// "Try again". The app can be locked in the middle of it, and a paused sync stays as it is.
  public func retry() async { await connection.retry() }
  public func browse(_ url: URL) async -> Bool { await links.browse(url) }
  public var fillsInMessages: Bool { links.fillsInMessages }
  /// Shows Messages with a text that the owner sends there themself.
  public func compose(_ request: ComposeRequest) async -> ComposeResult {
    await links.compose(request)
  }

  // MARK: After a restore

  /// The words that the owner wrote for a Mac before this one.
  public private(set) var kept: [OutboxItem] = []

  public func discardKept() async throws { try await store.discardKept() }

  // MARK: Notices

  /// The daemon learns where the push service finds this device, once for each opening and again when it changed. The
  /// pushes are sealed for a key that only this pairing has.
  ///
  /// The push service can take its time or never answer, so nothing waits for it. One attempt at a time; what is asked
  /// meanwhile, as when the way to the Mac is back, is one more after it.
  func registerForPush() {
    // The way to the Mac can come back just as the app is locked, and nobody would end this one.
    guard !isClosed else { return }
    registersAgain = true
    guard registering == nil else { return }
    registering = Task { [weak self] in
      while !Task.isCancelled, self?.registersAgain == true {
        self?.registersAgain = false
        await self?.register()
      }
      self?.registering = nil
    }
  }

  private func register() async {
    guard let address = try? await notices.register(), address != registered else { return }
    do {
      let key = try vault.pushKey(keys) ?? vault.makePushKey(keys)
      var body: JSONObject = [
        "kind": .string("alert"), "token": .string(address.token),
        "environment": .string(address.environment), "topic": .string(address.topic),
        "pushKey": .string(key.publicKey),
      ]
      if let buildEnds { body["buildExpiresAt"] = .integer(Int64(buildEnds.millis)) }
      try await now(Mutation(kind: .other, route: "POST /push/register", body: body))
      registered = address
    } catch {
      // The next opening tries again. Until then the list in the app is right without a push.
    }
  }

  /// Gives the Mac the address of one activity on the lock screen, which follows this run. Only codes and numbers go there.
  public func follow(
    _ run: RunId, token: String, environment: String, topic: String
  ) async throws {
    let key = try vault.pushKey(keys) ?? vault.makePushKey(keys)
    try await now(
      Mutation(
        kind: .other, route: "POST /push/register",
        body: [
          "kind": .string("live_activity"), "token": .string(token), "runId": .string(run),
          "environment": .string(environment), "topic": .string(topic),
          "pushKey": .string(key.publicKey),
        ]))
  }

  /// "Stop following". It is kept here until the Mac has heard it, so it goes also after a lost connection.
  public func unfollow(token: String) async throws {
    try await outbox.enqueue(
      Mutation(kind: .other, route: "POST /push/unfollow", body: ["token": .string(token)]))
  }

  /// The tap on "Turn them on". The system asks once; after a no only its own settings help.
  public func allowNotices() async {
    noticePermission = await notices.askPermission() ? .allowed : .refused
    if noticePermission == .allowed { registerForPush() }
  }

  /// Again when the app comes back, as from the settings of the system.
  func lookAtPermission() async {
    noticePermission = await notices.permission()
    if noticePermission == .allowed { registerForPush() }
  }

  /// Whether notices on this device say who asks and what for. The extension reads the same record.
  public func show(previews: Bool) throws {
    try change { $0.previews = previews }
    showsPreviews = previews
    if !previews {
      orderNotices { [notices] in
        async let reminders: Void = notices.hidePreviews(forPending: FiringNotice.prefix)
        await notices.hidePreviews(forPending: OwnNotices.prefix)
        await notices.hidePreviews(forPending: Notice.timers)
        await reminders
      }
      try? identities.noticePictures?.clear()
    }
  }

  /// A preview change must follow pending writes and must not put back a stopped timer.
  @discardableResult
  private func orderNotices<Result: Sendable>(
    _ work: @escaping @MainActor () async -> Result
  ) -> Task<Result, Never> {
    let next = Task { [lastNoticeChange] in
      await lastNoticeChange?.value
      return await work()
    }
    lastNoticeChange = Task { _ = await next.value }
    return next
  }

  public func ring(_ id: String, title: String, body: String, at date: Date) async -> Bool {
    if noticePermission == .notAsked { await allowNotices() }
    guard noticePermission == .allowed else { return false }
    return await orderNotices { [self] in
      guard !isClosed else { return false }
      let words: Bool
      do {
        guard let identity = try identities.identity(), identity.keys == keys else { return false }
        words = showsPreviews && identity.previews == true
      } catch {
        // Without a readable preview choice the timer can still ring.
        words = false
      }
      let notice = Notice(
        id: id, title: words ? title : Notice.plainTitle, body: words ? body : Notice.plainBody,
        level: .timeSensitive, rings: true, comesOverApp: true)
      do {
        try await notices.schedule(notice, .at(date))
        return true
      } catch {
        return false
      }
    }.value
  }

  public func silence(_ ids: [String]) async {
    guard !ids.isEmpty else { return }
    await orderNotices { [notices] in await notices.withdraw(ids) }.value
  }

  public func ringing() async -> [String] {
    await orderNotices { [notices] in
      await notices.pending().filter { $0.hasPrefix(Notice.timers) }
    }.value
  }

  public static let noticePictureLimit = NoticePictures.limit

  public func keepOnlyNoticePictures(_ pictures: [Slug: Sha256]) throws {
    guard !isClosed, (try identities.identity())?.keys == keys else { return }
    try identities.noticePictures?.keepOnly(showsPreviews && keepsData ? pictures : [:], for: keys)
  }

  public func keepNoticePicture(bot: Slug, digest: Sha256, needs: Data, done: Data) throws {
    guard !isClosed, keepsData, showsPreviews, let identity = try identities.identity(),
      identity.keys == keys, identity.previews == true
    else { return }
    try identities.noticePictures?.keep(
      needs: needs, done: done, bot: bot, digest: digest, for: keys)
  }

  /// Kept, so that the next start shows nothing else either before the computer was reached.
  func heardNotice(isSigned: Bool) {
    guard noticeIsOpen == isSigned else { return }
    noticeIsOpen = !isSigned
    try? change { $0.awaitsNotice = isSigned ? nil : true }
  }

  /// The computer itself says whose it is. A device that came later learns it so too.
  func heardHost(_ view: InstallationView) {
    let name = view.hosted ? view.operatorName ?? hostedBy : nil
    guard name != hostedBy, !isTryOut else { return }
    hostedBy = name
    try? change { $0.hostedBy = name }
  }

  func change(_ edit: (inout Identity) -> Void) throws {
    guard let record = try identities.load(), var identity = record.identity, identity.keys == keys
    else { throw KeyVaultError.noKeys }
    edit(&identity)
    try identities.save(record.with(identity))
  }

  var knownDevices: [DeviceId]? { get throws { try identities.identity()?.knownDevices } }
  func remember(_ devices: [DeviceId]) throws {
    let left = arrivals.filter { !devices.contains($0.key) }
    try change {
      $0.knownDevices = devices
      $0.arrivals = left
    }
    arrivals = left
  }

  /// Nothing is asked about a device that the owner knows, as when it comes with new keys.
  private func note(_ device: DeviceId, cameAt time: Millis) {
    guard (try? knownDevices)?.contains(device) != true else { return }
    arrivals[device] = time
    // When this cannot be kept, the row stands there without its time after the next start.
    try? change { $0.arrivals = arrivals }
  }

  // MARK: The log

  /// On every connection: whether the log of what was done still goes on from the entry that this device saw last.
  func checkAudit() async {
    guard let known = try? identities.identity(), known.keys == keys,
      let head: AuditHead = try? await load("/audit/head"),
      let epoch = try? await store.link().epoch
    else { return }
    let seen = known.auditN.flatMap { n in known.auditHash.map { AuditHead(n: n, hash: $0) } }
    var there: AuditEntry??
    if let seen, seen.n > 0, head.n >= seen.n {
      guard let page: AuditPage = try? await load("/audit?after=\(seen.n - 1)") else { return }
      there = .some(page.entries.first)
    }
    var after: AuditEntry?
    if let seen, head.n < seen.n || (there??.n == seen.n && there??.hash != seen.hash),
      epoch != known.auditEpoch
    {
      after = await restoreEntry(below: head.n)
    }
    let finding = AuditCheck.compare(
      seen: seen, head: head, there: there ?? nil, isSameEpoch: epoch == known.auditEpoch,
      restore: after)
    do {
      try change {
        // An entry that did not fit stays the one to compare with, until the owner has seen the alarm.
        if finding != .changed {
          ($0.auditN, $0.auditHash, $0.auditEpoch) = (head.n, head.hash, epoch)
        }
        if $0.auditNote != .changed { $0.auditNote = finding ?? $0.auditNote }
      }
      auditNote = try identities.identity()?.auditNote
    } catch {
      // It is compared again at the next connection.
    }
  }

  /// The entry that a restore wrote, looked for among the last ones.
  private func restoreEntry(below head: Int) async -> AuditEntry? {
    let page: AuditPage? = try? await load(
      "/audit?after=\(max(0, head - AuditCheck.restoreReach))&q=restore")
    return page?.entries.last { $0.kind == "restore" }
  }

  /// The owner has read it. What was changed behind their back goes only with their face, and from then on the log as
  /// it is now counts.
  public func dismissAuditNote() async {
    guard let note = auditNote else { return }
    if note == .changed {
      isAskingOwner = true
      defer { isAskingOwner = false }
      guard await session.authenticateOwner(reason: "Say that you have seen this") else { return }
    }
    try? change {
      if note == .changed { ($0.auditN, $0.auditHash, $0.auditEpoch) = (nil, nil, nil) }
      $0.auditNote = nil
    }
    auditNote = nil
    await checkAudit()
  }

  // MARK: Acting

  /// Whether the Mac is new enough for this route of the protocol, such as `GET /update`. A screen that needs a newer
  /// one says "Update Xinu Bot on your Mac" in its own place, and the rest goes on.
  public func has(_ route: String) async -> Bool { await engine.has(route) }

  /// Another route on a live, verified link, or not at all.
  @discardableResult
  public func now(_ mutation: Mutation) async throws -> JSONValue {
    try await now(mutation, patience: SyncEngine.tapPatience)
  }

  private func now(_ mutation: Mutation, patience: Duration) async throws -> JSONValue {
    let data = try await engine.now(mutation, patience: patience)
    if mutation.isTapOnView { try? await store.took(mutation) }
    return (try? JSONDecoder().decode(JSONValue.self, from: data)) ?? .null
  }

  /// One order from the cover of the locked app. It starts no sync, and nothing that waits goes with it.
  public func alone(_ mutation: Mutation) async throws {
    _ = try await engine.alone(mutation, within: Self.aloneReach)
  }
  private static let aloneReach: Duration = .seconds(10)

  /// What a screen shows and this device does not keep: on a live, verified link, or not at all.
  public func read(_ path: String) async throws -> Data { try await engine.read(path) }

  /// Kept on this device in one step, which also takes `typed` out of the composer it was written in, if that still
  /// holds it. Text typed after this stays. Without `from` that is the composer of the same thread. `beside`: a question
  /// that the work of the talk does not read. `id`: the daemon takes one message for each, however often it is sent.
  /// `way`: how it came, for the owner to read when it came while the app was closed.
  public func send(
    _ blocks: [MessageBlock], in thread: ThreadId, typed: UnsentText? = nil,
    from composer: ThreadId? = nil, beside: Bool = false, id: UUID = UUID(),
    way: RequestWay = .app
  ) async throws {
    let words = try json(blocks)
    var body: JSONObject = ["blocks": words]
    if beside { body["beside"] = .bool(true) }
    body.merge(await proof(of: id, in: thread, words, by: way)) { $1 }
    guard try Daemon.bytes(body).count + Self.messageMargin <= Self.largestMessage else {
      throw WorkspaceError.messageTooLong(Self.largestMessage)
    }
    let composer = composer ?? thread
    try await store.enqueue(
      Mutation(
        kind: .message, route: "POST /threads/\(thread)/messages", body: body, threadId: thread),
      id: id, at: now().millis, emptying: typed.map { ($0, composer) })
    Task { await engine.flush() }
    if typed != nil { Task { await ownerState.putUnsent(composer) } }
  }

  /// What the owner said outside the app, and when. The same id twice is one thing.
  func keep(_ mutation: Mutation, as id: UUID, at time: Date) async throws {
    guard try await !store.knows(op: id) else { return }
    try await store.enqueue(mutation, id: id, at: time.millis)
    Task { await engine.flush() }
  }

  /// Into the field of another talk, in front of what is there. Only a tap on Send sends it.
  public func move(_ left: LeftOver, into thread: ThreadId) async throws {
    guard try await store.move(left, into: thread) else { return }
    Task { await ownerState.putUnsent(thread) }
  }

  /// Keeps a copy of the file, which the outbox uploads before the message that names it. Hashing and writing a large
  /// one takes a while, so it happens beside the main actor.
  @concurrent nonisolated public func attach(
    _ data: Data, name: String, mediaType: String
  ) async throws -> AttachmentBlock {
    guard data.count <= Self.largestFile else { throw WorkspaceError.tooLarge }
    let sha = sha256Hex(data)
    try store.keepOwnFile(data, as: sha)
    return AttachmentBlock(
      blob: sha, name: name, mediaType: mediaType, size: data.count, inputKind: "attached")
  }

  /// A file that is on this device. A large one is read beside the main actor.
  @concurrent nonisolated public func ownFile(_ sha: Sha256) async -> Data? { store.file(sha) }

  /// Takes the copies of files away that nothing here names any more.
  public nonisolated func forget(_ files: [Sha256]) async { try? await store.dropUnnamed(files) }

  /// `from`: it goes on from this message of another thread, with the same bot in the same space.
  public func newThread(
    bot: Slug, space: Slug, from message: MessageId? = nil
  ) async throws -> ThreadRecord {
    var body: JSONObject = ["bot": .string(bot), "space": .string(space)]
    if let message { body["from"] = .string(message) }
    let answer = try await now(Mutation(kind: .other, route: "POST /threads", body: body))
    guard let thread = (Lenient.decode(answer) as ThreadAnswer?)?.thread else {
      throw DaemonError.unreadable
    }
    return thread
  }

  public func cancel(run: RunId, in thread: ThreadId) async throws {
    try await outbox.enqueue(
      Mutation(kind: .cancel, route: Self.cancelRoute(run), threadId: thread))
  }
  public static func cancelRoute(_ run: RunId) -> String { "POST /runs/\(run)/cancel" }

  /// The system's own sign-in window. The app sees only the address that it comes back with.
  public func consent(_ url: URL, callbackScheme: String) async throws -> URL {
    try await links.consent(url, callbackScheme: callbackScheme)
  }

  /// The card was in front of the owner for a second. Returns whether the Mac knows it now.
  @discardableResult
  public func seen(_ card: CardRecord) async -> Bool {
    let told = try? await engine.now(
      Mutation(kind: .seen, route: "POST /cards/\(card.id)/seen", cardId: card.id))
    return told != nil
  }

  /// The same from a screen that shows it. A row of the talk and the whole card over it say this both: within a minute
  /// that is one look, and the Mac is told once. Whoever comes second gets the answer of the first.
  @discardableResult
  public func looked(at card: CardRecord) async -> Bool {
    let now = ContinuousClock.now
    looks = looks.filter { $0.value.at.duration(to: now) < Self.oneLook }
    if let look = looks[card.id] { return await look.told.value }
    let told = Task { await seen(card) }
    looks[card.id] = (now, told)
    let isTold = await told.value
    if !isTold { looks[card.id] = nil }
    return isTold
  }

  private static let oneLook: Duration = .seconds(60)
  /// The cards that the owner has just looked at here, and whether the Mac heard of it.
  @ObservationIgnored private var looks:
    [CardId: (at: ContinuousClock.Instant, told: Task<Bool, Never>)] = [:]

  /// Older events of a thread. Returns whether there are more.
  public func older(_ thread: ThreadId, before seq: Int?) async throws -> Bool {
    // The engine knows whether the host has proved itself. The screen can still say so while a new greeting is on its way.
    guard await engine.isLive else { throw TransportError.hostSilent }
    return try await engine.older(thread, before: seq)
  }

  /// What came of looking for a card that a link names.
  public enum Found: Sendable {
    case here(CardRecord)
    /// The whole of its talk was read, and it is nowhere.
    case gone
    /// The Mac could not be asked, or there is more to read. Looking again goes on from there.
    case notYet
  }

  /// How long a link waits for the connection before it says that the card was not found yet.
  public static let findLimit: Duration = .seconds(15)
  public static let findPages = 20

  /// A card that a link names. When it is not on this device yet, what was missed is read first, then the older events
  /// of its talk.
  public func find(
    _ id: CardId, in thread: ThreadId?, within limit: Duration = findLimit, pages: Int = findPages
  ) async -> Found {
    if let card = try? await store.card(id) { return .here(card) }
    let end = ContinuousClock.now + limit
    while !link.isLive {
      guard ContinuousClock.now < end, !Task.isCancelled else { return .notYet }
      try? await Task.sleep(for: .milliseconds(50))
    }
    if let card = try? await store.card(id) { return .here(card) }
    guard let thread else { return .gone }
    for _ in 0..<pages {
      do {
        let more = try await older(thread, before: store.firstSeq(of: thread))
        if let card = try await store.card(id) { return .here(card) }
        if !more { return .gone }
      } catch DaemonError.refused(let body) where body.code == .notFound {
        // The talk went, and everything in it.
        return .gone
      } catch { return .notYet }
    }
    return .notYet
  }

  /// Bytes by their digest, from this device or from the daemon. Bytes with another digest are refused. They lie on the
  /// disk, and the system reads in what is looked at.
  @concurrent nonisolated public func blob(_ sha: Sha256) async throws -> Data {
    try await blob(sha, isUnasked: false)
  }

  /// The same for what a screen shows by itself. A large file waits for the tap of the owner: `AnswerTooLarge`.
  @concurrent nonisolated public func unaskedBlob(_ sha: Sha256) async throws -> Data {
    try await blob(sha, isUnasked: true)
  }

  /// A damaged picture counts as a miss. Only a verified replacement goes into the cache.
  nonisolated func verifiedUnaskedBlob(_ sha: Sha256) async throws -> Data {
    try await blob(sha, isUnasked: true, verifyFile: true)
  }

  private nonisolated func blob(
    _ sha: Sha256, isUnasked: Bool, verifyFile: Bool = false
  ) async throws -> Data {
    if let data = store.file(sha), !verifyFile || sha256Hex(data) == sha { return data }
    let purges = store.purges
    let file = try BodyFile(store.newFile())
    defer { try? FileManager.default.removeItem(at: file.url) }
    guard try await engine.fetch("/blobs/\(sha)", to: file, isUnasked: isUnasked) == sha else {
      throw WorkspaceError.wrongBytes
    }
    let data = try store.bytes(ofNew: file.url)
    if verifyFile, sha256Hex(data) != sha { throw WorkspaceError.wrongBytes }
    try? store.keepSeenFile(movedFrom: file.url, as: sha, since: purges)
    return data
  }

  /// One revision of a view, or the newest where none is named, checked and as the daemon stored it. It is kept for the
  /// times without a connection. What was removed or restored while the answer was on its way is not in it: then it is
  /// asked for again.
  public func view(_ id: ViewId, rev: Int?, in thread: ThreadId) async throws -> ViewAnswer {
    while true {
      let link = try? await store.link()
      let answer: ViewAnswer = try await engine.daemon.get(
        "/views/\(id)\(rev.map { "?rev=\($0)" } ?? "")")
      guard answer.view.id == id else { throw DaemonError.unreadable }
      if (try? await store.keepView(answer.view, of: thread, asked: link)) != false {
        return answer
      }
    }
  }

  /// Which build runs at the Mac, what is there, and how an update goes.
  public func updateStatus() async throws -> UpdateStatus { try await read("/update") }
  public func features() async throws -> [FeatureState] {
    let answer: FeaturesAnswer = try await read("/features")
    return answer.features
  }

  // MARK: What a bot can do

  public func tasks(of bot: Slug) async throws -> TaskList { try await read("/tasks/\(bot)") }
  public func task(_ name: Slug, of bot: Slug) async throws -> TaskNote {
    try await read("/tasks/\(bot)/\(name)")
  }

  /// What the bots were asked for and no tool can do yet.
  public func wishes() async throws -> WishesAnswer { try await read("/wishes") }

  /// What was changed in a row of a tracker.
  public func history(of record: RecordId, after: Int?) async throws -> RecordHistoryAnswer {
    try await read("/records/\(record)/history" + (after.map { "?after=\($0)" } ?? ""))
  }

  func read<T: Decodable>(_ path: String) async throws -> T {
    let data = try await engine.read(path)
    guard let answer: T = Lenient.decode(try JSONDecoder().decode(JSONValue.self, from: data))
    else { throw DaemonError.unreadable }
    return answer
  }

  // MARK: Signing

  /// `keepsLook`: the look with which the app was opened is enough, as long as the system lets it sign.
  private func gate(keepsLook: Bool = false) async throws -> ApprovalGate {
    guard !isTryOut else { throw WorkspaceError.onlyTryOut }
    lookAtApproving()
    guard canApprove, let approval = try vault.signers(keys).approval else {
      throw WorkspaceError.cannotApprove
    }
    let epoch = try await epoch()
    return ApprovalGate(
      signer: approval, deviceId: deviceId, epoch: epoch, rider: try? await rider(epoch),
      look: keepsLook ? lock?.look : nil, now: now)
  }

  /// Before the first snapshot only the pairing has said which one it is.
  private func epoch() async throws -> Int {
    let known = try await store.link().epoch
    guard known == 0 else { return known }
    return await engine.daemon.epoch ?? 0
  }

  /// The first signature after the pairing also sets up the vault, so that the owner is asked once. Without a recovery key
  /// that the Mac has signed for there is none to set up: the approval goes through alone, and a later one brings it along.
  private func rider(_ epoch: Int) async throws -> ApprovalGate.Rider? {
    guard setsUpVault, link.isLive, secrets.content.isRead, !secrets.content.isSetUp
    else { return nil }
    guard let body = try? fill(await setUp(beginKey()), epoch: epoch) else { return nil }
    return ApprovalGate.Rider(body, words: "This also sets up your vault.") {
      [weak self] signed in
      Task { @MainActor [weak self] in try? await self?.sendSetUp(signed) }
    }
  }

  /// Whether what the sheet shows is still what is asked. The face takes a while, and an answer from another device can
  /// come first. Then the signature goes nowhere.
  public typealias StillAsked = @MainActor () async throws -> Bool

  /// Screens know no error of the key vault, so its two that matter get a name here.
  private func signing<T>(
    ifStill isAsked: StillAsked, keepsLook: Bool = true, _ sign: (ApprovalGate) async throws -> T
  ) async throws -> T {
    try await asking {
      let signed = try await sign(gate(keepsLook: keepsLook))
      guard try await isAsked() else { throw WorkspaceError.askedNoLonger }
      return signed
    }
  }

  func signText(_ order: TextWorkOrder, keepsLook: Bool, ifStill asked: StillAsked) async throws
    -> SignedTextWork
  {
    try await signing(ifStill: asked, keepsLook: keepsLook) { try await $0.signText(order) }
  }

  private func asking<T>(_ work: () async throws -> T) async throws -> T {
    isAskingOwner = true
    defer { isAskingOwner = false }
    do { return try await work() } catch KeyVaultError.cancelled {
      throw WorkspaceError.notSigned
    } catch KeyVaultError.approvalKeyDead {
      approving = .changed
      throw WorkspaceError.cannotApprove
    } catch KeyVaultError.sensorResting {
      approving = .resting
      throw WorkspaceError.cannotApprove
    }
  }

  // MARK: The vault

  /// The key of a vault that begins, for the first time or again. No other place makes a key of the owner that no former
  /// one has opened, so `VaultSetUp` holds for every way there. "Change the vault's key" and a new Mac go on with a vault
  /// that is there already.
  func beginKey() throws -> OwnerKey {
    guard setsUpVault else { throw VaultProblem.notYet }
    return OwnerKey()
  }

  /// The private half goes with the wraps alone: for this device, and for the recovery key that the Mac names in its own
  /// word. Without that one no vault begins, or a lost device would close it for good. It is in memory for as long as the
  /// caller holds the key.
  private func setUp(_ owner: OwnerKey) async throws -> OwnerBody {
    let heard = try await secrets.heard()
    guard heard.answer.afterUpdate != true else { throw VaultProblem.updateFirst }
    guard let paper = heard.said.recoveryPub else { throw VaultProblem.noRecoveryKey }
    let wraps = [
      try owner.letIn(deviceId, try vaultPub()), try owner.letIn(VaultDesk.paperName, paper),
    ]
    return .vaultSetup(
      OwnerVaultSetup(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", ownerPub: owner.pub, wraps: wraps))
  }
  /// What the owner's key is wrapped for on this device.
  func vaultPub() throws -> String { try vault.vaultKey(keys) }

  /// This device wants to be let into the vault. Its device key says so, without a face.
  func question(_ vaultPub: String) async throws -> VaultWord {
    let ask = VaultAsk(
      deviceId: deviceId, vaultPub: vaultPub, epoch: try await store.link().epoch)
    let body = try canonicalJson(ask)
    return VaultWord(
      body: body, signature: try vault.signers(keys).device.sign(Data(body.utf8)))
  }

  private func sendSetUp(_ signed: OwnerSigned) async throws {
    try await now(
      Mutation(kind: .other, route: "POST /vault/setup", body: ["authority": try json(signed)]))
    secrets.refresh()
  }

  /// Makes the owner's key, signs its set-up and answers with both, for the item that is wanted at once.
  func setUpVault(reason: String) async throws -> (OwnerKey, any OwnerGesture) {
    let owner = try beginKey()
    guard link.isLive, secrets.content.isRead else { throw VaultProblem.needsLink }
    let body = try await setUp(owner)
    let gesture = try await gesture(.openAndSign, reason: reason)
    try await sendSetUp(sign(body, with: gesture))
    return (owner, gesture)
  }

  /// The face or the finger, once.
  func gesture(_ use: GestureUse, reason: String) async throws -> any OwnerGesture {
    try await asking {
      do {
        _ = try vault.vaultKey(keys)
        return try await vault.ask(keys, for: use, reason: reason)
      } catch KeyVaultError.noKeys { throw VaultProblem.cannotOpen }
    }
  }

  func sign(
    _ body: OwnerBody, with gesture: any OwnerGesture,
    checking review: @MainActor () throws -> Void = {}
  ) async throws -> OwnerSigned {
    let gate = try await gate()
    let filled = try fill(body, epoch: await store.link().epoch)
    try review()
    return try gate.sign(filled, with: gesture)
  }

  func sign(_ body: OwnerBody, reason: String) async throws -> OwnerSigned {
    let filled = try fill(body, epoch: await store.link().epoch)
    return try await asking { try await gate().sign(filled, reason: reason) }
  }

  /// One Face ID for the decision and the grant shown with it. The signed answer then waits in the outbox like any
  /// other and is never signed again.
  public func decide(
    _ approval: VerifiedApproval, _ decision: ApprovalDecision, covering: Set<GrantSwitch> = [],
    despite: Bool = false, reason: String, thread: ThreadId?, card: CardId?,
    ifStill isAsked: StillAsked = { true }
  ) async throws {
    let signed = try await signing(ifStill: isAsked) {
      try await $0.decide(
        approval, decision, covering: covering, despite: despite, reason: reason)
    }
    var body: JSONObject = [
      "decision": .string(decision.rawValue), "authority": try json(signed.authority),
    ]
    if let grant = signed.grant { body["grant"] = try json(grant) }
    if let selection = signed.selection { body["selection"] = try json(selection) }
    try await outbox.enqueue(
      Mutation(
        kind: .decision, route: "POST /actions/\(approval.actionId)/decision", body: body,
        expiresAt: approval.expiresAt.millis, threadId: thread, cardId: card))
  }

  /// One use of an item of the vault, and `always` for the uses after it, under one Face ID. The signed yes goes the way of
  /// every other. False: the yes is on its way, and "Always" did not take.
  public func allowUse(
    _ approval: VerifiedApproval, always: VaultWish?, despite: Bool = false, reason: String,
    thread: ThreadId?, card: CardId?, ifStill isAsked: StillAsked = { true }
  ) async throws -> Bool {
    let gate = try await gate()
    let use = try await secrets.allow(approval, always: always, reason: reason)
    let authority = try gate.allow(approval, despite: despite, with: use.gesture)
    var choice: OwnerSigned?
    if let body = use.always { choice = try await sign(body, with: use.gesture) }
    guard try await isAsked() else { throw WorkspaceError.askedNoLonger }
    try await outbox.enqueue(
      Mutation(
        kind: .decision, route: "POST /actions/\(approval.actionId)/decision",
        body: [
          "decision": .string(ApprovalDecision.once.rawValue), "authority": try json(authority),
          "vaultWrap": try json(use.wrap),
        ],
        expiresAt: approval.expiresAt.millis, threadId: thread, cardId: card))
    guard let choice else { return true }
    do {
      try await secrets.sendChoice(use.item, ["authority": try json(choice)])
      return true
    } catch { return false }
  }

  /// Needs no Face ID and works without a connection.
  public func deny(_ action: ActionId, expiresAt: Millis?, thread: ThreadId?, card: CardId?)
    async throws
  {
    try await outbox.enqueue(
      Mutation(
        kind: .denial, route: "POST /actions/\(action)/decision",
        body: ["decision": .string("deny")], expiresAt: expiresAt, threadId: thread, cardId: card))
  }

  /// `only`: those of the card that the owner saw. The others stay on it and end on their date.
  public func renew(
    _ card: CardRecord, only shown: [GrantRenewal], reason: String,
    ifStill isAsked: StillAsked = { true }
  ) async throws {
    guard case .grantRenewal(let body) = card.body, card.createdBy == .engine else {
      throw VerifyError.wrongCreator
    }
    let bodies = body.grants.filter(shown.contains).map(\.body)
    let grants = try await signing(ifStill: isAsked) {
      try await $0.renew(bodies, reason: reason)
    }
    try await now(
      Mutation(kind: .other, route: "POST /policy/confirm", body: ["grants": try json(grants)]))
  }

  /// A sheet as the daemon draws it for this wish. It gives nothing until it is signed.
  public func draw(_ draft: MandateDraft) async throws -> VerifiedOffer {
    let answer = try await now(
      Mutation(
        kind: .other, route: "POST /mandates/pending", body: ["draft": try json(draft)]))
    let offer = try JSONDecoder().decode(MandateOffer.self, from: JSONEncoder().encode(answer))
    return try verify(offer)
  }

  /// The sheets of what a bot may do alone, all of them or none, under one Face ID (L42c, rule 19).
  public func confirm(
    _ sheets: [VerifiedOffer], covering: [String: Set<GrantSwitch>], reason: String,
    ifStill isAsked: StillAsked = { true }
  ) async throws {
    let selections = try await signing(ifStill: isAsked) {
      try await $0.select(sheets, covering: covering, reason: reason)
    }
    try await now(
      Mutation(
        kind: .other, route: "POST /mandates/confirm", body: ["selections": try json(selections)]))
  }

  /// Puts a change of the rules away. It leaves the rules as they are, so the device alone is enough.
  public func decline(change id: ProposalId) async throws {
    try await now(Mutation(kind: .other, route: "POST /policy/pending/\(id)/decline"))
  }

  /// Signs an owner's request and sends it to the one route that takes its kind. False: it was taken, and counts only as
  /// soon as Xinu Host answers.
  @discardableResult
  public func submit(
    _ body: OwnerBody, reason: String, from card: CardId? = nil,
    ifStill isAsked: StillAsked = { true }
  ) async throws -> Bool {
    try await submit([body], reason: reason, from: card, ifStill: isAsked)
  }

  /// Several requests under one look at the face. They go one after the other, and the first that is refused ends it.
  /// `card`: whose button asked for them. An amount from there only raises, whatever the owner has allowed meanwhile.
  @discardableResult
  public func submit(
    _ bodies: [OwnerBody], reason: String, from card: CardId? = nil,
    ifStill isAsked: StillAsked = { true }
  ) async throws -> Bool {
    let epoch = try await epoch()
    let filled = try bodies.map { try fill($0, epoch: epoch) }
    let isHosted = hostedBy != nil
    let routes = try filled.map { try Self.route(of: $0, isHosted: isHosted) }
    let signed = try await signing(
      ifStill: isAsked, keepsLook: !filled.contains(where: \.needsNewLook)
    ) { try await $0.sign(filled, reason: reason) }
    var allCount = true
    for (asked, (route, authority)) in zip(filled, zip(routes, signed)) {
      var fields = route.body
      fields["authority"] = try json(authority)
      if route.path == Self.placeRoute {
        try await nearMe.signing {
          _ = try await now(Mutation(kind: .other, route: route.path, body: fields))
        }
        continue
      }
      if case .limit = asked, let card { fields["card"] = .string(card) }
      do {
        let answer = try await now(
          Mutation(kind: .other, route: route.path, body: fields), patience: Self.patience(asked))
        if case .object(let said) = answer, said["countsLater"] == .bool(true) { allCount = false }
        if case .resume = asked {
          if case .object(let said) = answer, case .string(let held)? = said["held"] {
            stillHeld = held
          } else {
            stillHeld = nil
          }
        }
        if case .automation(let routine) = asked, allCount {
          textSigning?.approved(routine.items)
        }
      } catch DaemonError.refused(let body) where body.countsLater { allCount = false }
    }
    return allCount
  }

  /// The signature by which this device takes a computer of a bot. It goes over the line of the view (`ComputerLine`).
  public func signTake(
    _ take: OwnerTakeover, reason: String, ifStill isAsked: StillAsked
  ) async throws -> OwnerSigned {
    try await signOne(.takeover(take), reason: reason, ifStill: isAsked)
  }

  /// The signature that lets one login into one page. It goes with `fill(_:shown:at:as:)` and nowhere else.
  public func signFill(
    _ fill: OwnerSiteFill, reason: String, ifStill isAsked: StillAsked
  ) async throws -> OwnerSigned {
    try await signOne(.siteFill(fill), reason: reason, ifStill: isAsked)
  }

  private func signOne(
    _ body: OwnerBody, reason: String, ifStill isAsked: StillAsked
  ) async throws -> OwnerSigned {
    let filled = try fill(body, epoch: try await store.link().epoch)
    guard
      let signed = try await signing(
        ifStill: isAsked, keepsLook: !filled.needsNewLook,
        { try await $0.sign([filled], reason: reason) }
      )
      .first
    else { throw DaemonError.unreadable }
    return signed
  }

  /// Lets the Mac in whose code was scanned (L35, rule 3). It is told nothing here: the host calls it, and it knows the
  /// host by the tag that goes with this.
  public func letIn(
    _ code: OfferCode, reason: String, ifStill isAsked: StillAsked = { true }
  ) async throws {
    guard let tag = code.tag(for: daemonPub) else { throw GateError.notOffered }
    let body = try fill(code.asked, epoch: try await store.link().epoch)
    let owner = try await signing(ifStill: isAsked, keepsLook: false) {
      try await $0.sign(body, reason: reason)
    }
    let answer = try await engine.now(
      Mutation(
        kind: .other, route: "POST /devices/enrol",
        body: [
          "owner": try json(owner), "hostTag": .string(tag), "proof": .string(code.offer.proof),
        ]), patience: Self.reach)
    // The owner has just said whose it is.
    if let new = try? JSONDecoder().decode(EnrolAnswer.self, from: answer) {
      try? know(new.deviceId)
    }
  }

  /// The host calls the new Mac before it answers, and Xinu Host keeps its keys.
  private static let reach: Duration = .seconds(45)

  /// The yes to a restart of the Mac comes when everything on it has stopped, and what is on its way has 30 seconds.
  private static func patience(_ body: OwnerBody) -> Duration {
    if case .restart = body { reach } else { SyncEngine.tapPatience }
  }

  /// Who signs, when and in which epoch is set at the moment of signing.
  private func fill(_ body: OwnerBody, epoch: Int) throws -> OwnerBody {
    guard case .object(var fields) = try json(body) else { throw DaemonError.unreadable }
    fields["deviceId"] = .string(deviceId)
    fields["nonce"] = .string(Wire.nonce())
    fields["epoch"] = .integer(Int64(epoch))
    fields["expiresAt"] = .integer(Int64(now().addingTimeInterval(300).millis))
    guard let filled: OwnerBody = Lenient.decode(.object(fields)) else {
      throw DaemonError.unreadable
    }
    return filled
  }

  private static let placeRoute = "PUT /owner-place"

  /// `isHosted`: on the computer of another person the owner agrees to a version, and that person puts it in place.
  static func route(of body: OwnerBody, isHosted: Bool = false) throws
    -> (path: String, body: JSONObject)
  {
    switch body {
    case .policy, .folder: ("POST /policy/confirm", [:])
    case .limit: ("POST /limits/raise", [:])
    case .automation: ("POST /automations/enable", [:])
    case .resume: ("POST /resume", [:])
    case .call(let call): ("POST /calls/\(call.sheet.actionId)/sign", [:])
    case .phoneLine: ("POST /calls/line", [:])
    case .answering: ("POST /calls/answering", [:])
    case .houseRemove: ("POST /house/remove", [:])
    case .houseNoHeat(let thing): ("POST /house/parts/\(thing.part)/no-heat", [:])
    case .houseChoice(let thing): ("POST /house/parts/\(thing.part)/choice", [:])
    case .houseCamera(let camera): ("POST /house/parts/\(camera.part)/camera", [:])
    case .houseCameraSound(let camera): ("POST /house/parts/\(camera.part)/camera", [:])
    case .houseNetwork: ("POST /house/network", [:])
    case .siteFill(let fill): ("POST /accounts/\(fill.account)/fill", [:])
    case .codeSource(let source): ("POST /accounts/\(source.account)/code-source", [:])
    case .linkRelay: ("PUT /link/relay", [:])
    case .healthKinds: ("PUT /health-days/kinds", [:])
    case .ownerPlace: (placeRoute, [:])
    case .planLeave: ("PUT /models/leaves", [:])
    case .export(let export):
      (
        "POST /exports",
        [
          "space": .string(export.space),
          "recipients": .object(
            ["key": .string(export.recipients.key)].merging(
              export.recipients.recovery.map { ["recovery": .string($0)] } ?? [:]
            ) { $1 }),
        ]
      )
    case .purge(let purge):
      ("POST /memory/purge", ["refs": .array(purge.refs.map(JSONValue.string))])
    case .resolve(let resolve): ("POST /actions/\(resolve.actionId)/resolve", [:])
    case .proposal(let proposal):
      (
        "POST /proposals/\(proposal.proposalId)/resolve",
        ["decision": .string("accept"), "confirmReplace": .bool(proposal.confirmReplace)]
      )
    case .vaultSetup: ("POST /vault/setup", [:])
    case .vaultChoice(let choice): ("POST /vault/items/\(choice.item)/choice", [:])
    case .vaultDevice: ("POST /vault/device", [:])
    case .vaultRekey: ("POST /vault/rekey", [:])
    case .vaultShow: ("POST /vault/show", [:])
    // `open` signs it at the tap and sends it at once, and no sheet offers it.
    case .houseAct: throw GateError.notOffered
    // It goes with its terms (`confirm`).
    case .mandate: throw GateError.notOffered
    // `letIn` sends it, with the tag and the proof of the scanned offer.
    case .device: throw GateError.notOffered
    // The lock of the app sends these itself, a PIN with the digits that are not in the body.
    case .unlock, .lock, .pin: throw GateError.notOffered
    // It goes over the view's own line, on which the control then stays.
    case .takeover: throw GateError.notOffered
    case .release: (isHosted ? "POST /installation/ready" : "POST /update/start", [:])
    case .rollback: ("POST /update/back", [:])
    case .restart: ("POST /host/restart/prepare", [:])
    case .hostedNotice: ("POST /installation/notice", [:])
    case .retire: ("POST /installation/retire", [:])
    case .restore(let copy):
      (copy.step == .place ? "POST /restore/staging/place" : "POST /restore/staging", [:])
    }
  }

  /// Freezes a draft as the owner sees it and checks what came back (rule 24).
  /// `signature`: the block that goes out below the text, as the owner sees it.
  public func prepare(
    draft: DraftId, rev: Int, text: String, signature: String? = nil, target: SendTarget
  ) async throws
    -> (approval: VerifiedApproval, differences: [DraftDifference])
  {
    let answer = try await now(
      Mutation(
        kind: .other, route: "POST /drafts/\(draft)/prepare",
        body: [
          "rev": .integer(Int64(rev)), "text": .string(text), "target": try json(target),
        ]))
    guard let prepared: PrepareAnswer = Lenient.decode(answer) else {
      throw DaemonError.unreadable
    }
    return try verify(prepared: prepared, text: text, signature: signature, target: target)
  }

  public func json(_ value: some Encodable) throws -> JSONValue {
    try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
  }
}

/// The secret by which this device will know its daemon after a restore. The daemon takes one, once.
private actor Secret {
  private let vault: any KeyVault
  private let keys: KeyRef
  private let given: @Sendable () async -> Void
  private var isGiven = false

  init(vault: any KeyVault, keys: KeyRef, given: @escaping @Sendable () async -> Void) {
    self.vault = vault
    self.keys = keys
    self.given = given
  }

  /// A daemon that does not take it yet is asked again at the next connection.
  func give(to engine: SyncEngine) async {
    guard !isGiven, let secret = try? vault.continuitySecret(keys),
      await engine.give(secret: base64url(secret))
    else { return }
    isGiven = true
    await given()
  }
}

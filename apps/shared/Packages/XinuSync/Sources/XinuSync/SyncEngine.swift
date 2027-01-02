import Foundation
import XinuCompat
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore
import XinuVerify

/// What the owner did left this device, and no answer came back. Whether it was done is not known.
public struct NoWord: Error, Equatable {
  public init() {}
}

/// What the daemon says of the lock while the outbox is sent.
enum LockWord: Sendable, Equatable {
  case proved(OutboxItem, MessageAccepted)
  /// A message waits for the owner's face. `session`: the one that does not count for it.
  case wantsTheOwner(session: String?)
  /// It does not take this opening. The orders that were given in it go without a proof.
  case refused(session: String?, hasNoLock: Bool)
}

/// Keeps one verified connection while the app is open: proves the daemon, repairs the ledger, reads what was missed,
/// follows the stream and empties the outbox.
public actor SyncEngine {
  static let quietLimit: Duration = .seconds(45)
  /// The daemon sends a ping every 15 seconds. When one is late, the line may be dead already.
  static let lateLimit: Duration = .seconds(16)
  /// An app that nobody touches wakes no more often by itself (rule 30 of L35).
  static let idleLimit: Duration = .seconds(30)
  /// So much later is as good, and the system wakes once for several.
  static let lookSlack: Duration = .seconds(1)
  private static let backfilledThreads = 20
  /// A Mac can take the stream and go away before its first word. Nobody would end that wait.
  static let openLimit: Duration = .seconds(20)
  /// A busy Mac can refuse connections for some seconds. Until this many tries failed, or `quietTime` passed, the app only
  /// says that it connects.
  private static let quietTries = 5
  /// So many answers in a row about the clocks, and only a changed clock or the owner begins again.
  private static let clockTries = 2
  /// So many snapshots while it catches up, and it says that the daemon is not well (contracts section 4).
  private static let snapshotTries = 3
  /// How long a tap waits for a connection that is just coming back.
  static let tapPatience: Duration = .seconds(15)
  /// The page of a network can be done with at any moment (R-359).
  private static let signInPause: Duration = .seconds(3)

  let store: Store
  private(set) var daemon: Daemon
  private let notifier: any Notifier
  private let uploads: Uploads
  /// Messages whose files went a second time, because the daemon did not know them any more.
  private var broughtAgain: Set<String> = []
  private let live: LiveTexts
  private let news: News
  /// When the Mac is expected back from the restart that is prepared. The same as `News.macBackAt`.
  private var macBackAt: Millis?
  private let house: HouseFeed
  private let calls: CallFeed
  private let notes: (any OwnerNotes)?
  private let meetings: (any OwnerMeetings)?
  private let files: (any OwnerFiles)?
  /// Called when the daemon's own signature says that this device was revoked.
  let onRevoked: @Sendable () async -> Void
  let onEpoch: @Sendable (Int) async -> Void
  /// Called when the daemon says that the try-out is not there for this device.
  private let onTryOutEnd: @Sendable (TryOutEnd) async -> Void
  private let clock: any Clock<Duration>

  /// The wait before the next try.
  private var nap: Task<Void, Never>?
  private var loop: Task<Void, Never>?
  private var watch: Task<Void, Never>?
  private var socket: (any Socket)?
  /// The stream is being opened.
  private var opening: Task<any Socket, any Error>?
  private var heard: ContinuousClock.Instant = .now
  private var daemonClock = DaemonClock()
  private var current: LinkState = .connecting
  private var paused = false
  private var quietTime: Duration = .seconds(10)
  private var watchers: [UUID: AsyncStream<LinkState>.Continuation] = [:]
  private var presence: StreamPresence.Presence = .active
  private var houseChange: Task<Void, Never>?
  private var presenceStream: UUID?
  private var presenceWrite: Task<Void, any Error>?
  private var pendingScreens = 0
  /// The host proved itself in this try, and nothing stands before Stop and Deny, whatever else goes wrong. Each
  /// greeting begins without it.
  private var isProven = false
  private var flushing: Set<Lane> = []
  private var flushAgain: Set<Lane> = []
  private var refusals: [Lane: Pauses] = [:]
  private var retries: [Lane: Task<Void, Never>] = [:]
  /// Something new came or went over this connection, so it was worth making.
  private var gotThrough = false
  var opensWithin = SyncEngine.openLimit
  /// The talks that were asked for the number of their last message since the last snapshot.
  private var numbered: Set<ThreadId> = []
  private var dayRound: Task<Void, Never>?
  private var lastDayRound: Date?
  private var onLive: [@Sendable () async -> Void] = []
  private var onLock: @Sendable (LockWord) async -> Void = { _ in }
  private var faceTries: [String: Int] = [:]
  private var onLink: @Sendable (LinkView) async -> Void = { _ in }
  private var onNumbers: @Sendable (HealthState) async -> Void = { _ in }
  private var onPlace: @Sendable (PlaceAsked, Millis) async -> Void = { _, _ in }
  private var onConnections: [UUID: AsyncStream<Void>.Continuation] = [:]

  let transfers: Transfers

  init(
    store: Store, daemon: Daemon, notifier: any Notifier, live: LiveTexts, news: News,
    house: HouseFeed, calls: CallFeed, uploads: Uploads, notes: (any OwnerNotes)? = nil,
    meetings: (any OwnerMeetings)? = nil,
    files: (any OwnerFiles)? = nil,
    clock: any Clock<Duration> = ContinuousClock(),
    onEpoch: @escaping @Sendable (Int) async -> Void,
    onRevoked: @escaping @Sendable () async -> Void,
    onTryOutEnd: @escaping @Sendable (TryOutEnd) async -> Void = { _ in }
  ) {
    self.store = store
    (daemon.transport as? any RelayedTransport)?.pinDaemon(daemon.daemonPub)
    self.daemon = daemon
    self.notifier = notifier
    self.live = live
    self.news = news
    self.house = house
    self.meetings = meetings
    self.calls = calls
    self.notes = notes
    self.files = files
    self.uploads = uploads
    transfers = Transfers(daemon.transport.carriesOn ? .system : .link)
    self.clock = clock
    self.onEpoch = onEpoch
    self.onRevoked = onRevoked
    self.onTryOutEnd = onTryOutEnd
  }

  // MARK: State

  /// The present state, then each change.
  public var state: AsyncStream<LinkState> {
    let (stream, continuation) = AsyncStream.makeStream(
      of: LinkState.self, bufferingPolicy: .bufferingNewest(1))
    let id = UUID()
    watchers[id] = continuation
    continuation.onTermination = { [weak self] _ in
      Task { await self?.forget(id) }
    }
    continuation.yield(current)
    return stream
  }

  private func forget(_ id: UUID) { watchers[id] = nil }

  /// Tests do not wait as long as a person does.
  func stayQuiet(for time: Duration) { quietTime = time }

  private func set(_ state: LinkState) {
    guard state != current else { return }
    current = state
    for watcher in watchers.values { watcher.yield(state) }
  }

  /// The screen can still say so while a new greeting is on its way. Nothing leaves before that one is answered.
  var isLive: Bool { isProven && current.isLive }

  func whenLive(_ work: @escaping @Sendable () async -> Void) { onLive.append(work) }
  func whenLockSpeaks(_ work: @escaping @Sendable (LockWord) async -> Void) { onLock = work }
  func whenLinkChanges(_ work: @escaping @Sendable (LinkView) async -> Void) { onLink = work }
  func whenNumbersChange(_ work: @escaping @Sendable (HealthState) async -> Void) {
    onNumbers = work
  }
  /// A bot needs to know where this phone is, for one question. `Millis`: when the daemon asked.
  func whenPlaceIsAsked(_ work: @escaping @Sendable (PlaceAsked, Millis) async -> Void) {
    onPlace = work
  }

  /// Says that a connection changed. Which one it was is read again with all others.
  func connectionChanges() -> AsyncStream<Void> {
    let (stream, continuation) = AsyncStream.makeStream(
      of: Void.self, bufferingPolicy: .bufferingNewest(1))
    let id = UUID()
    onConnections[id] = continuation
    continuation.onTermination = { [weak self] _ in Task { await self?.forgetConnections(id) } }
    return stream
  }

  private func forgetConnections(_ id: UUID) { onConnections[id] = nil }

  // MARK: Life

  public func start() {
    guard loop == nil, current != .revoked else { return }
    loop = Task { await run() }
    Task { await uploads.look() }
  }

  public func stop() async {
    dayRound?.cancel()
    loop?.cancel()
    nap?.cancel()
    watch?.cancel()
    reconnect()
    for retry in retries.values { retry.cancel() }
    let ending = loop
    loop = nil
    await ending?.value
    isProven = false
    await live.endAll()
    if current != .revoked { set(.connecting) }
    daemon.transport.rested()
  }

  /// Returns when no further try follows.
  func gaveUp() async { await loop?.value }

  /// Drops the wait before the next try, as when the owner taps "Try again".
  public func retry() async {
    await stop()
    start()
  }

  /// The way out is another one, as from Wi-Fi to cellular. A stream over the old way can be dead without a word, so a
  /// new one begins at once, and what was missed is read before it.
  func pathChanged() {
    reconnect()
    opening?.cancel()
    nap?.cancel()
  }

  /// Somebody set the clock of this device.
  func clockChanged() async {
    if case .clock = current { await retry() }
  }

  private func rest(_ pause: Duration) async {
    let nap = Task { [clock] in
      _ = try? await clock.sleep(for: pause * .random(in: 0.8...1.2))
    }
    self.nap = nap
    if Task.isCancelled { nap.cancel() }
    await nap.value
  }

  /// What the way itself knows is worth more than how a single try ended.
  private func reason(_ error: any Error) -> any Error {
    // The system also calls a request cancelled when only its connection was closed.
    guard error is TransportError || error is CancellationError else { return error }
    if case TransportError.notListed = error { return error }
    return switch daemon.transport.path {
    case .noInternet: TransportError.noInternet
    case .signInPage: TransportError.signInPage
    case .unreachable: TransportError.unreachable
    case .open: error as? TransportError ?? .hostSilent
    }
  }

  private func run() async {
    var failures = 0
    var clocks = 0
    // Since when the link is gone.
    var began = ContinuousClock.now
    var pauses = Pauses.connecting
    // What was open before may be dead, also where nobody is in front.
    daemon.transport.woke()
    if presence != .active { daemon.transport.rested() }
    while !Task.isCancelled {
      var liveSince: ContinuousClock.Instant?
      var readsAgain = false
      do {
        defer { if liveSince != nil { began = .now } }
        try await connect { (failures, clocks, liveSince) = (0, 0, .now) }
      } catch  where Task.isCancelled {
        break
      } catch StoreError.hole, DaemonError.refused(ErrorBody.snapshotNeeded),
        TransportError.closed(4409)
      {
        readsAgain = true
        failures += 1
        if failures >= Self.quietTries { set(.daemonDown) }
      } catch {
        failures += 1
        let error = reason(error)
        let isEarly = failures < Self.quietTries && began.duration(to: .now) < quietTime
        let isOffline = [.noInternet, .signInPage].contains(error as? TransportError)
        if Self.mayPass(error), isEarly, !isOffline || failures == 1 {
          // What was said last stays until there is something new to say.
          if current.isLive { set(.connecting) }
        } else if await report(error) {
          break
        }
        if case DaemonError.clock = error { clocks += 1 } else { clocks = 0 }
        if clocks == Self.clockTries { break }
      }
      await live.endAll()
      let held = liveSince?.duration(to: .now) ?? .zero
      if gotThrough || held >= pauses.longest { pauses.reset() }
      gotThrough = false
      let isFirst = pauses.isFirst
      let pause = pauses.next()
      // What is missing is read at once, but only the first time.
      if !(readsAgain && isFirst) {
        await rest(current == .signInPage ? min(pause, Self.signInPause) : pause)
      }
    }
  }

  /// Whether the next try can go well without anybody doing something.
  private static func mayPass(_ error: any Error) -> Bool {
    switch error {
    case TransportError.notListed: false
    case is TransportError, DaemonError.down: true
    case DaemonError.unsigned(let body): body.tooOld == nil
    default: false
    }
  }

  /// Whether this says what became of a request: the Mac signed its answer, or did not take it for its time.
  private static func tells(_ error: any Error) -> Bool {
    switch error {
    case DaemonError.refused, DaemonError.clock, DaemonError.tooOld: true
    default: !(error is TransportError || error is DaemonError)
    }
  }

  /// Nothing goes to a host that did not prove itself, Stop included.
  private func say(tooOld side: LinkState.TooOld, isProven: Bool) async {
    self.isProven = isProven
    set(.tooOld(side, isProven: isProven))
    await flush()
  }

  /// Stop and Deny have a way of their own, so a large file before them holds nothing up.
  private enum Lane: CaseIterable {
    case urgent, rest

    var kinds: Set<Mutation.Kind> {
      switch self {
      case .urgent: Mutation.Kind.urgent
      case .rest: Set(Mutation.Kind.allCases).subtracting(Mutation.Kind.urgent)
      }
    }
  }

  /// While the Mac is made ready for a restart it begins nothing. So what the owner writes stays here, where they see that
  /// it waits and can take it back, and it goes out afterwards. Everything else goes as always.
  private var holdsMessages: Bool {
    guard let macBackAt else { return false }
    return daemon.now().millis < macBackAt + News.givesUp
  }
  private func kinds(of lane: Lane) -> Set<Mutation.Kind> {
    holdsMessages ? lane.kinds.subtracting([.message]) : lane.kinds
  }

  private func isOpen(_ lane: Lane) -> Bool { isLive || (isProven && lane == .urgent) }

  /// The daemon, for one request beside the loop. Each wait before a request can have ended the link, and what answers
  /// at this address then can be another host. So this is asked right before each one, and never once for several.
  private func proven(for lane: Lane = .rest) throws -> Daemon {
    guard isOpen(lane) else { throw TransportError.hostSilent }
    return daemon
  }

  /// The same for a file that goes up, when its turn has come.
  func provenForFiles() throws -> Daemon { try proven() }

  /// Returns true when there is nothing left to try.
  private func report(_ error: any Error) async -> Bool {
    switch error {
    case TransportError.noInternet: set(.noInternet)
    case TransportError.signInPage: set(.signInPage)
    case TransportError.unreachable: set(.unreachable)
    case TransportError.notListed(let word):
      guard let word, daemon.isGone(word) else {
        set(.notListed)
        return false
      }
      set(.revoked)
      await onRevoked()
      return true
    case TransportError.hostSilent, TransportError.closed:
      let last = try? await store.link().lastContact
      set(.hostSilent(last.map(Date.init(millis:)) ?? .distantPast))
    case DaemonError.notVerified, DaemonError.unreadable: set(.notVerified)
    case DaemonError.down: set(.daemonDown)
    case DaemonError.clock(let seconds): set(.clock(seconds))
    case DaemonError.refused(let body) where body.code == .deviceRevoked:
      set(.revoked)
      await onRevoked()
      return true
    case DaemonError.refused(let body) where daemon.isTryOut && body.tryOutEnd != nil:
      set(.daemonDown)
      if let end = body.tryOutEnd { await onTryOutEnd(end) }
      return true
    case DaemonError.tooOld(let side): await say(tooOld: side, isProven: true)
    case DaemonError.refused(let body) where body.tooOld != nil:
      if let side = body.tooOld { await say(tooOld: side, isProven: true) }
    case DaemonError.unsigned(let body) where body.tooOld != nil:
      if let side = body.tooOld { await say(tooOld: side, isProven: false) }
    case DaemonError.refused(let body) where body.isWaitingForUpdate:
      isProven = true
      set(.updateWaits)
    case DaemonError.refused(let body) where body.code == .noticePending:
      isProven = true
      set(.noticeWaits)
    case DaemonError.refused, DaemonError.unsigned: set(.daemonDown)
    default: set(.hostSilent(.distantPast))
    }
    return false
  }

  private func connect(_ connected: () -> Void) async throws {
    // From an earlier connection or start that ended before the snapshot was in.
    if try await store.link().needsSnapshot { await news.lostTrack() }
    // What answers at this address now can be another one than before.
    isProven = false
    // What was said last stays on the screen until a try succeeds, so it does not flicker.
    daemon.spoken.max = try await daemon.hello()
    if try await store.link().needsLedger { try await bringLedger() }
    // Reading what was missed can take long, or fail each time. Stop and Deny do not wait for it.
    isProven = true
    defer { isProven = false }
    await flush(.urgent)
    try await catchUp()
    let link = try await store.link()
    let socket = try await openStream(link)
    defer {
      socket.close()
      self.socket = nil
      watch?.cancel()
    }
    try Task.checkCancellation()
    self.socket = socket
    heard = .now
    daemonClock.begins()
    watchForSilence()
    // From the first ping on each change arrives live. What the owner changed elsewhere is read after it, so nothing
    // falls in between.
    while try await take(socket.receive()) != "ping" {}
    try await readState()
    connected()
    paused = link.paused
    set(paused ? .paused : .live)
    await house.say(.linked)
    await calls.say(.linked)
    do {
      try await follow(socket)
    } catch {
      endPresence()
      await changeHouse { $0.endLooks() }.value
      throw error
    }
  }

  private func follow(_ socket: any Socket) async throws {
    try Task.checkCancellation()
    presenceStream = UUID()
    try await queuePresence(on: socket).value
    for work in onLive { Task { await work() } }
    Task {
      await uploads.hurry()
      await flush()
    }
    Task { await fillOtherNumbers() }
    Task { await readKeptViews() }
    // What was read elsewhere while nobody listened.
    Task { await withdrawRead(shownTalks()) }
    while true {
      try Task.checkCancellation()
      let text = try await socket.receive()
      heard = .now
      try await take(text)
    }
  }

  /// Ends when this try ends, and when the way to the host becomes another one.
  private func openStream(_ link: Link) async throws -> any Socket {
    let opening = Task { [daemon] in
      try await daemon.stream(epoch: link.epoch, after: link.lastSeq)
    }
    self.opening = opening
    let limit = Task { [opensWithin] in
      if (try? await Task.sleep(for: opensWithin)) != nil { opening.cancel() }
    }
    defer {
      limit.cancel()
      self.opening = nil
    }
    return try await withTaskCancellationHandler {
      try await opening.value
    } onCancel: {
      opening.cancel()
    }
  }

  /// It wakes when the line could be late or dead, and not to look at one that lives.
  private func watchForSilence() {
    watch?.cancel()
    watch = Task { [clock] in
      while !Task.isCancelled {
        let quiet = heard.duration(to: .now)
        if quiet >= Self.quietLimit { return reconnect() }
        let isWatched = presence == .active
        if isWatched, quiet >= Self.lateLimit { await house.say(.doubtful) }
        try? await clock.sleep(
          for: Self.nextLook(after: quiet, isWatched: isWatched), tolerance: Self.lookSlack)
      }
    }
  }

  /// How long a line that has been quiet for so long needs no look. That a ping is late matters only to somebody who
  /// sees the house.
  static func nextLook(after quiet: Duration, isWatched: Bool) -> Duration {
    if isWatched { return (quiet < lateLimit ? lateLimit : quietLimit) - quiet }
    return max(quietLimit - quiet, idleLimit)
  }

  // MARK: Catching up

  /// After it returns the mirror is as the daemon's log was a moment ago.
  private func catchUp() async throws {
    var link = try await store.link()
    do {
      try await read(&link)
    } catch DaemonError.refused(let body) where body.code == .conflict && !daemon.isTryOut {
      // A restored daemon takes nothing from this device before its ledger, an empty list included.
      try await bringLedger()
      try await read(&link)
    }
  }

  private func bringLedger() async throws {
    let entries = try await store.ledger()
    do {
      let answer: LedgerAnswer = try await daemon.call(
        "POST", "/sync/ledger", LedgerRequest(entries: entries))
      try await store.ledgerTaken(answer)
    } catch DaemonError.refused(let body) where body.code == .unsupported {
      // A daemon without a ledger waits for none. The entries stay here for one that has it.
    }
  }

  private func read(_ link: inout Link) async throws {
    link = try await store.link()
    var snapshots = 0
    if link.needsSnapshot { try await readSnapshot(link, &snapshots) }
    var more = true
    while more {
      link = try await store.link()
      let page: RawPage
      do {
        page = try await daemon.get("/sync?after=\(link.lastSeq)&epoch=\(link.epoch)")
      } catch DaemonError.refused(let body) where body.code == .snapshotRequired {
        try await readSnapshot(link, &snapshots)
        continue
      }
      if let epoch = page.epoch, epoch != link.epoch {
        try await readSnapshot(link, &snapshots)
        continue
      }
      try await take(page.read())
      try await store.noteContact(at: daemon.now().millis, nextExpectedAt: page.nextExpectedAt)
      more = page.more
      // More is said to come, and nothing did.
      if more, try await store.link().lastSeq <= link.lastSeq {
        throw DaemonError.refused(.snapshotNeeded)
      }
    }
    await news.keptTrack()
    try await fillNumbers()
  }

  /// Whether the daemon keeps it now. The same one again changes nothing there.
  func give(secret: String) async -> Bool {
    guard isLive else { return false }
    let request = ContinuityRequest(clientOpId: UUID().uuidString.lowercased(), secret: secret)
    do {
      let _: JSONObject = try await daemon.call("POST", "/devices/continuity", request)
      return true
    } catch { return false }
  }

  func readState() async throws {
    var more = true
    while more {
      let after = try await store.link().stateSeq
      let page: StatePage = try await proven(for: .urgent).get("/state?after=\(after)")
      try await store.applyState(page.entries, stateSeq: page.stateSeq)
      more = page.more && page.stateSeq > after
    }
  }

  /// One cut through everything, in parts. Nothing is stored before the last of them is here.
  private func readSnapshot(_ link: Link, _ tries: inout Int) async throws {
    await news.lostTrack()
    guard tries < Self.snapshotTries else { throw DaemonError.refused(.snapshotNeeded) }
    tries += 1
    var snapshot = try Lenient.snapshot(
      await daemon.send("GET", "/snapshot?ledger=\(link.ledgerN)"))
    var next = snapshot.next.value
    while let token = next {
      let part = try Lenient.snapshot(await daemon.send("GET", "/snapshot?part=\(token)"))
      snapshot.join(part)
      next = part.next.value
      guard next != token else { throw DaemonError.refused(.snapshotNeeded) }
    }
    try await forget(snapshot.missed.flatMap(\.refs))
    await withdraw(snapshot.missed.flatMap { $0.reworded ?? [] })
    try await store.replace(with: snapshot)
    // The number before the first answer of a Mac is 0, and then nothing was read of it yet.
    macBackAt = nil
    await news.caughtUp(
      snapshot.missed, isReplaced: link.epoch != 0 && link.epoch != snapshot.epoch)
    numbered = []
    // The events that would have told the number are not read any more.
    await notifier.setBadge(snapshot.inbox.badge)
    if snapshot.epoch != daemon.epoch {
      daemon.epoch = snapshot.epoch
      await onEpoch(snapshot.epoch)
    }
  }

  /// A snapshot gives messages without their event number, and a read mark needs one.
  private func fillNumbers() async throws {
    for thread in try await unnumbered() { try await number(thread) }
  }

  /// The rest of them, beside everything else.
  private func fillOtherNumbers() async {
    while isLive, let threads = try? await unnumbered(), !threads.isEmpty {
      for thread in threads {
        // The next connection goes on with it.
        guard (try? await number(thread)) != nil else { return }
      }
    }
  }

  /// Each is asked once: one whose last events hold no message stays without, and must not hold up the others.
  private func unnumbered() async throws -> [ThreadId] {
    try await store.threadsWithoutSeq(limit: Self.backfilledThreads, except: numbered)
  }

  private func number(_ thread: ThreadId) async throws {
    _ = try await older(thread, before: nil)
    numbered.insert(thread)
  }

  /// Reads older events of a thread into the mirror. Returns whether there are still more.
  func older(_ thread: ThreadId, before: Int?) async throws -> Bool {
    let query = before.map { "?before=\($0)&limit=100" } ?? "?limit=100"
    // While it catches up too, which is before it is live.
    let page: RawPage = try await proven(for: .urgent).get("/threads/\(thread)/events\(query)")
    // A page with nothing in it is the end, whatever it says of more.
    let more = page.more && !page.events.isEmpty
    try await store.backfill(page.read(), of: thread, isWhole: !more)
    return more
  }

  // MARK: The stream

  /// Returns the type of the frame.
  @discardableResult
  private func take(_ text: String) async throws -> String {
    let value = try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    guard case .object(let fields) = value else { throw DaemonError.unreadable }
    guard case .string(let type)? = fields["type"] else {
      // A refusal instead of the first event: the cursor is too old, or from before a restore.
      guard let error: ErrorBody = Lenient.decode(value) else { throw DaemonError.unreadable }
      // The daemon proved itself in the greeting and at the opening of this stream.
      if let side = error.tooOld { throw DaemonError.tooOld(side) }
      guard error.code == .snapshotRequired else { throw DaemonError.unsigned(error) }
      await news.lostTrack()
      try await store.askForSnapshot()
      throw DaemonError.refused(.snapshotNeeded)
    }
    switch type {
    case "ping":
      if case .integer(let time)? = fields["at"] { daemonClock.heard(Millis(time)) }
      if pendingScreens > 0, case .string(let screen)? = fields["lookScreen"] {
        // Replies arrive in order. A previous foreground may have ended while its ping travelled.
        pendingScreens -= 1
        if pendingScreens == 0, presence == .active {
          await changeHouse { $0.foreground(screen) }.value
        }
      }
      try await store.noteContact(at: daemon.now().millis)
      if DayServices.enabled, dayRound == nil,
        daemon.now().timeIntervalSince(lastDayRound ?? .distantPast) >= 45
      {
        lastDayRound = daemon.now()
        dayRound = Task { [daemon] in
          await DayRound.run(daemon)
          dayRound = nil
        }
      }
    case "message.delta", "state.changed", "house.now", "house.frame", "place.asked", "notes.asked",
      "meeting.asked", "files.request", "call.now":
      if let frame: LiveFrame = Lenient.decode(value) { try await take(frame) }
    default:
      if fields["seq"] != nil, let event = Lenient.event(value) { try await take([event]) }
    }
    return type
  }

  private func take(_ frame: LiveFrame) async throws {
    switch frame.payload {
    case .messageDelta(let delta):
      if let thread = frame.threadId { await live.add(delta, thread: thread) }
    case .stateChanged(let entry):
      try await store.applyState([entry])
      if entry.key.hasPrefix("read:") {
        await withdrawRead([ThreadId(entry.key.dropFirst("read:".count))])
      }
    // What the house is now goes to who looks at it, and to no table.
    case .houseNow(let now): await house.say(.now(now, at: frame.at))
    // What is said on the telephone is read along and kept nowhere here.
    case .callNow(let now): await calls.say(.now(now))
    // The phone takes seconds to find out where it is, and the stream goes on meanwhile.
    case .placeAsked(let ask):
      if let at = frame.at { Task { [onPlace] in await onPlace(ask, at) } }
    // To the one view that looks, and to no table either.
    case .houseFrame(let frame): await house.show(frame)
    // The owner may have to allow it first, and the stream goes on meanwhile.
    case .notesAsked(let ask): Task { await answer(ask) }
    case .meetingAsked(let ask): Task { await answer(ask) }
    case .filesRequest(let ask): Task { await daemon.answerFiles(ask, using: files) }
    case .unknown: break
    }
  }

  /// Says where this device is, for this one question. Without an answer the Mac waits for a while and asks in words, so
  /// one that gets lost is not sent again.
  func answer(_ askId: String, place: PhonePoint?) async {
    let answer = PlaceAnswer(askId: askId, place: place)
    let _: JSONObject? = try? await daemon.call("POST", "/place/answers", answer)
  }

  /// Looks in Apple's Notes for this one question. Nothing of it is kept here, and an answer that gets lost is not sent
  /// again: the Mac with Xinu Host stops waiting and says so.
  private func answer(_ ask: NotesAsked) async {
    let answer = await notes?.answer(ask) ?? NotesAnswer(askId: ask.askId, reason: .failed)
    let _: JSONObject? = try? await daemon.call("POST", "/notes/answers", answer)
  }

  /// Begins or ends the notes of a meeting on this Mac. macOS may have to ask the owner first, so this can take a minute.
  private func answer(_ ask: MeetingAsked) async {
    let answer = await meetings?.answer(ask) ?? MeetingSaid(askId: ask.askId, reason: .unsupported)
    let _: JSONObject? = try? await daemon.call("POST", "/meetings/answers", answer)
  }

  private func take(_ events: [EventFrame]) async throws {
    // A notice goes before the row, so that a crash in between repeats this and never skips it.
    try await forget(events.flatMap(Self.forgotten))
    await withdraw(events.flatMap(Self.reworded) + events.flatMap(Self.handled))
    try await store.apply(events)
    if !events.isEmpty { gotThrough = true }
    await news.take(events)
    let held = holdsMessages
    for event in events { macBackAt = News.backAt(macBackAt, after: event.payload) }
    if held, !holdsMessages { Task { await flush() } }
    // One word for all of them: the house is read whole.
    if events.contains(where: { if case .houseChanged = $0.payload { true } else { false } }) {
      await house.say(.changed)
    }
    for event in events {
      switch event.payload {
      case .messageCreated(let change):
        if change.message.role != .owner, let thread = event.threadId {
          await live.end(thread, message: change.message.id)
        }
      case .messageBlock(let change):
        if let thread = event.threadId { await live.end(thread, message: change.messageId) }
      case .runState(let change):
        if ![.queued, .running, .needsOwner].contains(change.state), let thread = event.threadId {
          await live.end(thread)
        }
      case .systemPaused: setPaused(true)
      case .systemResumed: setPaused(false)
      case .purgeApplied: Task { await uploads.look() }
      case .linkChanged(let change): await onLink(change.link)
      case .numbersChanged(let change): await onNumbers(change.state)
      case .connectionChanged: for page in onConnections.values { page.yield() }
      case .inboxChanged(let change): await notifier.setBadge(change.badge)
      default: break
      }
    }
    // The list is read whole, so once for all of them.
    if events.contains(where: { if case .botChanged = $0.payload { true } else { false } }) {
      await readBots()
    }
    if events.contains(where: Self.changesKeptViews) { await readKeptViews() }
  }

  private func setPaused(_ value: Bool) {
    paused = value
    if current.isLive { set(value ? .paused : .live) }
  }

  private func readBots() async {
    guard let answer: BotsAnswer = try? await proven(for: .urgent).get("/bots") else { return }
    try? await store.setBots(answer.bots)
  }

  /// Whole, as what a snapshot jumped over did not come as events. A daemon without such views says that it knows no
  /// such list, and then this device has none.
  private func readKeptViews() async {
    for _ in 0..<Self.keptTries {
      guard let link = try? await store.link(),
        let answer: KeptViewsAnswer = try? await proven(for: .urgent).get("/views"),
        let isTaken = try? await store.setKeptViews(answer.views, asked: link)
      else { return }
      if isTaken { return }
    }
  }

  /// A list that a change overtook this often is left to the events and the next connection.
  private static let keptTries = 3

  /// What was forgotten or lost words has left the list of this device, and only the daemon knows whether it is kept.
  private static func changesKeptViews(_ event: EventFrame) -> Bool {
    guard case .purgeApplied(let purge) = event.payload else { return false }
    return (purge.reworded ?? []).contains { $0.hasPrefix("vw_") }
  }

  private static func forgotten(_ event: EventFrame) -> [String] {
    if case .purgeApplied(let purge) = event.payload { purge.refs } else { [] }
  }

  /// The talks and cards that stay and lost words: a notice of them can still say those.
  private static func reworded(_ event: EventFrame) -> [String] {
    if case .purgeApplied(let purge) = event.payload { purge.reworded ?? [] } else { [] }
  }

  /// The ids whose notifications have no use any more.
  private static func handled(_ event: EventFrame) -> [String] {
    switch event.payload {
    case .cardUpdated(let change) where change.card.state != .open: notices(of: change.card)
    case .cardSeen(let change): notices(of: change.card)
    default: []
    }
  }

  /// A reminder stands under its firing, as this device may have set it itself.
  private static func notices(of card: CardRecord) -> [String] {
    guard case .reminder(let body) = card.body else { return [card.id] }
    return [card.id, FiringNotice.id(of: body.firingId)]
  }

  private func withdraw(_ ids: [String]) async {
    await notifier.withdraw(answered: ids)
  }

  /// The notice of an answer stands under its talk, and what was forgotten is a message or a run. Of one that is not
  /// here any notice can tell, so all of them go: what is unread is still in the inbox.
  private func forget(_ refs: [String]) async throws {
    // The store advances its cursor only after local audio is gone, also when a snapshot skips the event.
    let ids = refs.filter { $0.hasPrefix("mtg_") }
    if !ids.isEmpty { await meetings?.forget(ids) }
    let talks = try await store.talks(of: refs)
    var reminders: [String] = []
    for id in refs {
      if let card = try await store.card(id) { reminders += Self.notices(of: card) }
    }
    await withdraw(refs + talks.found + reminders)
    // The service of the system can stand still, and nothing else waits for it.
    if !talks.isWhole { Task { await withdraw(shownTalks()) } }
  }

  /// Whichever device they were read on: of what is read no notice is needed.
  func withdrawRead(_ talks: [ThreadId]) async {
    await withdraw((try? await store.read(among: talks)) ?? [])
  }

  private func shownTalks() async -> [ThreadId] {
    await notifier.delivered().filter { $0.hasPrefix("thr_") }
  }

  // MARK: Presence

  func set(presence: StreamPresence.Presence) async {
    guard presence != self.presence else { return }
    self.presence = presence
    if socket != nil { watchForSilence() }
    if loop != nil { wakeOrRest() }
    let local = changeHouse {
      if presence == .active { $0.say(.doubtful) } else { $0.endLooks() }
    }
    guard let socket, presenceStream != nil else { return await local.value }
    try? await queuePresence(on: socket).value
  }

  /// Playback ends in order with the other local changes, without waiting for a socket write.
  private func changeHouse(
    _ change: @escaping @MainActor @Sendable (HouseFeed) -> Void
  ) -> Task<Void, Never> {
    let next = Task { @MainActor [house, previous = houseChange] in
      await previous?.value
      change(house)
    }
    houseChange = next
    return next
  }

  /// A line in front is asked every few seconds whether it lives, and one that nobody looks at is not.
  private func wakeOrRest() {
    if presence == .active { daemon.transport.woke() } else { daemon.transport.rested() }
  }

  private func queuePresence(on socket: any Socket) -> Task<Void, any Error> {
    // Reserve this frame's place before either the main actor or the preceding send can suspend us.
    let frame = StreamPresence(
      presence: presence, timeZone: TimeZone.current.identifier, kit: StreamPresence.ownKit)
    if presence == .active { pendingScreens += 1 }
    let write = Task { [previous = presenceWrite, houseChange, stream = presenceStream] in
      await houseChange?.value
      try await previous?.value
      guard stream == presenceStream else { throw CancellationError() }
      do {
        let bytes = try daemon.bytes(frame, for: "WS", "/stream")
        try await socket.send(String(decoding: bytes, as: UTF8.self))
      } catch {
        // After a lost transition only a new stream can establish the current foreground.
        socket.close()
        throw error
      }
    }
    presenceWrite = write
    return write
  }

  private func endPresence() {
    presenceStream = nil
    presenceWrite = nil
    pendingScreens = 0
  }

  // MARK: Outbox

  /// Sends what waits, oldest first, one at a time in each lane. Every try carries the same `clientOpId`.
  func flush() async {
    // The files of a message go first and in their own way. The last of them comes back here.
    Task { await uploads.look() }
    async let urgent: Void = flush(.urgent)
    async let rest: Void = flush(.rest)
    _ = await (urgent, rest)
  }

  private func flush(_ lane: Lane) async {
    flushAgain.insert(lane)
    guard flushing.insert(lane).inserted else { return }
    defer { flushing.remove(lane) }
    while flushAgain.remove(lane) != nil {
      while isOpen(lane),
        let item = try? await store.nextToSend(at: daemon.now().millis, only: kinds(of: lane))
      {
        do {
          let (method, path) = Self.split(item.mutation.route)
          let body = try daemon.spoken.fit(method, path, item.mutation.body)
          // Every try is the same bytes, also to a daemon that was updated in between.
          if body != item.mutation.body { try await store.shorten(item.id, to: body) }
          let answer = try await proven(for: lane).send(
            method, path, Daemon.bytes(body), mutation: true)
          if item.mutation.kind == .message,
            let taken = try? JSONDecoder().decode(MessageAccepted.self, from: answer)
          {
            await live.began(taken.runId, by: item.id)
            if body["session"] != nil { await onLock(.proved(item, taken)) }
          }
          if item.mutation.kind == .opening, await wasNotOpened(item, answer) { continue }
          if let reason = Self.undone(item.mutation, answer) {
            try await store.settle(item.id, .refused, error: reason)
          } else {
            try await store.settle(item.id, .accepted)
          }
          refusals[lane] = nil
          gotThrough = true
        } catch DaemonError.refused(let body) {
          if await refused(item, body, lane) { return }
        } catch DaemonError.tooOld(.daemon) {
          // It asks for something that comes with an update of the Mac. The rest does not wait for it.
          if item.mutation.kind == .opening {
            await refused(opening: item, .daemonTooOld)
          } else {
            try? await store.settle(item.id, .refused, error: .daemonTooOld)
          }
        } catch {
          // The item stays as it is and goes again with the next connection.
          reconnect()
          return
        }
      }
    }
  }

  /// Why nothing came of what was taken. A run goes on after a Stop when the owner asked it something more on another
  /// device since the tap. A tap on a view starts nothing while the bot is still at the last one, or after too many.
  private static func undone(_ mutation: Mutation, _ answer: Data) -> ErrorCode? {
    if mutation.kind == .cancel {
      guard let answer = try? JSONDecoder().decode(CancelAnswer.self, from: answer), !answer.stopped
      else { return nil }
      return ErrorCode(rawValue: answer.reason?.rawValue ?? "")
    }
    guard mutation.isTapOnView else { return nil }
    let held = (try? JSONDecoder().decode(ViewActAnswer.self, from: answer))?.held
    return held.map { ErrorCode(rawValue: $0.why.rawValue) }
  }

  /// Returns true when this lane stops for now.
  private func refused(_ item: OutboxItem, _ body: ErrorBody, _ lane: Lane) async -> Bool {
    if daemon.isTryOut, body.tryOutEnd != nil {
      // The stream may not have heard of the end. Let the connection loop see it on
      // this copy's own sync route, even if another copy has taken its place.
      reconnect()
      return true
    }
    if let side = body.tooOld {
      // Nothing is wrong with the item. It waits until the two understand each other again.
      try? await store.settle(item.id, .queued)
      let isUrgent = item.mutation.kind.isUrgent
      if !isUrgent { await say(tooOld: side, isProven: true) }
      reconnect()
      return true
    }
    if body.isWaitingForUpdate {
      // It waits too, and the next connection says for what.
      try? await store.settle(item.id, .queued)
      reconnect()
      return true
    }
    if body.needsSnapshot {
      await news.lostTrack()
      try? await store.askForSnapshot()
      reconnect()
      return true
    }
    if item.mutation.kind == .opening {
      // An error of the lock must not hold up what the owner said. It may pass, so it goes a few times.
      if body.retryable, faceTries[item.id, default: 0] < Self.openingTries {
        faceTries[item.id, default: 0] += 1
        later(lane)
        return true
      }
      await refused(opening: item, body.code)
      return false
    }
    if item.mutation.kind == .message, await wantsTheOwner(item, body) { return false }
    // Without proof the daemon keeps the typed reply on its draft. A notice never asks for another look.
    if item.mutation.kind == .answer, item.session != nil,
      body.isAppClosed || body.code == .badSignature
        || (body.maxBytes == nil && [.invalidArgument, .unsupported].contains(body.code)),
      (try? await store.unprove(item.id)) == true
    {
      return false
    }
    if body.retryable {
      later(lane)
      return true
    }
    if body.code == .notFound, broughtAgain.insert(item.id).inserted,
      (try? await store.forgetUploads(of: item)) == true
    {
      try? await store.settle(item.id, .queued)
      Task { await uploads.look() }
      return false
    }
    // A permission that is not there any more is as ended as the owner wants it.
    let isDone = item.mutation.kind == .revoke && body.code == .notFound
    try? await store.settle(
      item.id, isDone ? .accepted : .refused, error: body.code, maxBytes: body.maxBytes)
    return false
  }

  // MARK: The lock

  private static let openingTries = 2

  /// Returns true when the message goes another way than it came: with a new proof, or without one.
  ///
  /// The owner is asked for their face once for each message. When the daemon does not take the second proof either, it
  /// goes without one, and what it orders waits on a sheet as it did before there was a lock.
  private func wantsTheOwner(_ item: OutboxItem, _ body: ErrorBody) async -> Bool {
    let isFalse = body.code == .badSignature && item.session != nil
    if body.isAppClosed || isFalse {
      faceTries[item.id, default: 0] += 1
      if faceTries[item.id] == 1 {
        try? await store.waitForOwner(item.id)
        await onLock(.wantsTheOwner(session: item.session))
        return true
      }
      return (try? await store.unprove(item.id)) == true
    }
    // A daemon that was put back to an earlier version does not know the proof.
    guard [.invalidArgument, .unsupported].contains(body.code), body.maxBytes == nil else {
      return false
    }
    return (try? await store.unprove(item.id)) == true
  }

  /// The daemon answered and has not opened: true, and nothing of it is left here.
  private func wasNotOpened(_ item: OutboxItem, _ answer: Data) async -> Bool {
    let said = try? JSONDecoder().decode(UnlockAnswer.self, from: answer)
    guard said?.state != .open else { return false }
    await refused(opening: item, .unsupported)
    return true
  }

  private func refused(opening item: OutboxItem, _ code: ErrorCode) async {
    try? await store.drop(opening: item.id)
    await onLock(
      .refused(session: item.opens, hasNoLock: [.unsupported, .notFound].contains(code)))
  }

  /// One timer for each lane. A new one takes the place of the last.
  private func later(_ lane: Lane) {
    let pause = refusals[lane, default: .refused].next()
    retries[lane]?.cancel()
    retries[lane] = Task { [weak self, clock] in
      guard (try? await clock.sleep(for: pause)) != nil else { return }
      await self?.again(lane)
    }
  }

  private func again(_ lane: Lane) async {
    // It has rung, so the next one must not end what follows here.
    retries[lane] = nil
    await flush(lane)
  }

  /// Ends the stream. The loop begins a new one, and what waits goes with it.
  func reconnect() {
    endPresence()
    socket?.close()
  }

  /// What a daemon answers while an unfinished update waits for the owner.
  private static let whileWaiting: Set<String> = [
    "GET /update", "POST /update/back", "POST /update/again",
  ]
  /// The same before the person has read who runs the computer.
  private static let beforeNotice: Set<String> = [
    "GET /installation", "POST /installation/notice", "POST /pause",
  ]
  private func takes(_ route: String) -> Bool {
    switch current {
    case .updateWaits: Self.whileWaiting.contains(route)
    case .noticeWaits: Self.beforeNotice.contains(route)
    default: current.isLive
    }
  }

  /// Whether the Mac is new enough for this route. A screen that needs it says so in its own place.
  func has(_ route: String) -> Bool { daemon.spoken.has(route) }

  /// Camera deadlines use the same clock as the tap that opened the look.
  func lookTime() -> Millis? { daemonClock.time(at: .now) }

  #if DEBUG
    /// For a test, since what ships has nothing yet that is newer than its daemon.
    func know(_ additions: [Addition]) { daemon.spoken.additions = additions }
  #endif

  /// What a screen asks for. It goes over the same live, verified link as everything else, or not at all.
  func read(_ path: String) async throws -> Data {
    guard isProven, takes("GET \(path)") else { throw TransportError.hostSilent }
    return try await daemon.send("GET", path)
  }

  /// A socket of its own beside the stream, on a live, verified link.
  func line(_ path: String) async throws -> any Socket {
    let daemon = try proven()
    guard let epoch = daemon.epoch else { throw TransportError.hostSilent }
    return try await daemon.stream(path, epoch: epoch, after: 0)
  }

  /// The same for a file, which goes to the disk as it comes. Gives the digest of its bytes.
  func fetch(_ path: String, to file: BodyFile, isUnasked: Bool) async throws -> Sha256 {
    guard isLive else { throw TransportError.hostSilent }
    return try await transfers.inTurn(isUnasked ? .unasked : .opened, path) {
      try await whole(path, to: file, isUnasked: isUnasked)
    }
  }

  /// A file that breaks off goes on from where it stopped, over whichever way there is by then, until nothing more of it
  /// has come for so many tries. One of which nothing has come yet fails at once, like all that is asked for.
  private func whole(
    _ path: String, to file: BodyFile, isUnasked: Bool
  ) async throws -> Sha256 {
    var (had, quiet) = (0, 0)
    while true {
      do {
        let current = try proven()
        let limit = current.transport.isCostly ? Self.largestUnaskedCostly : Self.largestUnasked
        return try await current.fetch(path, to: file, atMost: isUnasked ? limit : nil)
      } catch {
        quiet = file.size > had ? 0 : quiet + 1
        had = file.size
        guard had > 0, quiet < Self.fileTries, Self.mayPass(error) else { throw error }
      }
      try await clock.sleep(for: Self.filePause)
    }
  }
  static let fileTries = 30
  private static let filePause: Duration = .seconds(1)

  /// What is loaded without a tap of the owner, in bytes: over Wi-Fi, and where each byte costs something.
  static let largestUnasked = 25_000_000
  static let largestUnaskedCostly = 5_000_000

  static func split(_ route: String) -> (method: String, path: String) {
    let parts = route.split(separator: " ", maxSplits: 1).map(String.init)
    return (parts[0], parts.count > 1 ? parts[1] : "/")
  }

  func put(_ key: StateKey, _ value: JSONValue, baseRev: Int) async throws -> StatePutAnswer {
    try await proven().call(
      "PUT", "/state/\(key.wire)", StatePut(baseRev: baseRev, value: value))
  }

  /// Throws unless the paired daemon proves itself over that other way in time.
  func greet(
    over other: any Transport, within limit: Duration, _ clock: any Clock<Duration>
  ) async throws {
    // It may have been updated since this device last got through.
    daemon.spoken.max = try await asked(within: limit, clock) { [daemon] in
      try await daemon.over(other).hello()
    }
  }

  /// A question over a way that was greeted a moment ago, for what the present one can no longer say.
  func read(
    _ path: String, over other: any Transport, within limit: Duration, _ clock: any Clock<Duration>
  ) async throws -> Data {
    try await asked(within: limit, clock) { [daemon] in
      try await daemon.over(other).send("GET", path)
    }
  }

  private func asked<T: Sendable>(
    within limit: Duration, _ clock: any Clock<Duration>,
    _ work: @escaping @Sendable () async throws -> T
  ) async throws -> T {
    let asking = Task { try await work() }
    let timer = Task {
      if (try? await clock.sleep(for: limit)) != nil { asking.cancel() }
    }
    defer { timer.cancel() }
    return try await asking.value
  }

  /// One operation over a way that was greeted a moment ago. It needs nothing of the present one, which may be the
  /// reason for it, and is sent once.
  func now(_ mutation: Mutation, over other: any Transport) async throws -> Data {
    let (method, path) = Self.split(mutation.route)
    var body = mutation.body
    body["clientOpId"] = .string(UUID().uuidString.lowercased())
    let daemon = daemon.over(other)
    return try await daemon.send(
      method, path, daemon.bytes(body, for: method, path), mutation: true)
  }

  /// One order while nothing else may go, as from the cover of a locked app. The sync stays as it is: nothing is read, and
  /// nothing that waits is sent. The daemon proves itself before it hears a word. Where the way breaks off, the same bytes
  /// go again until `limit`, and it carries them out once.
  func alone(_ mutation: Mutation, within limit: Duration) async throws -> Data {
    let (method, path) = Self.split(mutation.route)
    var fields = mutation.body
    fields["clientOpId"] = .string(UUID().uuidString.lowercased())
    // What was open before the app was locked may be dead. Nobody looks at it after this either.
    daemon.transport.woke()
    daemon.transport.rested()
    return try await asked(within: limit, ContinuousClock()) { [daemon, fields, clock] in
      var daemon = daemon
      var sent: Data?
      while true {
        do {
          daemon.spoken.max = try await daemon.hello()
          let bytes = try sent ?? daemon.bytes(fields, for: method, path)
          sent = bytes
          return try await daemon.send(method, path, bytes, mutation: true)
        } catch  where Self.mayPass(error) && !Task.isCancelled {
          try await clock.sleep(for: .milliseconds(200))
        }
      }
    }
  }

  /// For what is good for this moment only and is never repeated: it goes once, on a live, verified link, or not at all.
  /// `tapped` goes with it as `at`, in the daemon's own time.
  func once(
    _ route: String, _ body: JSONObject? = nil, tapped: ContinuousClock.Instant? = nil
  ) async throws -> Data {
    guard isProven, takes(route) else { throw TransportError.hostSilent }
    let (method, path) = Self.split(route)
    guard var body else { return try await daemon.send(method, path) }
    if let tapped {
      guard let time = daemonClock.time(at: tapped) else { throw TransportError.hostSilent }
      body["at"] = .integer(Int64(time))
    }
    return try await daemon.send(method, path, daemon.bytes(body, for: method, path))
  }

  /// For what may never wait in the outbox: it goes on a live, verified link or not at all. When the link is cut on the
  /// way, the same operation goes again as soon as the link is back, so that it is carried out once. `unsent` is thrown
  /// when nothing left this device. With `waits` it also waits for a link that is being made. `times` go with it in the
  /// daemon's own time, which is known once there is a link. `NoWord` is thrown when it left and nothing came back.
  func now(
    _ mutation: Mutation, as op: UUID = UUID(), patience: Duration = SyncEngine.tapPatience,
    waits: Bool = false, times: TapTimes? = nil, unsent: any Error = TransportError.hostSilent
  ) async throws -> Data {
    guard takes(mutation.route) || (waits && current == .connecting) else {
      throw unsent
    }
    let (method, path) = Self.split(mutation.route)
    var body = mutation.body
    body["clientOpId"] = .string(op.uuidString.lowercased())
    let end = ContinuousClock.now + patience
    // Every try is the same bytes, so that the daemon knows it again.
    var sent: Data?
    var hasLeft = false
    while true {
      if isProven, takes(mutation.route) {
        hasLeft = true
        for (name, after) in times?.fields ?? [:] where sent == nil {
          body[name] = times.flatMap { daemonClock.time(at: $0.tapped + after) }
            .map { .integer(Int64($0)) }
        }
        let bytes = try sent ?? daemon.bytes(body, for: method, path)
        sent = bytes
        do { return try await daemon.send(method, path, bytes, mutation: true) } catch {
          // Whoever has given up on this says nothing about the connection, which may be another one by now.
          if Task.isCancelled { throw Self.tells(error) ? error : NoWord() }
          if let side = (error as? DaemonError)?.body?.tooOld {
            await say(tooOld: side, isProven: true)
            reconnect()
            throw DaemonError.tooOld(side)
          }
          guard Self.mayPass(error), ContinuousClock.now < end else {
            throw Self.tells(error) ? error : NoWord()
          }
          reconnect()
        }
      }
      try await clock.sleep(for: .milliseconds(200))
      // Another state says that the link will not be back soon.
      guard takes(mutation.route) || current == .connecting, ContinuousClock.now < end else {
        throw hasLeft ? NoWord() : unsent
      }
    }
  }
}

extension ErrorBody {
  /// The limit that was passed, when the refusal is about a size.
  public var maxBytes: Int? {
    guard code == .invalidArgument, case .integer(let limit)? = details?["maxBytes"] else {
      return nil
    }
    return Int(limit)
  }

  /// The vault's key changes only once the update of the Mac has settled.
  public var waitsForUpdate: Bool {
    code == .conflict && details?["reason"] == .string("update_unsettled")
  }

  /// Not a refusal: what was signed is kept, and counts as soon as Xinu Host answers.
  public var countsLater: Bool { code == .timeout && details?["reason"] == .string("counts_later") }

  /// The owner has not said yet that this device is theirs. The message says where to.
  public var isNotYoursYet: Bool {
    code == .policyBlocked && details?["reason"] == .string("not_yours_yet")
  }

  static let snapshotNeeded = ErrorBody(
    code: .snapshotRequired, message: "", retryable: true)
}

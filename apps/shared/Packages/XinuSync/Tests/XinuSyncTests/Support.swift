import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore
import XinuVerify

@testable import XinuSync

/// Waits for something another task brings about, at most five seconds.
@MainActor
func eventually(
  _ what: Comment, _ location: SourceLocation = #_sourceLocation,
  _ holds: () async throws -> Bool
) async throws {
  for _ in 0..<1000 {
    if try await holds() { return }
    try await Task.sleep(for: .milliseconds(5))
  }
  Issue.record(what, sourceLocation: location)
}

/// What one test opened, and the folders in which it did. The apps end first, and then the folders go: the engine of an
/// app that still runs asks a store without its folder again and again, beside every test that follows.
final class Opened: Sendable {
  @TaskLocal static var here: Opened?
  private let state = Mutex<(clients: [Client], folders: [URL])>(([], []))

  /// A folder for this test alone. Whoever opens something in it makes it.
  static func folder(_ location: SourceLocation = #_sourceLocation) -> URL {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    if here == nil { Issue.record("its suite has no `.closesFirst`", sourceLocation: location) }
    here?.state.withLock { $0.folders.append(folder) }
    return folder
  }

  static func note(_ client: Client) -> Client {
    here?.state.withLock { $0.clients.append(client) }
    return client
  }

  fileprivate func end() async {
    let (clients, folders) = state.withLock { $0 }
    for client in clients { await client.quit() }
    for folder in folders { try? FileManager.default.removeItem(at: folder) }
  }
}

/// For a suite whose tests keep stores on the disk.
struct ClosesFirst: SuiteTrait, TestTrait, TestScoping {
  let isRecursive = true
  func provideScope(
    for test: Test, testCase: Test.Case?, performing function: @Sendable () async throws -> Void
  ) async throws {
    let opened = Opened()
    let ended: Result<Void, any Error>
    do {
      try await Opened.$here.withValue(opened) { try await function() }
      ended = .success(())
    } catch { ended = .failure(error) }
    await opened.end()
    try ended.get()
  }
}

extension Trait where Self == ClosesFirst {
  static var closesFirst: Self { Self() }
}

/// Sleeps a thousandth of what is asked, so that waits of the engine take no time.
struct QuickClock: Clock {
  private let base = ContinuousClock()
  var now: ContinuousClock.Instant { base.now }
  var minimumResolution: Duration { base.minimumResolution }
  func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
    try await base.sleep(for: base.now.duration(to: deadline) / 1000)
  }
}

/// As quick as that, but for one wait of a given length: that lasts until a test lets it go.
final class HoldingClock: Clock {
  private let quick = QuickClock()
  private let next = Mutex<Duration?>(nil)
  private let held = Mutex(false)
  var now: ContinuousClock.Instant { quick.now }
  var minimumResolution: Duration { quick.minimumResolution }
  var isHolding: Bool { held.withLock { $0 } }
  func holdsNext(_ time: Duration) { next.withLock { $0 = time } }
  func letGo() { held.withLock { $0 = false } }
  func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
    // Whoever does not wait any more takes the place of nobody.
    try Task.checkCancellation()
    let time = now.duration(to: deadline)
    let isHeld = next.withLock { next in
      guard tolerance == nil, let length = next, time <= length, time > length / 2 else {
        return false
      }
      next = nil
      return true
    }
    guard isHeld else { return try await quick.sleep(until: deadline, tolerance: tolerance) }
    held.withLock { $0 = true }
    while isHolding { try await Task.sleep(for: .milliseconds(5)) }
  }
}

/// Notes how long each wait would be, and waits as little as the quick one. Its time stands still.
final class NotingClock: Clock {
  struct Instant: InstantProtocol {
    var at: Duration
    func advanced(by duration: Duration) -> Instant { Instant(at: at + duration) }
    func duration(to other: Instant) -> Duration { other.at - at }
    static func < (left: Instant, right: Instant) -> Bool { left.at < right.at }
  }
  private let noted = Mutex<[(time: Duration, isLook: Bool)]>([])
  var all: [Duration] { noted.withLock { $0.map(\.time) } }
  /// Without the looks at a line that may have fallen silent, which are the only waits that can end a little later.
  var waits: [Duration] { noted.withLock { $0.filter { !$0.isLook }.map(\.time) } }
  var now: Instant { Instant(at: .zero) }
  var minimumResolution: Duration { .zero }
  func sleep(until deadline: Instant, tolerance: Duration?) async throws {
    noted.withLock { $0.append((deadline.at, tolerance != nil)) }
    try await Task.sleep(for: deadline.at / 1000)
  }
}

let thread = "thr_01JZ0000000000000000000001"

func plainThread(_ id: ThreadId = thread) -> ThreadRecord {
  ThreadRecord(
    id: id, bot: "sage", space: "personal", title: "Plans", sessionNo: 1,
    labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []), createdAt: 1)
}

func unsent(_ text: String) -> UnsentText { UnsentText(text: text, ranges: [], attachments: []) }

/// Every sleep lasts until it is cancelled, or until a test lets the time pass. So the timers that are set can be counted.
final class StoppedClock: Clock {
  private struct Sleep {
    let time: Duration
    let end: Duration
    let task: Task<Void, Never>
  }
  private let state = Mutex<(now: Duration, sleeping: [Sleep], ended: [Duration])>((.zero, [], []))
  private let looking = Mutex(0)
  /// Without the looks at a line that may have fallen silent, as with `NotingClock`.
  var timers: [Duration] { state.withLock { $0.sleeping.map(\.time) } }
  /// The timers that nobody waits for any more.
  var ended: [Duration] { state.withLock { $0.ended } }
  var looks: Int { looking.withLock { $0 } }
  var now: NotingClock.Instant { .init(at: state.withLock { $0.now }) }
  func passes(_ time: Duration) {
    let over = state.withLock { state in
      state.now += time
      return state.sleeping.filter { $0.end <= state.now }
    }
    for sleep in over { sleep.task.cancel() }
  }
  var minimumResolution: Duration { .zero }
  func sleep(until deadline: NotingClock.Instant, tolerance: Duration?) async throws {
    if tolerance != nil {
      looking.withLock { $0 += 1 }
      defer { looking.withLock { $0 -= 1 } }
      return try await Task.sleep(for: .seconds(3600))
    }
    let task = Task { _ = try? await Task.sleep(for: .seconds(3600)) }
    let isOver = state.withLock { state in
      state.sleeping.append(Sleep(time: deadline.at - state.now, end: deadline.at, task: task))
      return deadline.at <= state.now
    }
    if isOver { task.cancel() }
    defer {
      state.withLock { state in
        guard let at = state.sleeping.firstIndex(where: { $0.task == task }) else { return }
        state.ended.append(state.sleeping.remove(at: at).time)
      }
    }
    await withTaskCancellationHandler {
      await task.value
    } onCancel: {
      task.cancel()
    }
    try Task.checkCancellation()
  }
}

/// One device that is paired with a fake daemon.
@MainActor
struct Device {
  let vault: SoftwareVault
  let keys: KeyRef
  let notifier = TestNotifier()
  let session = TestSession()
  let whereabouts = TestWhereabouts()
  let identities: MemoryIdentityStore
  let mirror: any MirrorVault
  let client: Client
  private let daemon: FakeDaemon
  private let clock: any Clock<Duration>
  private let now: @Sendable () -> Date
  private let setsUpVault: Bool
  private let ways: Ways
  private let locks: LockRules
  private let notices: NoticeWay
  private let health: TestHealth?
  private let notes: (any OwnerNotes)?
  private let meetings: (any OwnerMeetings)?
  private let shelf: (any AnswerShelf)?
  private let home: HomeWatch?

  init(
    _ daemon: FakeDaemon, id: DeviceId, mirror: any MirrorVault = MemoryVault(),
    clock: any Clock<Duration> = QuickClock(), place: HostPlace = .name("mac.example.net"),
    way: (any Transport)? = nil, ways: Ways? = nil, locks: LockRules = .phone,
    notices: NoticeWay = .push, health: TestHealth? = nil, notes: (any OwnerNotes)? = nil,
    meetings: (any OwnerMeetings)? = nil, shelf: (any AnswerShelf)? = nil, home: HomeWatch? = nil,
    now: @escaping @Sendable () -> Date = { Date() }, setsUpVault: Bool = true
  ) async throws {
    vault = SoftwareVault()
    keys = KeyRef(with: daemon.publicKey)
    let signer = vault.makeDeviceKey(keys)
    let approval = try vault.makeApprovalKey(keys)
    await daemon.enrol(id, signPub: signer.publicKey, approvePub: approval.publicKey)
    identities = MemoryIdentityStore(
      Identity(
        place: place, daemonPub: daemon.publicKey, deviceId: id, epoch: 1,
        keys: keys, hostSignPub: daemon.hostSignPub))
    let one = way ?? daemon.transport
    self.ways = ways ?? { _, _ in one }
    self.daemon = daemon
    self.mirror = mirror
    self.clock = clock
    self.now = now
    self.setsUpVault = setsUpVault
    self.locks = locks
    self.notices = notices
    self.health = health
    self.notes = notes
    self.meetings = meetings
    self.shelf = shelf
    self.home = home
    client = Self.app(
      self.ways, vault, mirror, notifier, session, whereabouts, health, notes, identities, locks,
      notices, meetings, shelf, home, clock, now, setsUpVault)
  }

  private init(_ before: Device, _ ways: @escaping Ways) {
    self.ways = ways
    (vault, keys, identities) = (before.vault, before.keys, before.identities)
    (daemon, mirror, clock, now) = (before.daemon, before.mirror, before.clock, before.now)
    setsUpVault = before.setsUpVault
    (locks, notices, health, notes) = (before.locks, before.notices, before.health, before.notes)
    (meetings, shelf, home) = (before.meetings, before.shelf, before.home)
    client = Self.app(
      ways, vault, mirror, notifier, session, whereabouts, health, notes, identities, locks,
      notices, meetings, shelf, home, clock, now, setsUpVault)
  }

  /// The app was ended and starts again.
  func relaunched(way: (any Transport)? = nil) -> Device {
    guard let way else { return Device(self, ways) }
    return Device(self) { _, _ in way }
  }

  private static func app(
    _ ways: @escaping Ways, _ vault: SoftwareVault, _ mirror: any MirrorVault,
    _ notifier: TestNotifier, _ session: TestSession, _ whereabouts: TestWhereabouts,
    _ health: TestHealth?, _ notes: (any OwnerNotes)?, _ identities: MemoryIdentityStore,
    _ locks: LockRules, _ notices: NoticeWay, _ meetings: (any OwnerMeetings)?,
    _ shelf: (any AnswerShelf)?,
    _ home: HomeWatch?, _ clock: any Clock<Duration>,
    _ now: @escaping @Sendable () -> Date, _ setsUpVault: Bool
  ) -> Client {
    Opened.note(
      Client(
        platform: Platform(
          keys: vault, mirror: mirror, notifier: notifier, links: TestLinks(), session: session,
          whereabouts: whereabouts, notes: notes, meetings: meetings, shelf: shelf, health: health,
          home: home),
        identities: identities, transport: ways, locks: locks, notices: notices, clock: clock,
        now: now, setsUpVault: setsUpVault))
  }

  /// Starts the app and waits until its link is live.
  func open() async throws -> Workspace {
    await client.start()
    let workspace = try opened(client)
    try await eventually("live") { workspace.link.isLive }
    return workspace
  }
}

/// The open workspace of this app. A test that needs one is red without it, and never just ends.
@MainActor func opened(_ client: Client) throws -> Workspace {
  guard case .open(let workspace) = client.phase else { throw NotOpen(phase: "\(client.phase)") }
  return workspace
}
struct NotOpen: Error { let phase: String }

extension Workspace {
  func texts(
    _ id: ThreadId = thread, of role: MessageRecord.Role? = nil
  ) async throws -> [String] {
    let messages = try await store.thread(id, limit: 10_000).messages
    return messages.filter { role == nil || $0.role == role }.flatMap(\.blocks).compactMap {
      if case .text(let block) = $0 { block.text } else { nil }
    }
  }

  func say(_ text: String) async throws {
    try await send(
      [.text(TextBlock(text: text, inputKind: .typed))], in: thread, typed: unsent(text))
  }
}

/// The service of the system that says nothing until it is told to.
final class SilentNotifier: Notifier {
  private let (asked, answered) = AsyncStream<Void>.makeStream()
  private let gone = Mutex<[String]>([])
  var withdrawn: [String] { gone.withLock { $0 } }
  func answer() { answered.finish() }

  func register() -> PushRegistration? { nil }
  func show(_ notice: Notice) {}
  func schedule(_ notice: Notice, _ time: NoticeTime) {}
  func withdraw(_ ids: [String]) { gone.withLock { $0 += ids } }
  func delivered() async -> [String] {
    for await _ in asked {}
    return ["old"]
  }
  func pending() -> [String] { [] }
  func setBadge(_ count: Int) {}
  func set(categories: [NoticeCategory]) {}
  func replies() -> AsyncStream<NoticeReply> { AsyncStream { $0.finish() } }
}

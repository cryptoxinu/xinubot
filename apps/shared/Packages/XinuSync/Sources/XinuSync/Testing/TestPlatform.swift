#if DEBUG
  import Foundation
  import Synchronization
  import XinuPlatform
  import XinuProtocol
  import XinuSecurity

  /// The seams for tests, previews and the demo.
  public final class TestNotifier: Notifier {
    public struct State: Sendable {
      public var shown: [String] = []
      /// The same with their words.
      public var notes: [Notice] = []
      public var withdrawn: [String] = []
      public var badge = 0
      public var scheduled: [(notice: Notice, time: NoticeTime)] = []
      /// Of `notes`: those whose time came here.
      public var rung: [Notice] = []
      public var categories: [NoticeCategory] = []
      public var permission: NoticePermission = .notAsked
      /// What the owner says to the question of the system.
      public var allows = true
      /// So many times the question was asked.
      public var questions = 0
      public var address: PushRegistration?
      /// The push service says nothing, and so many wait for it.
      public var isSilent = false
      public var waiting = 0
    }
    public let state = Mutex(State())
    public let answers = NoticeReplies()
    public init() {}
    public func register() async throws -> PushRegistration? {
      if state.withLock({ $0.isSilent }) {
        state.withLock { $0.waiting += 1 }
        defer { state.withLock { $0.waiting -= 1 } }
        try await Task.sleep(for: .seconds(3600))
      }
      return state.withLock { $0.permission == .allowed ? $0.address : nil }
    }
    public func unregister() { state.withLock { $0.address = nil } }
    public func permission() -> NoticePermission { state.withLock { $0.permission } }
    public func askPermission() -> Bool {
      state.withLock {
        $0.questions += 1
        if $0.permission == .notAsked { $0.permission = $0.allows ? .allowed : .refused }
        return $0.permission == .allowed
      }
    }
    public func finished(_ reply: NoticeReply) { answers.finish(reply) }
    public func show(_ notice: Notice) {
      state.withLock {
        $0.forget([notice.id])
        $0.shown.append(notice.id)
        $0.notes.append(notice)
      }
    }
    public func schedule(_ notice: Notice, _ time: NoticeTime) {
      state.withLock {
        $0.forget([notice.id])
        $0.scheduled.append((notice, time))
      }
    }
    public func withdraw(_ ids: [String]) {
      state.withLock {
        $0.withdrawn += ids
        $0.forget(ids)
      }
    }
    /// Its time has come, and the system shows it.
    public func ring(_ id: String) {
      state.withLock { state in
        guard let one = state.scheduled.first(where: { $0.notice.id == id })?.notice else { return }
        state.forget([id])
        state.shown.append(id)
        state.notes.append(one)
        state.rung.append(one)
      }
    }
    public func own() -> [OwnNotice] {
      return state.withLock { state in
        state.scheduled.map { OwnNotice(pending: $0.notice, at: $0.time) }
          + state.rung.map { OwnNotice(id: $0.id, url: $0.url, version: $0.version, hasRung: true) }
      }
    }
    public func delivered() -> [String] { state.withLock { $0.shown } }
    public func pending() -> [String] { state.withLock { $0.scheduled.map(\.notice.id) } }
    public func set(categories: [NoticeCategory]) {
      state.withLock { $0.categories = categories }
    }
    public func replies() -> AsyncStream<NoticeReply> { answers.stream() }
    public func setBadge(_ count: Int) { state.withLock { $0.badge = count } }
  }

  extension TestNotifier.State {
    /// One id is one notice, whether it was shown or waits for its time.
    fileprivate mutating func forget(_ ids: [String]) {
      shown.removeAll(where: ids.contains)
      notes.removeAll { ids.contains($0.id) }
      scheduled.removeAll { ids.contains($0.notice.id) }
      rung.removeAll { ids.contains($0.id) }
    }
  }

  public final class TestSession: SessionGuard {
    public let events: AsyncStream<SessionEvent>
    private let continuation: AsyncStream<SessionEvent>.Continuation
    private let answer: Mutex<Bool>
    /// So often the app has asked for time after it left the screen, and has not given it back.
    public let awake = Mutex(0)
    /// So many times the owner was asked.
    public let questions = Mutex(0)
    public init(opens: Bool = true) {
      (events, continuation) = AsyncStream.makeStream()
      answer = Mutex(opens)
    }
    public func send(_ event: SessionEvent) { continuation.yield(event) }
    public func set(opens: Bool) { answer.withLock { $0 = opens } }
    public func authenticateOwner(reason: String) -> Bool {
      questions.withLock { $0 += 1 }
      return answer.withLock { $0 }
    }
    @MainActor public func stayAwake(
      ended: @escaping @MainActor () -> Void
    ) -> @MainActor () -> Void {
      awake.withLock { $0 += 1 }
      return { self.awake.withLock { $0 -= 1 } }
    }
  }

  /// A phone at a place that a test names. It stands in the open sea.
  @MainActor public final class TestWhereabouts: Whereabouts {
    public var access: PlaceAccess
    /// What the owner says to the question of the system.
    public var allows = true
    public var place: Here? = Here(lat: -43.8774, lon: -173.3819, accuracy: 40)
    /// So many times it was looked for, and asked for at the system.
    public private(set) var looks = 0
    public private(set) var questions = 0
    public private(set) var settings = 0
    /// So many times nobody wanted to know any more while it was looked for.
    public private(set) var stops = 0
    /// While this is on, it is still being looked for.
    public var isSlow = false

    public init(_ access: PlaceAccess = .notAsked) { self.access = access }

    public func ask() async -> PlaceAccess {
      questions += 1
      if access == .notAsked { access = allows ? .allowed : .refused }
      return access
    }
    public func now(within limit: Duration) async -> Here? {
      looks += 1
      while isSlow, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(5)) }
      if Task.isCancelled { stops += 1 }
      return place
    }
    public func openSettings() { settings += 1 }
  }

  public final class TestLinks: LinkOpener {
    public let opened = Mutex<[URL]>([])
    /// What the owner does at the page of a service. Without it they close the window.
    public let atThePage = Mutex<(@Sendable (URL) async throws -> URL)?>(nil)
    public init() {}
    public func browse(_ url: URL) -> Bool {
      opened.withLock { $0.append(url) }
      return true
    }
    public func consent(_ url: URL, callbackScheme: String) async throws -> URL {
      guard let owner = atThePage.withLock({ $0 }) else { throw CancellationError() }
      return try await owner(url)
    }
    public var fillsInMessages: Bool { true }
    /// What was shown in Messages, and how the owner closes it.
    public let composed = Mutex<[ComposeRequest]>([])
    public let closes = Mutex(ComposeResult.opened)
    public func compose(_ request: ComposeRequest) -> ComposeResult {
      composed.withLock { $0.append(request) }
      return closes.withLock { $0 }
    }
  }

  /// One that the system may have closed, as that of a phone in a pocket.
  public final class PocketVault: MirrorVault {
    private let inner: FolderVault
    private let isLocked = Mutex(false)
    public init(folder: URL) { inner = FolderVault(folder: folder) }
    public var persistent: Bool { true }
    public func set(locked: Bool) { isLocked.withLock { $0 = locked } }
    public func open(_ pairing: PairingId) throws -> StoreLocation {
      if isLocked.withLock({ $0 }) { throw CocoaError(.fileReadNoPermission) }
      return inner.open(pairing)
    }
    public func move(_ pairing: PairingId, to other: PairingId) throws {
      try inner.move(pairing, to: other)
    }
    public func lock() {}
    public func destroy() throws { try inner.destroy() }
  }

  /// Takes everything, and gives it back only when it is unlocked.
  public final class MemoryAnswerShelf: AnswerShelf {
    public struct State: Sendable {
      public var kept: [String: Data] = [:]
      public var isLocked = false
      public var isFull = false
    }
    public let state = Mutex(State())
    public init() {}
    public func put(_ data: Data, as name: String) throws {
      try state.withLock {
        if $0.isFull { throw CocoaError(.fileWriteOutOfSpace) }
        $0.kept[name] = data
      }
    }
    public func read() throws -> [String: Data] {
      try state.withLock {
        if $0.isLocked { throw CocoaError(.fileReadNoPermission) }
        return $0.kept
      }
    }
    public func remove(_ name: String) { state.withLock { $0.kept[name] = nil } }
    public func clear() { state.withLock { $0.kept = [:] } }
  }

  /// Keeps the store in a folder of its own, so that a test can open it again.
  public struct FolderVault: MirrorVault {
    public let folder: URL
    /// With one the store is sealed, as on a Mac.
    private let key: Data?
    public init(folder: URL, key: Data? = nil) { (self.folder, self.key) = (folder, key) }
    public var persistent: Bool { true }
    public func open(_ pairing: PairingId) -> StoreLocation {
      StoreLocation(folder: folder.appending(path: pairing), key: key)
    }
    public func move(_ pairing: PairingId, to other: PairingId) throws {
      try FileManager.default.give(
        folder.appending(path: pairing), to: folder.appending(path: other))
    }
    public func lock() {}
    public func destroy() throws {
      if FileManager.default.fileExists(atPath: folder.path) {
        try FileManager.default.removeItem(at: folder)
      }
    }
  }
#endif

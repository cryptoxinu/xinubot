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
      public var withdrawn: [String] = []
      public var badge = 0
    }
    public let state = Mutex(State())
    public init() {}
    public func register() -> PushRegistration? { nil }
    public func show(_ notice: Notice) { state.withLock { $0.shown.append(notice.id) } }
    public func withdraw(_ ids: [String]) {
      state.withLock {
        $0.withdrawn += ids
        $0.shown.removeAll(where: ids.contains)
      }
    }
    public func delivered() -> [String] { state.withLock { $0.shown } }
    public func setBadge(_ count: Int) { state.withLock { $0.badge = count } }
  }

  public final class TestSession: SessionGuard {
    public let events: AsyncStream<SessionEvent>
    private let continuation: AsyncStream<SessionEvent>.Continuation
    private let answer: Mutex<Bool>
    public init(opens: Bool = true) {
      (events, continuation) = AsyncStream.makeStream()
      answer = Mutex(opens)
    }
    public func send(_ event: SessionEvent) { continuation.yield(event) }
    public func set(opens: Bool) { answer.withLock { $0 = opens } }
    public func authenticateOwner(reason: String) -> Bool { answer.withLock { $0 } }
  }

  public final class TestLinks: LinkOpener {
    public let opened = Mutex<[URL]>([])
    public init() {}
    public func browse(_ url: URL) -> Bool {
      opened.withLock { $0.append(url) }
      return true
    }
    /// How often the app of the private network was asked for.
    public let networkApp = Mutex(0)
    public func openNetworkApp() { networkApp.withLock { $0 += 1 } }
    public func consent(_ url: URL, callbackScheme: String) throws -> URL {
      throw CancellationError()
    }
    public func compose(_ request: ComposeRequest) -> ComposeResult { .failed }
  }

  /// Keeps the store in a folder of its own, so that a test can open it again.
  public struct FolderVault: MirrorVault {
    public let folder: URL
    public init(folder: URL) { self.folder = folder }
    public var persistent: Bool { true }
    public func open(_ pairing: PairingId) -> StoreLocation {
      StoreLocation(folder: folder.appending(path: pairing))
    }
    public func lock() {}
    public func destroy() throws {
      if FileManager.default.fileExists(atPath: folder.path) {
        try FileManager.default.removeItem(at: folder)
      }
    }
  }
#endif

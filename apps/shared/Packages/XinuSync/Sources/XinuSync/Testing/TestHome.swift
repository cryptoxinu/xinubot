#if DEBUG
  import Foundation
  import Synchronization
  import XinuPlatform

  /// The watch of the system, moved by a test. Nobody goes anywhere.
  @MainActor public final class TestRegion: HomeRegion {
    public var permission: HomePermission
    /// What the owner answers when the system asks.
    public var answers: HomePermission
    public var here: Here?
    public private(set) var watched: HomePlace?
    /// How often a watch ended.
    public private(set) var ends = 0
    /// How often the app asked not to be laid to rest.
    public private(set) var wakes = 0
    public private(set) var settingsOpened = 0
    public let news: AsyncStream<HomeNews>
    private let told: AsyncStream<HomeNews>.Continuation

    public init(
      _ permission: HomePermission = .always, answers: HomePermission = .always,
      here: Here? = Here(lat: 51.5, lon: -0.14, accuracy: 40)
    ) {
      self.permission = permission
      self.answers = answers
      self.here = here
      (news, told) = AsyncStream.makeStream()
    }

    public func ask() async -> HomePermission {
      if permission == .unasked { permission = answers }
      return permission
    }
    public func find() async -> Here? { here }
    public func watch(_ place: HomePlace?) {
      watched = place
      if place == nil { ends += 1 }
    }
    public func awake(_ work: @MainActor () async -> Void) async {
      wakes += 1
      await work()
    }
    public func openSettings() { settingsOpened += 1 }

    public func crosses(_ word: HomeWord, at: Date) { told.yield(.crossed(word, at: at)) }
    public func allows(_ new: HomePermission) {
      permission = new
      told.yield(.permission(new))
    }
  }

  public final class MemoryHomeRecords: HomeRecords {
    private let book: Mutex<HomeBook>
    /// The keychain does not take it.
    public let breaks = Mutex(false)

    public init(_ book: HomeBook = HomeBook()) { self.book = Mutex(book) }
    public func read() throws -> HomeBook { book.withLock { $0 } }
    public func write(_ new: HomeBook) throws {
      if breaks.withLock({ $0 }) { throw KeyVaultError.keychain(-1) }
      book.withLock { $0 = new }
    }
    public func clear() throws { book.withLock { $0 = HomeBook() } }
  }
#endif

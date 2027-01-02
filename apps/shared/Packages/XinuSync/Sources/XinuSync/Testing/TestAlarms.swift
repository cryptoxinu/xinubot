#if DEBUG
  import Foundation
  import Synchronization
  import XinuPlatform

  /// The alarms of an invented phone. What it has and what it was asked lies open for a test.
  public final class TestAlarms: AlarmSetter {
    public struct State: Sendable {
      public var permission: AlarmPermission = .allowed
      /// What the owner says to the question of the system.
      public var allows = true
      public var questions = 0
      public var has: [RealAlarm] = []
      /// Every alarm that was ever set.
      public var sets = 0
      /// The list can be read.
      public var isOpen = true
      /// What the system says to the next one.
      public var refuses: AlarmRefusal?
      /// The app is killed right before or right after the system takes an alarm.
      public var dies: Moment?
    }
    public enum Moment: Sendable { case before, after }

    /// Nothing that a killed app writes stays.
    private final class Notes: AlarmRecords {
      let book = Mutex(AlarmBook())
      let isDead = Mutex(false)

      func read() -> AlarmBook { book.withLock { $0 } }
      func change<Result: Sendable>(_ work: (inout AlarmBook) -> Result) throws -> Result {
        if isDead.withLock({ $0 }) { throw CancellationError() }
        var next = read()
        let result = work(&next)
        book.withLock { [next] in $0 = next }
        return result
      }
      func clear() { book.withLock { $0 = AlarmBook() } }
    }

    public let state = Mutex(State())
    private let notes = Notes()
    public var records: any AlarmRecords { notes }
    private var isDead: Bool { notes.isDead.withLock { $0 } }

    public init() {}

    public func permission() -> AlarmPermission { state.withLock { $0.permission } }
    public func ask() -> AlarmPermission {
      state.withLock {
        $0.questions += 1
        if $0.permission == .unasked { $0.permission = $0.allows ? .allowed : .denied }
        return $0.permission
      }
    }
    public func standing() -> Set<UUID>? {
      state.withLock { $0.isOpen ? Set($0.has.map(\.id)) : nil }
    }
    public func set(_ alarm: RealAlarm) throws(AlarmRefusal) {
      let dies = state.withLock { $0.dies }
      if dies == .before { notes.isDead.withLock { $0 = true } }
      if isDead { throw .failed }
      if let refusal = state.withLock({ $0.refuses }) { throw refusal }
      state.withLock {
        $0.has.append(alarm)
        $0.sets += 1
      }
      if dies == .after { notes.isDead.withLock { $0 = true } }
    }
    public func cancel(_ id: UUID) {
      if !isDead { state.withLock { $0.has.removeAll { $0.id == id } } }
    }
    /// The app is opened again.
    public func revive() {
      state.withLock { $0.dies = nil }
      notes.isDead.withLock { $0 = false }
    }
  }
#endif

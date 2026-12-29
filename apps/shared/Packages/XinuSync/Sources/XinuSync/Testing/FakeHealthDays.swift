#if DEBUG
  import Foundation
  import Synchronization
  import XinuPlatform
  import XinuProtocol

  /// The switch and the days, as `daemon/src/health-days` keeps them.
  public struct FakeHealthDays: Sendable {
    public private(set) var state: HealthState
    /// By kind and day, so that a day that comes twice is there once.
    public private(set) var values: [HealthKind: [OwnDay: Int]] = [:]
    /// Every sending that was taken.
    public private(set) var reports: [HealthDaysReport] = []
    /// How many were refused because the switch had been turned since.
    public private(set) var late = 0

    public init(_ state: HealthState = HealthState(revision: 0, kinds: [], holds: false)) {
      self.state = state
    }

    public var isOn: Bool { !state.kinds.isEmpty }

    /// Nil when it was read before the switch was turned.
    mutating func take(_ report: HealthDaysReport) -> HealthState? {
      guard isOn, report.revision == state.revision else {
        late += 1
        return nil
      }
      reports.append(report)
      for one in report.days
      where state.kinds.contains(one.kind) && one.day >= state.first ?? "" {
        values[one.kind, default: [:]][one.day] = one.value
      }
      state.holds = values.values.contains { !$0.isEmpty }
      return state
    }

    /// Nil when the switch was turned since the owner saw it.
    mutating func turnOn(_ signed: OwnerHealthKinds) -> HealthState? {
      guard signed.revision == state.revision + 1 else { return nil }
      state.revision = signed.revision
      state.kinds = signed.kinds.map { HealthKind(rawValue: $0.rawValue) }
      if let from = signed.from { state.first = from }
      return state
    }

    mutating func turnOff() -> HealthState {
      guard isOn else { return state }
      state.revision += 1
      state.kinds = []
      return state
    }

    /// All of them go, and only days after this one are taken from now on.
    mutating func purge(before first: OwnDay) -> HealthState {
      values = [:]
      state.revision += 1
      (state.holds, state.first) = (false, first)
      return state
    }

    func answer(today: OwnDay) -> HealthDaysAnswer {
      let days = state.kinds.flatMap { kind in
        (values[kind] ?? [:]).sorted { $0.key < $1.key }.map {
          HealthDay(kind: kind, day: $0.key, value: $0.value)
        }
      }
      let said = state.kinds.map { kind in
        let name = kind.rawValue.capitalized
        let last = days.last { $0.kind == kind }?.value
        return HealthSaid(
          kind: kind, text: last.map { "\(name): \($0)." } ?? "\(name): nothing came from Health.")
      }
      return HealthDaysAnswer(
        state: state, from: days.map(\.day).min() ?? today, to: today, days: days, said: said)
    }
  }

  /// Apple Health with made-up days.
  public final class TestHealth: DayNumbers {
    public struct Locked: Error {}
    public struct Now: Sendable {
      /// By number and day. A number that is not here has nothing, or reading it was not allowed: Health never says which.
      public var values: [DayNumber: [String: Int]] = [:]
      /// The owner opened only the days from this one on.
      public var opensFrom: String?
      public var asked: Set<DayNumber> = []
      public var isLocked = false
      public var reads = 0
    }
    public let now: Mutex<Now>

    public init(_ values: [DayNumber: [String: Int]] = [:], asked: Set<DayNumber> = []) {
      now = Mutex(Now(values: values, asked: asked))
    }

    public func wasAsked(for numbers: [DayNumber]) -> Bool {
      now.withLock { $0.asked.isSuperset(of: numbers) }
    }

    public func ask(for numbers: [DayNumber]) { now.withLock { $0.asked.formUnion(numbers) } }

    public func read(_ number: DayNumber, of days: [CalendarDay]) throws -> [XinuPlatform.DayValue]
    {
      try now.withLock { now in
        now.reads += 1
        if now.isLocked { throw Locked() }
        return days.filter { $0.name >= now.opensFrom ?? "" }.map {
          XinuPlatform.DayValue(day: $0.name, value: now.values[number]?[$0.name])
        }
      }
    }
  }
#endif

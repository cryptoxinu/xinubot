import Foundation
import Observation
import XinuPlatform
import XinuProtocol
import XinuStore

/// Four numbers a day of Apple Health on their way from this phone to the owner's own host (R-642). Nothing of them is
/// written down here: they are read again each time, and what a page shows is gone when it closes.
@MainActor @Observable
public final class HealthDays {
  /// So many days are sent, each time all of them: Health puts a day right later, and the host counts each once.
  public nonisolated static let sentDays = 30
  static let off = "POST /health-days/off"

  /// What holds, as the daemon said it last. Nil before that, and with a daemon that knows no such numbers.
  public private(set) var state: HealthState?
  /// The numbers as the host has them, while a page shows them.
  public private(set) var shown: HealthDaysAnswer?
  /// The owner has switched it off here. The host may not have heard it yet, and nothing is read any more.
  public private(set) var isStopped = false
  /// Whether this device has Apple Health.
  public var canRead: Bool { reader != nil }
  public var isOn: Bool { !isStopped && state?.kinds.isEmpty == false }

  @ObservationIgnored private let engine: SyncEngine
  @ObservationIgnored private let store: Store
  @ObservationIgnored private let outbox: any Outbox
  @ObservationIgnored private let reader: (any DayNumbers)?
  @ObservationIgnored private let now: @Sendable () -> Date
  @ObservationIgnored private var sending: Task<Void, Never>?
  @ObservationIgnored private var checkAgain = false
  @ObservationIgnored private var pages = 0
  /// How many events were heard. An answer that was on its way meanwhile may be older than the last one.
  @ObservationIgnored private var events = 0
  /// What the host has taken from here since the app was opened.
  @ObservationIgnored private var taken: Taken?
  private struct Taken: Equatable {
    let revision: Int
    let days: [HealthReading]
  }

  init(
    engine: SyncEngine, store: Store, outbox: any Outbox, reader: (any DayNumbers)?,
    now: @escaping @Sendable () -> Date
  ) {
    self.engine = engine
    self.store = store
    self.outbox = outbox
    self.reader = reader
    self.now = now
  }

  func open() async {
    await engine.whenNumbersChange { [weak self] state in await self?.heard(state) }
    await engine.whenLive { [weak self] in await self?.read() }
  }

  func close() { sending?.cancel() }

  // MARK: What holds

  /// The daemon's present word, and then the days: never before it, for the switch may have been turned meanwhile.
  public func read() async {
    await read(checkDays: true)
  }

  private func read(checkDays: Bool) async {
    for _ in 0..<2 {
      let before = events
      let isLeaving = await isOffLeaving()
      guard let data = try? await engine.read("/health-days") else { return }
      guard let answer = try? JSONDecoder().decode(HealthDaysAnswer.self, from: data) else {
        return
      }
      guard before == events else { continue }
      isStopped = isLeaving
      take(answer.state, checkDays: checkDays)
      shown = pages > 0 && isOn ? answer : nil
      return
    }
  }

  private func heard(_ new: HealthState) {
    events += 1
    // An old event that is read late. The next answer to `read` puts it right in any case.
    guard new.revision >= state?.revision ?? 0 else { return }
    if new.kinds.isEmpty { isStopped = false }
    // An upload echoes on the stream, sometimes before the host answers it. Refresh the
    // page, but only a new revision of the switch calls for another send here.
    take(new, checkDays: false)
    shown = nil
    // The stream goes on meanwhile.
    if pages > 0 { Task { await read(checkDays: false) } }
  }

  private func take(_ new: HealthState, checkDays: Bool) {
    let changed = new.revision != state?.revision
    state = new
    if changed || !isOn { sending?.cancel() }
    if isOn && (changed || checkDays) { send() }
  }

  /// The word "off" is still in the outbox, also after the app was ended.
  private func isOffLeaving() async -> Bool {
    let items = (try? await store.outbox()) ?? []
    return items.contains {
      $0.mutation.route == Self.off && [.queued, .sending].contains($0.state)
    }
  }

  // MARK: The page

  /// While a page is open it has the numbers, and no longer.
  public func show() async {
    pages += 1
    await read()
  }

  public func hide() {
    pages = max(0, pages - 1)
    if pages == 0 { shown = nil }
  }

  // MARK: The switch

  /// What the owner signs. With `older` they ask once more for days that a deletion had taken.
  public func body(of kinds: [HealthKind], older: Bool) -> OwnerHealthKinds {
    OwnerHealthKinds(
      revision: (state?.revision ?? 0) + 1, expiresAt: 0, epoch: 0, deviceId: "", nonce: "",
      kinds: kinds.compactMap { OwnerHealthKinds.Kinds(rawValue: $0.rawValue) },
      from: older ? olderDay : nil)
  }

  /// The first day that the owner can ask for again after a deletion. Nil when there is no earlier one.
  public var olderDay: OwnDay? {
    guard let first = state?.first,
      let oldest = CalendarDay.last(Self.sentDays, until: now(), in: .current).first?.name
    else { return nil }
    return oldest < first ? oldest : nil
  }

  /// It holds here at once, also without a connection. The host hears it as soon as there is one.
  public func switchOff() async throws {
    isStopped = true
    shown = nil
    sending?.cancel()
    // An answer that was asked for before the word lies in the outbox does not know of it.
    events += 1
    defer { events += 1 }
    try await outbox.enqueue(Mutation(kind: .cancel, route: Self.off))
  }

  /// Shows the sheet of the system, once for each kind. What the owner answers there, this app is not told.
  public func askSystem() async throws {
    guard isOn, let reader else { return }
    if await !reader.wasAsked(for: numbers) { try await reader.ask(for: numbers) }
    send()
  }

  // MARK: The days

  private var numbers: [DayNumber] {
    (state?.kinds ?? []).compactMap { DayNumber(rawValue: $0.rawValue) }
  }

  /// For a moment in which the system woke the app: returns when the host has them, or cannot have them now.
  public func sendNow() async {
    await read()
    await waitForSending()
  }

  /// Wait for the current send without starting another read of the switch or of Health.
  func waitForSending() async { await sending?.value }

  private func send() {
    guard isOn, let reader, let state else { return }
    // A page can open after the host has the days but before its reply arrives.
    // Keep that reply and check for corrections once it has been counted.
    if let sending, !sending.isCancelled {
      checkAgain = true
      return
    }
    let numbers = numbers
    sending = Task { [weak self] in
      guard let self, !Task.isCancelled else { return }
      repeat {
        checkAgain = false
        await send(numbers, of: state, from: reader)
        // A new revision may already have a task of its own.
        guard !Task.isCancelled else { return }
      } while checkAgain
      sending = nil
    }
  }

  private func send(
    _ numbers: [DayNumber], of state: HealthState, from reader: any DayNumbers
  ) async {
    guard await reader.wasAsked(for: numbers) else { return }
    let (readAt, zone) = (now(), TimeZone.current)
    let days = CalendarDay.last(Self.sentDays, until: readAt, in: zone)
      .filter { $0.name >= state.first ?? "" }
    guard !days.isEmpty else { return }
    var readings: [HealthReading] = []
    for number in numbers {
      // A phone that is locked reads nothing, and that is no word about the days.
      guard !Task.isCancelled, let values = try? await reader.read(number, of: days) else {
        continue
      }
      // Without a single value nobody knows whether there is none or whether reading was not allowed.
      guard values.contains(where: { $0.value != nil }) else { continue }
      readings += values.map {
        HealthReading(kind: HealthKind(rawValue: number.rawValue), day: $0.day, value: $0.value)
      }
    }
    let new = Taken(revision: state.revision, days: readings)
    guard !Task.isCancelled, isOn, self.state?.revision == state.revision, !readings.isEmpty,
      new != taken
    else { return }
    do {
      // On a live link or not at all. It never waits in the outbox, which lies on the disk.
      _ = try await engine.now(
        Mutation(
          kind: .other, route: "POST /health-days",
          body: [
            "revision": .integer(Int64(state.revision)), "zone": .string(zone.identifier),
            "readAt": .integer(Int64(readAt.millis)), "days": .array(readings.map(\.json)),
          ]))
      if !Task.isCancelled { taken = new }
    } catch DaemonError.refused(let body) where body.code == .conflict {
      // Check the switch before reading any days again under an old revision.
      guard !Task.isCancelled else { return }
      checkAgain = false
      Task { [weak self] in await self?.read() }
    } catch {}  // They are read again and sent at the next connection.
  }
}

extension HealthReading {
  fileprivate var json: JSONValue {
    var fields: JSONObject = ["kind": .string(kind.rawValue), "day": .string(day)]
    if let value { fields["value"] = .integer(Int64(value)) }
    return .object(fields)
  }
}

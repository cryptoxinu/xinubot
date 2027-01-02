import Foundation
import OSLog
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

/// One reading of the reminders on a phone that can set real alarms (R-641). The phone says what stands, does what the
/// Mac asks, and says so. At no moment does nothing ring: the usual notice stands before an alarm goes, and goes only
/// after the alarm stands.
@MainActor final class AlarmRound {
  /// A firing of the list whose time is still to come on this device.
  struct Due {
    let named: FiringNotice
    let rev: String
    let at: Date
    /// What the clock of this device shows then, for a time that goes with its owner.
    let clock: DateComponents?
    /// When the usual notice behind the alarm comes.
    let net: NoticeTime
    let words: String
    /// How new the list is that it was read from.
    let version: Int?

    /// "Wake me at 7" is 7 where the owner is. The system knows no day with that, so an alarm goes by the clock only when
    /// it is near: the same hour of the day before is then over also after a long flight. Until then it has its moment.
    func clock(at now: Date) -> DateComponents? {
      clock?.second == 0 && at.timeIntervalSince(now) <= AlarmRound.near ? clock : nil
    }
  }

  /// Nobody can learn on this phone that the owner withdrew the permission while the app was closed. So the usual notice
  /// comes this long after an alarm, unless the alarm was heard. It is earlier than the Mac's own push for one that
  /// nobody rang for.
  nonisolated static let net: TimeInterval = 60
  /// From so long before its time on an alarm goes by the clock of the phone.
  nonisolated static let near: TimeInterval = 12 * 60 * 60
  private static let route = "POST /alarms/state"
  /// More does not fit on the screen of an alarm.
  private static let longestTitle = 200
  private static let log = Logger(subsystem: "xinu-bot", category: "alarms")

  private let workspace: Workspace
  private let setter: any AlarmSetter
  private let calendar: Calendar
  private var orders = AlarmOrders(set: [], clear: [], asks: false, known: 0, stale: [])
  private var isAllowed = false
  private var hasActed = false
  /// The Mac is older than the alarms and never says that one is to go. It said so itself: one that cannot be reached
  /// says nothing, and then everything stays.
  private var isOlder = false

  /// Nil on a device without alarms. A Mac that does not answer keeps no usual reminder from being set.
  init?(_ workspace: Workspace, _ calendar: Calendar) async {
    guard let setter = workspace.alarms else { return nil }
    self.workspace = workspace
    self.setter = setter
    self.calendar = calendar
    do {
      try await tell()
      // What was answered elsewhere while it sounds here stops at once.
      try await clear { $0.at <= workspace.now() }
    } catch DaemonError.tooOld(.daemon) {
      isOlder = true
    } catch DaemonError.refused(let body) where body.code == .notFound {
      isOlder = true
    } catch { Self.log.error("the alarms were not told to the Mac") }
  }

  /// It waits for the permission of the owner.
  var asks: Bool { orders.asks }

  private var book: AlarmBook? { try? setter.records.read() }

  /// The notices that stand behind alarms which nobody has heard yet. Without the permission no alarm rang, and once its
  /// time is over the usual notice does not come back: then this is all that is left.
  var nets: [String] {
    let now = workspace.now()
    return book?.alarms.values.filter { $0.state == .set || ($0.state == .gone && $0.at <= now) }
      .map(\.net) ?? []
  }

  // MARK: What stands here

  private func tell() async throws {
    let can = await setter.permission()
    isAllowed = can == .allowed
    let standing = await setter.standing()
    let now = workspace.now()
    let told = try setter.records.change { [calendar, isAllowed] book in
      book.compare(with: standing, isAllowed: isAllowed, now: now, in: calendar)
      book.said = max(now.millis, book.said + 1)
      return book
    }
    // An alarm that no record names was left behind when the app was cut off.
    let live = Set(
      told.alarms.values.filter { $0.state == .set || $0.state == .setting }.map(\.alarm))
    for id in (standing ?? []).subtracting(live) { await setter.cancel(id) }
    let answer = try await workspace.now(
      Mutation(
        kind: .other, route: Self.route,
        body: [
          "deviceId": .string(workspace.deviceId), "n": .integer(Int64(told.said)),
          "known": .integer(Int64(told.known)), "can": .string(can.rawValue),
          "alarms": .array(told.alarms.values.map(Self.report)),
        ]))
    orders = try JSONDecoder().decode(AlarmOrders.self, from: JSONEncoder().encode(answer))
  }

  private static func report(_ one: AlarmRecord) -> JSONValue {
    var fields: JSONObject = [
      "firingId": .string(one.firing), "command": .integer(Int64(one.command)),
      "rev": .string(one.rev), "state": .string(one.state.rawValue),
    ]
    if let reason = one.reason { fields["reason"] = .string(reason.rawValue) }
    if one.state == .set, one.hasNet != true { fields["bare"] = .bool(true) }
    return .object(fields)
  }

  func tellWhatWasDone() async {
    guard hasActed else { return }
    do { try await tell() } catch {
      Self.log.error("what was done with the alarms was not told to the Mac")
    }
  }

  // MARK: What the Mac asks for

  /// Whether the alarm rings for this firing, with its net set anew. One that is to go or to change does not count: the
  /// usual notice comes back before it.
  func speaks(for one: Due) async -> Bool {
    let firing = one.named.firing
    guard isAllowed, let book, let record = book.alarms[firing], record.state == .set,
      record.rev == one.rev,
      !orders.clear.contains(where: {
        $0.firingId == firing && book.isNew($0.command, for: firing)
      }),
      !orders.set.contains(where: { $0.firingId == firing && book.isNew($0.command, for: firing) })
    else { return false }
    let standing = await renew(record, one)
    guard standing.at == one.at else { return false }
    return await holdNet(standing, one)
  }

  /// Those of the alarms that are to go. One that sounds stops, and the notice behind it does not come.
  private func clear(_ isMeant: (AlarmRecord) -> Bool) async throws {
    for order in orders.clear {
      guard let old = try setter.records.read().alarms[order.firingId],
        old.command < order.command, isMeant(old)
      else { continue }
      hasActed = true
      for id in old.all { await setter.cancel(id) }
      let state: AlarmRecord.State = old.at <= workspace.now() ? .stopped : .gone
      try setter.records.change {
        $0.known = max($0.known, order.command)
        $0.alarms[order.firingId]?.command = order.command
        $0.alarms[order.firingId]?.state = state
      }
      await workspace.notices.withdraw([old.net])
    }
  }

  /// Returns the firings for which an alarm rings from now on, and whose usual notice has gone.
  func carryOut(_ due: [Due]) async throws -> Set<String> {
    try await clear { _ in true }
    var swapped: Set<String> = []
    for order in orders.set {
      let book = try setter.records.read()
      guard isAllowed, book.isNew(order.command, for: order.firingId),
        let one = due.first(where: { $0.named.firing == order.firingId && $0.rev == order.rev })
      else { continue }
      hasActed = true
      for id in book.alarms[order.firingId]?.all ?? [] { await setter.cancel(id) }
      if try await set(one, by: order.command) { swapped.insert(order.firingId) }
    }
    return swapped
  }

  /// A Mac that is older than the alarms says nothing of them, but its list of the reminders is right. An alarm that is
  /// ahead and has no part in that list is of a reminder that was moved or removed: it goes, and what the list has instead
  /// stands as a usual notice already. `end`: a list that is full says nothing of what comes after it.
  func dropUnlisted(_ due: [Due], end: Date?) async throws {
    guard isOlder, let book else { return }
    let listed = Dictionary(due.map { ($0.named.firing, $0.rev) }) { first, _ in first }
    let now = workspace.now()
    for one in book.alarms.values
    where (one.state == .set || one.state == .setting) && one.at > now
      && end.map({ one.at < $0 }) != false && listed[one.firing] != one.rev
    {
      for id in one.all { await setter.cancel(id) }
      try setter.records.change {
        $0.alarms[one.firing]?.state = .gone
        $0.alarms[one.firing]?.next = nil
      }
      await workspace.notices.withdraw([one.net])
    }
  }

  /// The record comes first, so that a phone which is cut off here says "not known" and never sets a second one.
  private func set(_ one: Due, by command: Int) async throws -> Bool {
    let firing = one.named.firing
    let record = AlarmRecord(
      firing: firing, command: command, rev: one.rev, alarm: UUID(), at: one.at,
      clock: one.clock(at: workspace.now()), notice: one.named.id, url: one.named.url,
      showsWords: workspace.showsPreviews)
    try setter.records.change {
      $0.known = max($0.known, command)
      $0.alarms[firing] = record
    }
    do {
      try await setter.set(
        RealAlarm(id: record.alarm, at: one.at, clock: record.clock, title: title(one)))
    } catch {
      Self.log.error("the system did not take an alarm")
      try setter.records.change {
        $0.alarms[firing]?.state = .refused
        $0.alarms[firing]?.reason = error
      }
      return false
    }
    try setter.records.change {
      if $0.alarms[firing]?.state == .setting { $0.alarms[firing]?.state = .set }
    }
    guard await holdNet(record, one) else { return false }
    await PendingNoticeChange.perform(on: workspace.notices) {
      await $0.notifier.withdraw([record.notice])
    }
    return true
  }

  /// The words of an alarm stand on the locked screen, so they follow what the owner lets this phone show. Its time follows
  /// the clock of the phone. The new one stands before the old one goes. Returns what stands now.
  private func renew(_ record: AlarmRecord, _ one: Due) async -> AlarmRecord {
    let clock = one.clock(at: workspace.now())
    guard
      record.showsWords != workspace.showsPreviews || record.at != one.at
        || (record.clock == nil) != (clock == nil)
    else { return record }
    let id = UUID()
    var next = record
    next.showsWords = workspace.showsPreviews
    (next.alarm, next.at, next.clock) = (id, one.at, clock)
    do {
      try setter.records.change { $0.alarms[record.firing]?.next = id }
      try await setter.set(RealAlarm(id: id, at: next.at, clock: next.clock, title: title(one)))
      let isStill = try setter.records.change { [next] book in
        // The owner can have stopped the old one meanwhile.
        guard book.alarms[record.firing]?.next == id, book.alarms[record.firing]?.state == .set
        else { return false }
        book.alarms[record.firing] = next
        return true
      }
      await setter.cancel(isStill ? record.alarm : id)
      return isStill ? next : record
    } catch {
      Self.log.error("an alarm was not set anew")
      return record
    }
  }

  private func title(_ one: Due) -> String {
    workspace.showsPreviews && !one.words.isEmpty
      ? String(one.words.prefix(Self.longestTitle)) : ReminderNotices.title
  }

  /// Nobody relies on an alarm without this, so the Mac hears of it when that changes.
  private func holdNet(_ record: AlarmRecord, _ one: Due) async -> Bool {
    let isHeld = await placeNet(record, one)
    do {
      let isNew = try setter.records.change { book in
        guard let was = book.alarms[record.firing], was.hasNet != isHeld else { return false }
        book.alarms[record.firing]?.hasNet = isHeld
        return true
      }
      if isNew { hasActed = true }
      return isHeld
    } catch {
      Self.log.error("the notice behind an alarm was not noted")
      return false
    }
  }

  private func placeNet(_ record: AlarmRecord, _ one: Due) async -> Bool {
    guard await workspace.notices.permission() == .allowed else { return false }
    do {
      try await PendingNoticeChange.perform(on: workspace.notices) { change in
        try await HeldReminders.schedule(
          one.named, id: record.net, words: one.words, version: one.version, at: one.net,
          in: change,
          showsPreviews: { workspace.showsPreviews })
      }
      return true
    } catch {
      Self.log.error("the notice behind an alarm was not taken by the system")
      return false
    }
  }

  // MARK: What the owner says here

  /// Done, put off or removed on this phone: its alarm goes before the Mac knows of it.
  static func end(_ answered: Answered, in workspace: Workspace) async {
    guard let setter = workspace.alarms, let book = try? setter.records.read() else { return }
    for one in book.alarms.values where one.state == .set || one.state == .setting {
      guard let named = FiringNotice(one.url), answered.ends(named) else { continue }
      for id in one.all { await setter.cancel(id) }
      let state: AlarmRecord.State = one.at <= workspace.now() ? .stopped : .gone
      do {
        try setter.records.change {
          if $0.alarms[one.firing]?.alarm == one.alarm { $0.alarms[one.firing]?.state = state }
        }
      } catch { log.error("an alarm that was ended here was not noted") }
      await workspace.notices.withdraw([one.net])
    }
  }
}

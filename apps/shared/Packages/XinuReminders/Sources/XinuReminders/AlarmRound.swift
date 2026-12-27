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
    let words: String
  }

  /// Nobody can learn on this phone that the owner withdrew the permission while the app was closed. So the usual notice
  /// comes this long after an alarm, unless the alarm was heard. It is earlier than the Mac's own push for one that
  /// nobody rang for.
  static let net: TimeInterval = 60
  /// More does not fit on the screen of an alarm.
  private static let longestTitle = 200
  private static let log = Logger(subsystem: "xinu-bot", category: "alarms")

  private let workspace: Workspace
  private let setter: any AlarmSetter
  private var orders = AlarmOrders(set: [], clear: [], asks: false, known: 0, stale: [])
  private var isAllowed = false
  private var hasActed = false

  /// Nil on a device without alarms. A Mac that does not answer keeps no usual reminder from being set.
  init?(_ workspace: Workspace) async {
    guard let setter = workspace.alarms else { return nil }
    self.workspace = workspace
    self.setter = setter
    do { try await tell() } catch { Self.log.error("the alarms were not told to the Mac") }
  }

  /// It waits for the permission of the owner.
  var asks: Bool { orders.asks }

  private var book: AlarmBook? { try? setter.records.read() }

  /// The notices that stand behind alarms which nobody has heard yet.
  var nets: [String] { book?.alarms.values.filter { $0.state == .set }.map(\.net) ?? [] }

  // MARK: What stands here

  private func tell() async throws {
    let can = await setter.permission()
    isAllowed = can == .allowed
    let standing = await setter.standing()
    let now = workspace.now()
    let told = try setter.records.change { book in
      // Without the permission none sounds, whatever the system still has.
      book.compare(with: isAllowed ? standing : [], now: now)
      book.said = max(now.millis, book.said + 1)
      return book
    }
    // An alarm that no record names was left behind when the app was cut off.
    let live = Set(
      told.alarms.values.filter { $0.state == .set || $0.state == .setting }.map(\.alarm))
    for id in (standing ?? []).subtracting(live) { await setter.cancel(id) }
    let answer = try await workspace.now(
      Mutation(
        kind: .other, route: "POST /alarms/state",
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
    if record.showsWords != workspace.showsPreviews { await reword(record, one) }
    return await holdNet(record, one)
  }

  /// Returns the firings for which an alarm rings from now on, and whose usual notice has gone.
  func carryOut(_ due: [Due]) async throws -> Set<String> {
    for order in orders.clear {
      guard let old = try setter.records.read().alarms[order.firingId], old.command < order.command
      else { continue }
      hasActed = true
      await setter.cancel(old.alarm)
      try setter.records.change {
        $0.known = max($0.known, order.command)
        $0.alarms[order.firingId]?.command = order.command
        $0.alarms[order.firingId]?.state = .gone
      }
    }
    var swapped: Set<String> = []
    for order in orders.set {
      let book = try setter.records.read()
      guard isAllowed, book.isNew(order.command, for: order.firingId),
        let one = due.first(where: { $0.named.firing == order.firingId && $0.rev == order.rev })
      else { continue }
      hasActed = true
      if let old = book.alarms[order.firingId] { await setter.cancel(old.alarm) }
      if try await set(one, by: order.command) { swapped.insert(order.firingId) }
    }
    return swapped
  }

  /// The record comes first, so that a phone which is cut off here says "not known" and never sets a second one.
  private func set(_ one: Due, by command: Int) async throws -> Bool {
    let firing = one.named.firing
    let record = AlarmRecord(
      firing: firing, command: command, rev: one.rev, alarm: UUID(), at: one.at,
      notice: one.named.id, url: one.named.url, showsWords: workspace.showsPreviews)
    try setter.records.change {
      $0.known = max($0.known, command)
      $0.alarms[firing] = record
    }
    do {
      try await setter.set(RealAlarm(id: record.alarm, at: one.at, title: title(one)))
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

  /// The words of an alarm stand on the locked screen, so they follow what the owner lets this phone show.
  private func reword(_ record: AlarmRecord, _ one: Due) async {
    let new = RealAlarm(id: UUID(), at: record.at, title: title(one))
    do {
      try await setter.set(new)
      try setter.records.change {
        $0.alarms[record.firing]?.alarm = new.id
        $0.alarms[record.firing]?.showsWords = workspace.showsPreviews
      }
      await setter.cancel(record.alarm)
    } catch { Self.log.error("the words of an alarm were not changed") }
  }

  private func title(_ one: Due) -> String {
    workspace.showsPreviews && !one.words.isEmpty
      ? String(one.words.prefix(Self.longestTitle)) : ReminderNotices.title
  }

  private func holdNet(_ record: AlarmRecord, _ one: Due) async -> Bool {
    do {
      try await PendingNoticeChange.perform(on: workspace.notices) { change in
        try await HeldReminders.schedule(
          one.named, id: record.net, words: one.words, at: .at(record.at + Self.net), in: change,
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
      await setter.cancel(one.alarm)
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

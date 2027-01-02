import Foundation
import OSLog
import SwiftUI
import XinuCards
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

/// The next reminders, set on this device itself, so that they come when the Mac is off or there is no network. The Mac
/// is told which these are and pushes nothing for them: each one rings once.
public enum HeldReminders: WakeWork {
  public static let id = "reminders"
  /// Of the 64 notices that the system keeps for an app. The rest is for places and for the app's own.
  static let most = 48
  static let days = 14
  /// Only the Mac can look at some conditions, so this device waits for its word for so long and rings when none came. The
  /// daemon has the same time.
  static let backup: TimeInterval = 90
  private static let log = Logger(subsystem: "xinu-bot", category: "reminders")

  /// `GET /reminders/upcoming`, read so that a firing without its words still comes.
  struct Upcoming: Decodable, Sendable {
    struct Firing: Decodable, Sendable {
      let firingId: String
      let rev: String
      let bot: Slug
      let slug: Slug
      let at: Millis
      let local: String?
      let zone: String?
      let text: String?
      /// What this device cannot know, in words, when it has to ring by itself.
      let unchecked: String?

      /// The time on the clock of its owner, wherever they are.
      var ownClock: String? { zone == "owner" ? local : nil }
      var notice: FiringNotice { FiringNotice(bot: bot, slug: slug, firing: firingId) }
    }
    /// How new the list is. A daemon that is older does not say it.
    let seq: Int?
    let firings: [Firing]
  }

  public static func run(_ workspace: Workspace) async throws { try await refresh(workspace) }

  /// One reading after the other: two at once would each set the same alarm.
  @MainActor private static var line: Task<Void, Never>?

  /// While the app is open. What fails now is done at the next change, and until then the device has what it held.
  @MainActor static func follow(_ workspace: Workspace) async {
    do {
      // The owner asked for an alarm, and the system has not asked them yet whether it may.
      if try await refresh(workspace), let alarms = workspace.alarms,
        await alarms.permission() == .unasked, await alarms.ask() == .allowed
      {
        try await refresh(workspace)
      }
    } catch {
      if !Task.isCancelled { log.error("the list of reminders was not read") }
    }
  }

  /// First the new ones are set, then the Mac hears it, then the old ones go. Cut off anywhere, one may ring twice and
  /// none is lost. The Mac also says which of those that it hears of are wrong by now. Returns whether an alarm waits
  /// for the permission of the owner.
  @discardableResult
  @MainActor public static func refresh(
    _ workspace: Workspace, calendar: Calendar = .current
  ) async throws -> Bool {
    let before = line
    let work = Task { @MainActor in
      await before?.value
      try Task.checkCancellation()
      return try await read(workspace, calendar)
    }
    line = Task { _ = await work.result }
    return try await withTaskCancellationHandler {
      try await work.value
    } onCancel: {
      work.cancel()
    }
  }

  @MainActor private static func read(_ workspace: Workspace, _ calendar: Calendar) async throws
    -> Bool
  {
    let notifier = workspace.notices
    let waiting = try await workspace.store.outbox().compactMap { Answered($0) }
    for one in waiting { await AlarmRound.end(one, in: workspace) }
    let alarms = await AlarmRound(workspace, calendar)
    let list = try JSONDecoder().decode(
      Upcoming.self,
      from: try await workspace.read("/reminders/upcoming?days=\(days)&limit=\(most)"))
    let isAllowed = await notifier.permission() == .allowed
    var held: [JSONValue] = []
    var kept = Set(waiting.compactMap(\.standIn))
    var due: [AlarmRound.Due] = []
    for firing in list.firings.prefix(most) {
      let named = firing.notice
      guard !waiting.contains(where: { $0.ends(named) }),
        let time = time(of: firing, now: workspace.now(), in: calendar)
      else { continue }
      let words = [firing.text, firing.unchecked].compactMap(\.self).joined(separator: "\n")
      // What is said only when the Mac could not look comes later than its time, and is no alarm.
      if let alarms, firing.unchecked == nil, let at = moment(time, in: calendar) {
        let one = AlarmRound.Due(
          named: named, rev: firing.rev, at: at, clock: clock(time),
          net: later(time, by: AlarmRound.net, in: calendar), words: words, version: list.seq)
        due.append(one)
        if await alarms.speaks(for: one) { continue }
      }
      guard isAllowed else { continue }
      do {
        try await PendingNoticeChange.perform(on: notifier) { change in
          try await schedule(
            named, id: named.id, words: words, version: list.seq, at: time, in: change,
            showsPreviews: { workspace.showsPreviews })
        }
      } catch {
        log.error("a reminder was not taken by the system")
        continue
      }
      kept.insert(named.id)
      var one: JSONObject = ["firingId": .string(firing.firingId), "rev": .string(firing.rev)]
      if firing.unchecked != nil { one["backup"] = .bool(true) }
      held.append(.object(one))
    }
    let end = list.firings.count < most ? nil : list.firings.last.map { Date(millis: $0.at) }
    try await alarms?.dropUnlisted(due, end: end)
    let swapped = try await alarms?.carryOut(due) ?? []
    kept.subtract(swapped.map { FiringNotice.id(of: $0) })
    held.removeAll {
      if case .object(let one) = $0, case .string(let id)? = one["firingId"] {
        swapped.contains(id)
      } else {
        false
      }
    }
    if let alarms { kept.formUnion(alarms.nets) }
    // One that stands in for a firing that was put off names that firing, and has an id of its own.
    let shown = await notifier.own().compactMap { own -> String? in
      guard own.hasRung, let named = own.url.flatMap(FiringNotice.init), named.id == own.id
      else { return nil }
      return named.firing
    }
    var body: JSONObject = [
      "deviceId": .string(workspace.deviceId), "held": .array(held),
      "shown": .array(shown.map { .string($0) }),
    ]
    if let seq = list.seq { body["seq"] = .integer(Int64(seq)) }
    let answer = try await workspace.now(
      Mutation(kind: .other, route: "POST /reminders/held", body: body))
    var gone: Set<String> = []
    if case .object(let fields) = answer, case .array(let wrong)? = fields["gone"] {
      for case .string(let firing) in wrong { gone.insert(FiringNotice.id(of: firing)) }
    }
    await PendingNoticeChange.perform(on: notifier) { _ in
      let old =
        await notifier.pending().filter {
          $0.hasPrefix(FiringNotice.prefix) && !kept.contains($0)
        } + gone
      if !old.isEmpty { await notifier.withdraw(old) }
    }
    await alarms?.tellWhatWasDone()
    return alarms?.asks == true
  }

  private static func moment(_ time: NoticeTime, in calendar: Calendar) -> Date? {
    switch time {
    case .at(let date): date
    case .clock(let parts): calendar.date(from: parts)
    case .region: nil
    }
  }

  private static func clock(_ time: NoticeTime) -> DateComponents? {
    if case .clock(let parts) = time { parts } else { nil }
  }

  private static func later(
    _ time: NoticeTime, by wait: TimeInterval, in calendar: Calendar
  ) -> NoticeTime {
    switch time {
    case .at(let date): .at(date + wait)
    case .clock(let parts):
      calendar.date(from: parts).map {
        NoticeTime.clock(calendar.dateComponents(Answered.clockParts, from: $0 + wait))
      } ?? time
    case .region: time
    }
  }

  /// A time that goes with its owner is the one that the clock of this device shows. Where that is over here and the
  /// moment itself is not, the moment counts.
  static func time(of firing: Upcoming.Firing, now: Date, in calendar: Calendar) -> NoticeTime? {
    let wait = firing.unchecked == nil ? 0 : backup
    let moment = Date(millis: firing.at) + wait
    if let clock = firing.ownClock, let here = Answered.date(clock, in: calendar), here > now {
      return .clock(calendar.dateComponents(Answered.clockParts, from: here + wait))
    }
    return moment > now ? .at(moment) : nil
  }

  static func notice(
    _ named: FiringNotice, id: String, _ words: String?, version: Int? = nil
  ) -> Notice {
    let text = words.flatMap { $0.isEmpty ? nil : $0 }
    return Notice(
      id: id, title: text == nil ? Notice.plainTitle : ReminderNotices.title,
      body: text ?? Notice.plainBody, category: ReminderNotices.category.id, level: .timeSensitive,
      rings: true, url: named.url, comesOverApp: true, version: version)
  }

  /// A request still on its way to the system can miss the sweep when previews are turned off.
  @MainActor static func schedule(
    _ named: FiringNotice, id: String, words: String?, version: Int? = nil,
    at time: NoticeTime, in change: PendingNoticeChange, showsPreviews: @MainActor () -> Bool
  ) async throws {
    let notifier = change.notifier
    let preview = showsPreviews() ? words : nil
    try await notifier.schedule(notice(named, id: id, preview, version: version), time)
    if preview != nil, !showsPreviews() {
      await change.hidePreview(for: id)
      guard await notifier.pending().contains(id) else { throw CancellationError() }
    }
  }

  /// What the owner said to one changes the notices of this device before the Mac knows. Returns the one that stands in
  /// for the Mac's until then.
  @discardableResult
  @MainActor static func take(
    _ answered: Answered, on notifier: any Notifier, now: Date,
    calendar: Calendar = .current, words: String? = nil,
    showsPreviews: @MainActor () -> Bool = { false }
  ) async -> String? {
    let parts = answered.route.split(separator: "/").map(String.init)
    guard let firing = answered.firing, let standIn = answered.standIn, parts.count == 5 else {
      return nil
    }
    let named = FiringNotice(bot: parts[2], slug: parts[3], firing: firing)
    guard answered.ends(named) else { return nil }
    return await PendingNoticeChange.perform(on: notifier) { change in
      let over = await notifier.own().filter {
        $0.url.flatMap(FiringNotice.init).map(answered.ends) == true
      }
      await notifier.withdraw([named.id, standIn] + over.map(\.id))
      guard let time = answered.again(in: calendar), isAhead(time, now, calendar) else {
        return nil
      }
      do {
        try await schedule(
          named, id: standIn, words: words, at: time, in: change, showsPreviews: showsPreviews)
        return standIn
      } catch {
        log.error("a reminder that was put off was not taken by the system")
        return nil
      }
    }
  }

  private static func isAhead(_ time: NoticeTime, _ now: Date, _ calendar: Calendar) -> Bool {
    switch time {
    case .at(let date): date > now
    case .clock(let parts): calendar.date(from: parts).map { $0 > now } ?? false
    case .region: true
    }
  }

  /// The same for an answer that was given in the app and waits there.
  @MainActor static func take(_ item: OutboxItem, in workspace: Workspace) async {
    guard let answered = Answered(item) else { return }
    await AlarmRound.end(answered, in: workspace)
    var words = answered.text
    if words == nil, let id = answered.card, let card = try? await workspace.store.card(id),
      case .reminder(let body) = card.body
    {
      words = body.text
    }
    // An answer from a notice already has a stand-in timed from the tap.
    if words == nil, let standIn = answered.standIn,
      await workspace.notices.pending().contains(standIn)
    {
      return
    }
    await take(
      answered, on: workspace.notices, now: workspace.now(), words: words,
      showsPreviews: { workspace.showsPreviews })
  }
}

/// Lies under the open app: the list is read again when the link is there, when a reminder changed, when the owner
/// switched the words on or off, and when an answer has reached the Mac.
public struct HoldsReminders: ViewModifier {
  private struct Moment: Hashable {
    let isLive: Bool
    let changes: Int
    let showsWords: Bool
    let waiting: [String]
  }

  private let workspace: Workspace
  @State private var waiting: [String] = []

  public init(_ workspace: Workspace) { self.workspace = workspace }

  public func body(content: Content) -> some View {
    content
      .task {
        // On opening offline, finish any preview withdrawal interrupted when the app last closed.
        if !workspace.showsPreviews {
          await workspace.notices.hidePreviews(forPending: FiringNotice.prefix)
        }
        for await items in workspace.store.observeOutbox() {
          let mine = items.filter { Answered($0) != nil }
          for item in mine where !waiting.contains(item.id) {
            await HeldReminders.take(item, in: workspace)
          }
          waiting = mine.map(\.id)
        }
      }
      .task(
        id: Moment(
          isLive: workspace.link.isLive, changes: workspace.news.automations,
          showsWords: workspace.showsPreviews, waiting: waiting)
      ) {
        // Workspace removes previews locally, whether or not the list can be read again.
        if workspace.link.isLive { await HeldReminders.follow(workspace) }
      }
  }
}

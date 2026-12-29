#if os(macOS)
  @preconcurrency import EventKit
  import Foundation
  import OSLog
  @preconcurrency import MapKit
  import XinuProtocol

  /// List ids, not names, pin the grant to the selection made in this installation.
  @MainActor
  public final class MacDay {
    private static var tried: [String: Date] = [:]
    private let book = EKEventStore()
    private let key: String
    private let defaults = UserDefaults.standard
    public init(device: String) { key = "today." + device }
    public var selected: [String] {
      get { defaults.stringArray(forKey: key + ".lists") ?? [] }
      set { defaults.set(newValue, forKey: key + ".lists") }
    }
    public var preferred: String? {
      get { defaults.string(forKey: key + ".preferred") }
      set { defaults.set(newValue, forKey: key + ".preferred") }
    }
    public var maps: Bool {
      get { defaults.bool(forKey: key + ".maps") }
      set { defaults.set(newValue, forKey: key + ".maps") }
    }
    public var start: String {
      get { defaults.string(forKey: key + ".start") ?? "" }
      set {
        if newValue != start { defaults.set(UUID().uuidString, forKey: key + ".origin") }
        defaults.set(newValue, forKey: key + ".start")
      }
    }
    public func choose() async throws -> [DayList] {
      guard try await book.requestFullAccessToReminders() else { throw Problem.access }
      return book.calendars(for: .reminder).map {
        DayList(id: $0.calendarIdentifier, title: $0.title + " · " + $0.source.title)
      }
    }
    private enum Problem: Error { case access, changed, incomplete }
    private var calendars: [EKCalendar] {
      guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess else { return [] }
      return book.calendars(for: .reminder).filter { selected.contains($0.calendarIdentifier) }
    }
    private nonisolated static func stamp(_ item: EKReminder) -> Int {
      Int((item.lastModifiedDate?.timeIntervalSince1970 ?? 0) * 1000)
    }
    private func snapshot() async throws -> DayReport {
      let chosen = calendars
      let lists = chosen.map { DayList(id: $0.calendarIdentifier, title: $0.title) }
      var report = DayReport(lists: lists, items: [])
      guard !chosen.isEmpty else { return report }
      let predicate = book.predicateForIncompleteReminders(
        withDueDateStarting: nil, ending: nil, calendars: chosen)
      let items: [DayItem]? = await withCheckedContinuation { reply in
        book.fetchReminders(matching: predicate) { result in
          let items = result?.map { r in
            DayItem(
              id: r.calendarItemIdentifier, list: r.calendar.calendarIdentifier,
              title: String((r.title ?? "").prefix(500)),
              at: r.dueDateComponents?.date.map { Int($0.timeIntervalSince1970 * 1000) },
              stamp: Int((r.lastModifiedDate?.timeIntervalSince1970 ?? 0) * 1000))
          }
          reply.resume(returning: items)
        }
      }
      guard let items, items.count <= 1000, lists.count <= 100,
        items.allSatisfy({ selected.contains($0.list) })
      else { throw Problem.incomplete }
      report.items = items
      if let preferred, lists.contains(where: { $0.id == preferred }) {
        report.defaultList = preferred
      }
      return report
    }
    private func apply(_ edit: DayEdit) async throws {
      guard let list = calendars.first(where: { $0.calendarIdentifier == edit.list }),
        list.allowsContentModifications
      else { throw Problem.access }
      let r: EKReminder
      if let id = edit.id {
        guard let existing = book.calendarItem(withIdentifier: id) as? EKReminder,
          selected.contains(existing.calendar.calendarIdentifier),
          Self.stamp(existing) == edit.stamp
        else { throw Problem.changed }
        r = existing
      } else {
        // A reply lost after save cannot create a second item, even after a restart.
        let marker = URL(string: "xinubot-reminder:" + edit.key)
        guard let marker else { throw Problem.changed }
        let predicate = book.predicateForReminders(in: [list])
        let exists: Bool? = await withCheckedContinuation { reply in
          book.fetchReminders(matching: predicate) { items in
            reply.resume(returning: items?.contains { $0.url == marker })
          }
        }
        guard let exists else { throw Problem.incomplete }
        if exists { return }
        r = EKReminder(eventStore: book)
        r.url = marker
      }
      try Task.checkCancellation()
      guard selected.contains(list.calendarIdentifier) else { throw Problem.access }
      r.calendar = list
      if let title = edit.title { r.title = title }
      if let at = edit.at {
        let date = Date(timeIntervalSince1970: Double(at) / 1000)
        r.dueDateComponents = Calendar.current.dateComponents(
          [.calendar, .timeZone, .year, .month, .day, .hour, .minute], from: date)
        r.alarms = [EKAlarm(absoluteDate: date)]
      }
      if let done = edit.done { r.isCompleted = done }
      try book.save(r, commit: true)
    }
    private func estimate(_ drive: DayDrive) async throws -> DayTime? {
      let from = drive.from ?? start
      guard maps, !from.isEmpty, let source = try await DayRound.place(from), maps,
        let destination = try await DayRound.place(drive.to), maps
      else { return nil }
      let request = MKDirections.Request()
      request.transportType = .automobile
      request.source = source
      request.destination = destination
      request.arrivalDate = Date(timeIntervalSince1970: Double(drive.at) / 1000)
      let eta = try await MKDirections(request: request).calculateETA()
      let minutes = Int(ceil(eta.expectedTravelTime / 60))
      return (1...1440).contains(minutes) ? DayTime(key: drive.key, minutes: minutes) : nil
    }
    func exchange(with daemon: any DayReporting) async throws {
      await DayRound.exchange(
        lists: { try await self.sendLists(daemon) }, routes: { try await self.sendRoutes(daemon) })
    }
    private func sendLists(_ daemon: any DayReporting) async throws {
      guard defaults.object(forKey: key + ".lists") != nil else { return }
      let report = try await snapshot()
      let orders: DayOrders = try await daemon.reportDay(report)
      if let edit = orders.edits.first {
        var failed = false
        do { try await apply(edit) } catch Problem.changed { failed = true } catch Problem.access {
          failed = true
        }
        var updated = try await snapshot()
        updated.applied = edit.key
        if failed {
          updated.error = "This reminder changed on your Mac. Check it in Apple Reminders."
        }
        let _: DayOrders = try await daemon.reportDay(updated)
      }
    }
    private func sendRoutes(_ daemon: any DayReporting) async throws {
      guard maps else { return }
      let origin = defaults.string(forKey: key + ".origin") ?? "initial"
      let orders = try await daemon.reportDay(DayReport(maps: true, origin: origin))
      var times: [DayTime] = []
      // One unresolvable stop cannot consume every refresh or hide the next trip.
      Self.tried = Self.tried.filter { Date.now.timeIntervalSince($0.value) < 3600 }
      let due = orders.drives.filter { Self.tried[key + $0.key] == nil }
      for drive in due.prefix(5) where maps {
        Self.tried[key + drive.key] = Date.now
        try Task.checkCancellation()
        do { if let time = try await estimate(drive) { times.append(time) } } catch {
          DayServices.log.info("Travel time is not available.")
        }
      }
      if maps, !times.isEmpty, origin == (defaults.string(forKey: key + ".origin") ?? "initial") {
        let _: DayOrders = try await daemon.reportDay(
          DayReport(maps: true, origin: origin, times: times))
      }
    }
  }
#endif

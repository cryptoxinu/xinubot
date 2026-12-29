import AppKit
import Observation
import XinuFeatures
import XinuPlatform
import XinuStore
import XinuSync

/// Facts from the titles that macOS already makes visible. No screenshots, key events, accessibility access or timer.
struct WorkDay: Codable, Equatable, Sendable {
  struct Entry: Codable, Equatable, Sendable {
    let time: Date
    let app: String
    let title: String?
  }
  var enabled = false
  var chosen: Set<String> = []
  var entries: [Entry] = []
  var purgeGeneration: Int?

  mutating func today(_ now: Date) {
    entries.removeAll { !Calendar.current.isDate($0.time, inSameDayAs: now) }
  }

  mutating func activated(id: String, name: String, at: Date, title: () -> String?) {
    guard enabled, chosen.contains(id) else { return }
    today(at)
    let line = title()?.trimmingCharacters(in: .whitespacesAndNewlines)
    let words = line.flatMap { $0.isEmpty ? nil : String($0.prefix(160)) }
    let last = entries.last
    if let last, last.app == name, last.title == words, at.timeIntervalSince(last.time) < 60 {
      return
    }
    entries.append(Entry(time: at, app: name, title: words))
    if entries.count > 500 { entries.removeFirst(entries.count - 500) }
  }
}

@MainActor @Observable final class WorkJournal {
  private let vault: any MirrorVault
  private let now: () -> Date
  private let calendar: NotificationCenter
  private let writes = DispatchQueue(label: "dev.example.xinubot.journal", qos: .utility)
  private var device: String?
  private var disk: JournalDisk?
  private var titles: URL?
  private var session = UUID()
  var ready: Bool { device != nil }
  private(set) var day = WorkDay()
  private(set) var problem: String?
  @ObservationIgnored private var observer: (any NSObjectProtocol)?
  @ObservationIgnored private var midnight: (any NSObjectProtocol)?
  @ObservationIgnored private var sessions: Task<Void, Never>?
  @ObservationIgnored private var changes: Task<Void, Never>?

  init(
    vault: any MirrorVault, calendar: NotificationCenter = .default,
    now: @escaping () -> Date = { Date() }
  ) {
    self.vault = vault
    self.calendar = calendar
    self.now = now
    midnight = calendar.addObserver(forName: .NSCalendarDayChanged, object: nil, queue: .main) {
      [weak self] _ in MainActor.assumeIsolated { self?.newDay() }
    }
  }

  func start(_ client: Client) {
    sessions?.cancel()
    sessions = Task { [weak self] in
      for await session in Observations({ WindowSession(client) }) {
        guard let self, !Task.isCancelled else { return }
        self.close()
        if case .open(let workspace) = session, !workspace.isTryOut {
          self.changes = Task { [weak self] in
            await self?.open(workspace.deviceId, store: workspace.store)
            guard !Task.isCancelled else { return }
            for await link in workspace.store.observeLink() {
              guard let self, !Task.isCancelled else { return }
              self.purged(link.purgeGeneration)
            }
          }
        } else if case .forget = session {
          self.titles = nil
        }
      }
    }
  }

  /// Titles have no source IDs. The mirror advances this value even behind the lock.
  func purged(_ count: Int) {
    guard ready, day.purgeGeneration != count else { return }
    day.purgeGeneration = count
    clear()
  }

  func close() {
    changes?.cancel()
    changes = nil
    unwatch()
    session = UUID()
    device = nil
    disk = nil
    day = WorkDay()
    problem = nil
  }

  func open(_ id: String, store: Store) async {
    guard !Task.isCancelled else { return }
    let turn = session
    do {
      // Opening follows pending writes, including deletes, without blocking the main actor.
      let (disk, saved): (JournalDisk?, WorkDay) = try await withCheckedThrowingContinuation {
        done in
        writes.async { [vault] in
          done.resume(
            with: Result {
              let disk = try JournalDisk(vault, id: id)
              return (disk, try disk?.load() ?? WorkDay())
            })
        }
      }
      let generation = try await store.link().purgeGeneration
      guard session == turn, !Task.isCancelled else { return }
      self.disk = disk
      titles = disk?.entries
      device = id
      var current = saved
      let stale = saved.purgeGeneration != generation && !saved.entries.isEmpty
      if stale { current.entries = [] }
      current.purgeGeneration = generation
      day = current
      if !saved.entries.isEmpty { save(settings: true) }
      if stale { clear() }
      newDay()
      watch()
    } catch {
      guard session == turn, !Task.isCancelled else { return }
      problem = "The journal could not be opened. Recording is off."
    }
  }

  func set(_ enabled: Bool) {
    day.enabled = enabled
    save(settings: true)
    watch()
  }
  func choose(_ id: String, on: Bool) {
    if on { day.chosen.insert(id) } else { day.chosen.remove(id) }
    save(settings: true)
    watch()
  }

  func clear() {
    day.entries = []
    guard let titles else { return }
    enqueue {
      if FileManager.default.fileExists(atPath: titles.path) {
        try FileManager.default.removeItem(at: titles)
      }
    }
  }

  private func newDay() {
    let before = day.entries.count
    day.today(now())
    if device == nil || (before > 0 && day.entries.isEmpty) {
      clear()
    } else if before != day.entries.count {
      save(settings: false)
    }
  }

  private func unwatch() {
    if let observer { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
    observer = nil
  }

  private func watch() {
    unwatch()
    guard device != nil, day.enabled, !day.chosen.isEmpty else { return }
    observer = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.activated() }
    }
  }

  private func activated() {
    guard device != nil, day.enabled, let program = NSWorkspace.shared.frontmostApplication,
      let id = program.bundleIdentifier, day.chosen.contains(id), let name = program.localizedName
    else { return }
    record(id: id, name: name) {
      let info =
        CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        as? [[String: Any]]
      let first = info?.first {
        ($0[kCGWindowOwnerPID as String] as? Int32) == program.processIdentifier
          && ($0[kCGWindowLayer as String] as? Int) == 0
      }
      return first?[kCGWindowName as String] as? String
    }
  }

  func record(id: String, name: String, title: () -> String?) {
    let before = day.entries.last
    day.activated(id: id, name: name, at: now(), title: title)
    if day.entries.last != before { save(settings: false) }
  }

  private func save(settings: Bool) {
    guard let disk else {
      problem = "This journal lasts only until you lock or quit the app."
      return
    }
    enqueue { [day] in try disk.save(day, settings: settings) }
  }

  private func enqueue(_ operation: @escaping @Sendable () throws -> Void) {
    writes.async { [weak self, session] in
      do { try operation() } catch {
        Task { @MainActor [weak self] in
          guard let self, self.session == session else { return }
          self.day.enabled = false
          self.unwatch()
          self.problem = "The journal could not be updated. Recording has stopped on this Mac."
        }
      }
    }
  }

  func flush() async {
    await withCheckedContinuation { done in writes.async { done.resume() } }
  }

  isolated deinit {
    sessions?.cancel()
    changes?.cancel()
    if let midnight { calendar.removeObserver(midnight) }
    unwatch()
  }
}

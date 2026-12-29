import AppKit
import CryptoKit
import Observation
import XinuFeatures
import XinuPlatform
import XinuSync

/// Facts from the titles that macOS already makes visible. No screenshots, key events, accessibility access or timer.
struct WorkDay: Codable, Equatable {
  struct Entry: Codable, Equatable {
    let time: Date
    let app: String
    let title: String?
  }
  var enabled = false
  var chosen: Set<String> = []
  var entries: [Entry] = []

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
  private var device: String?
  private(set) var day = WorkDay()
  private(set) var problem: String?
  @ObservationIgnored private var observer: (any NSObjectProtocol)?
  @ObservationIgnored private var sessions: Task<Void, Never>?
  init(vault: any MirrorVault) { self.vault = vault }

  func start(_ client: Client) {
    sessions?.cancel()
    sessions = Task { [weak self] in
      for await session in Observations({ WindowSession(client) }) {
        guard let self, !Task.isCancelled else { return }
        if case .open(let workspace) = session {
          self.open(workspace.deviceId)
        } else {
          self.close()
        }
      }
    }
  }

  func close() {
    unwatch()
    device = nil
    day = WorkDay()
    problem = nil
  }

  func open(_ id: String) {
    guard device != id else { return }
    close()
    device = id
    do {
      guard let (file, key) = try location(id), FileManager.default.fileExists(atPath: file.path)
      else { return }
      let box = try AES.GCM.SealedBox(combined: Data(contentsOf: file))
      let plain = try AES.GCM.open(box, using: key, authenticating: Data(("journal/" + id).utf8))
      day = try JSONDecoder().decode(WorkDay.self, from: plain)
      day.today(Date())
      refresh()
    } catch { problem = "The journal could not be opened. Recording is off." }
  }

  private func location(_ id: String) throws -> (URL, SymmetricKey)? {
    guard vault.persistent else { return nil }
    let at = try vault.open(id)
    guard let folder = at.folder, let key = at.key else { return nil }
    return (folder.appendingPathComponent("today.sealed"), SymmetricKey(data: key))
  }

  func set(_ enabled: Bool) {
    day.enabled = enabled
    refresh()
  }
  func choose(_ id: String, on: Bool) {
    if on { day.chosen.insert(id) } else { day.chosen.remove(id) }
    refresh()
  }
  func clear() {
    day.entries = []
    save()
  }
  func current() {
    let before = day.entries.count
    day.today(Date())
    if day.entries.count != before { save() }
  }

  private func unwatch() {
    if let observer { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
    observer = nil
  }

  private func refresh() {
    unwatch()
    save()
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
    let before = day.entries.last
    day.activated(id: id, name: name, at: Date()) {
      let info =
        CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        as? [[String: Any]]
      let first = info?.first {
        ($0[kCGWindowOwnerPID as String] as? Int32) == program.processIdentifier
          && ($0[kCGWindowLayer as String] as? Int) == 0
      }
      return first?[kCGWindowName as String] as? String
    }
    if day.entries.last != before { save() }
  }

  private func save() {
    guard let device else { return }
    do {
      guard let (file, key) = try location(device) else {
        problem = "This journal lasts only until you lock or quit the app."
        return
      }
      try FileManager.default.createDirectory(
        at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
      let box = try AES.GCM.seal(
        JSONEncoder().encode(day), using: key, authenticating: Data(("journal/" + device).utf8))
      guard let data = box.combined else { throw CocoaError(.fileWriteUnknown) }
      try data.write(to: file, options: .atomic)
      problem = nil
    } catch {
      day.enabled = false
      unwatch()
      problem = "The journal could not be saved. Recording has stopped on this Mac."
    }
  }
  isolated deinit {
    sessions?.cancel()
    unwatch()
  }
}

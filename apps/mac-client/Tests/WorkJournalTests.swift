import Foundation
import Testing
import XinuPlatform

@testable import XinuMac

@Suite struct WorkJournalTests {
  private struct TestVault: MirrorVault {
    let root: URL
    let persistent = true
    func open(_ pairing: PairingId) -> StoreLocation {
      StoreLocation(
        folder: root.appendingPathComponent(pairing), key: Data(repeating: 7, count: 32))
    }
    func move(_ pairing: PairingId, to other: PairingId) throws {
      try FileManager.default.give(
        root.appendingPathComponent(pairing), to: root.appendingPathComponent(other))
    }
    func lock() {}
    func destroy() throws { try FileManager.default.removeItem(at: root) }
  }

  @MainActor @Test func cleanupWithoutASettingsWindow() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let vault = TestVault(root: root)
    let file = root.appendingPathComponent("one/today.sealed")
    var now = Date()
    let notices = NotificationCenter()
    let journal = WorkJournal(vault: vault, calendar: notices, now: { now })
    journal.open("one")
    journal.choose("editor", on: true)
    journal.set(true)
    journal.record(id: "editor", name: "Editor") { "Yesterday" }
    journal.set(false)
    await journal.flush()
    #expect(journal.day.entries.count == 1)
    #expect(FileManager.default.fileExists(atPath: file.path))
    now = now.addingTimeInterval(2 * 86400)
    notices.post(name: .NSCalendarDayChanged, object: nil)
    await journal.flush()
    #expect(journal.day.entries.isEmpty)
    #expect(!FileManager.default.fileExists(atPath: file.path))
    journal.set(true)
    journal.record(id: "editor", name: "Editor") { "Later" }
    journal.close()
    now = now.addingTimeInterval(2 * 86400)
    journal.open("one")
    await journal.flush()
    #expect(journal.day.entries.isEmpty)
    #expect(!FileManager.default.fileExists(atPath: file.path))
    #expect(journal.day.enabled && journal.day.chosen == ["editor"])
    journal.close()
  }

  @MainActor @Test func purgeFollowsQueuedWritesAndCannotRestoreOldTitles() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let journal = WorkJournal(vault: TestVault(root: root))
    journal.open("one")
    journal.choose("editor", on: true)
    journal.set(true)
    for n in 0..<20 { journal.record(id: "editor", name: "Editor") { "Before \(n)" } }
    journal.open("one", purges: 1)
    #expect(journal.day.entries.isEmpty)
    journal.record(id: "editor", name: "Editor") { "After" }
    journal.open("one", purges: 1)
    journal.close()
    await journal.flush()
    journal.open("one", purges: 1)
    #expect(journal.day.entries.map(\.title) == ["After"])
    journal.close()
  }
  @Test func selectedProgramsOnly() {
    var day = WorkDay()
    let now = Date(timeIntervalSince1970: 1_700_000_000)
    var reads = 0
    func activate(_ id: String) {
      day.activated(id: id, name: "Editor", at: now) {
        reads += 1
        return "Report"
      }
    }
    day.chosen.insert("editor")
    activate("editor")
    day.enabled = true
    activate("other")
    #expect(reads == 0)
    activate("editor")
    #expect(reads == 1)
    #expect(day.entries == [.init(time: now, app: "Editor", title: "Report")])
    day.enabled = false
    activate("editor")
    #expect(reads == 1)
    day.today(now.addingTimeInterval(2 * 86400))
    #expect(day.entries.isEmpty)
  }

  @MainActor @Test func closeForgetsTheOpenCopy() {
    let journal = WorkJournal(vault: MemoryVault())
    journal.open("one")
    journal.set(true)
    journal.choose("editor", on: true)
    #expect(journal.day.enabled)
    journal.close()
    #expect(journal.day == WorkDay())
    journal.open("two")
    #expect(!journal.day.enabled)
  }
}

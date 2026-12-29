import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuStore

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
    let store = try Store(vault.open("one"), of: "one")
    defer { try? store.close() }
    let file = root.appendingPathComponent("one/today.sealed")
    var now = Date()
    let notices = NotificationCenter()
    let journal = WorkJournal(vault: vault, calendar: notices, now: { now })
    await journal.open("one", store: store)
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
    await journal.open("one", store: store)
    await journal.flush()
    #expect(journal.day.entries.isEmpty)
    #expect(!FileManager.default.fileExists(atPath: file.path))
    #expect(journal.day.enabled && journal.day.chosen == ["editor"])
    journal.close()
  }

  @MainActor @Test func purgeFollowsQueuedWritesAndCannotRestoreOldTitles() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let vault = TestVault(root: root)
    let store = try Store(vault.open("one"), of: "one")
    defer { try? store.close() }
    let journal = WorkJournal(vault: vault)
    await journal.open("one", store: store)
    journal.choose("editor", on: true)
    journal.set(true)
    for n in 0..<20 { journal.record(id: "editor", name: "Editor") { "Before \(n)" } }
    try await store.apply([purge])
    journal.purged(try await store.link().purgeGeneration)
    #expect(journal.day.entries.isEmpty)
    journal.record(id: "editor", name: "Editor") { "After" }
    journal.purged(try await store.link().purgeGeneration)
    journal.close()
    await journal.flush()
    await journal.open("one", store: store)
    #expect(journal.day.entries.map(\.title) == ["After"])
    journal.close()
  }
  private var purge: EventFrame {
    EventFrame(
      seq: 1, threadId: nil, tseq: nil, at: 1,
      payload: .purgeApplied(PurgeApplied(n: 1, tombstoneId: "tmb_1", refs: ["rec_1"], seqs: [])))
  }

  @MainActor @Test func backgroundPurgeWhileLockedCannotReviveATitleAtUnlock() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let vault = TestVault(root: root)
    let location = vault.open("one")
    let journal = WorkJournal(vault: vault)
    let first = try Store(location, of: "one")
    await journal.open("one", store: first)
    journal.choose("editor", on: true)
    journal.set(true)
    journal.record(id: "editor", name: "Editor") { "Before lock" }
    journal.close()
    await journal.flush()
    try first.close()
    let file = root.appendingPathComponent("one/today.sealed")
    #expect(FileManager.default.fileExists(atPath: file.path))
    let background = try Store(location, of: "one")
    try await background.apply([purge])
    try background.close()
    let unlocked = try Store(location, of: "one")
    defer { try? unlocked.close() }
    #expect(try await unlocked.link().lastSeq == 1)
    await journal.open("one", store: unlocked)
    #expect(journal.day.entries.isEmpty)
    #expect(journal.day.enabled && journal.day.chosen == ["editor"])
    await journal.flush()
    #expect(!FileManager.default.fileExists(atPath: file.path))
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

  @MainActor @Test func closeForgetsTheOpenCopy() async throws {
    let journal = WorkJournal(vault: MemoryVault())
    let one = try Store(.memory, of: "one")
    let two = try Store(.memory, of: "two")
    defer {
      try? one.close()
      try? two.close()
    }
    await journal.open("one", store: one)
    journal.set(true)
    journal.choose("editor", on: true)
    #expect(journal.day.enabled)
    journal.close()
    #expect(journal.day == WorkDay())
    await journal.open("two", store: two)
    #expect(!journal.day.enabled)
  }
}

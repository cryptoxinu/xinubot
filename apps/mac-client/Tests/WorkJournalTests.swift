import Foundation
import Testing
import XinuPlatform

@testable import XinuMac

@Suite struct WorkJournalTests {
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

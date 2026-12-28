import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

@MainActor @Suite struct NotesConsentTests {
  private let mac = ConnectionChoice(id: "desk", title: "Desk", kind: "mac")
  private let cloud = ConnectionChoice(id: "cloud", title: "iCloud", kind: "account", access: .read)

  @Test func matchingAccountNamesCannotBeSignedEvenForEveryFolder() throws {
    let other = ConnectionChoice(id: "other", title: "iCloud", kind: "account")
    var choices = try #require(NotesChoices([mac, cloud, other]))
    choices.toggleAccount("other")
    choices.toggleAll()
    #expect(choices.selectedAccounts.isEmpty)
    #expect(!choices.allFolders)
    #expect(choices.item(for: "notes") == nil)
  }

  @Test func matchingFoldersDoNotReplaceThePreviousChoiceOrWidenIt() throws {
    let rows = [
      mac, cloud,
      ConnectionChoice(id: "old", title: "Receipts", kind: "folder:cloud", access: .read),
      ConnectionChoice(id: "new", title: "Receipts", kind: "folder:cloud"),
      ConnectionChoice(id: "keep", title: "House", kind: "folder:cloud", access: .read),
    ]
    var choices = try #require(NotesChoices(rows))
    choices.toggleFolder("new")
    #expect(!choices.allFolders)
    #expect(choices.selectedFolders == ["keep"])
    let item = try #require(choices.item(for: "notes"))
    guard case .object(let value) = item.value else {
      Issue.record("No Notes scope")
      return
    }
    #expect(
      value["folders"] == .array([.object(["id": .string("keep"), "name": .string("House")])]))
  }

  @Test func anAmbiguousFolderAloneCannotReachTheSignature() async throws {
    let scene = try await ConnectionsScene()
    let first = scene.flow(.service("apple_notes"))
    await first.connect(to: "personal")
    let id = try #require(first.id)
    scene.demo.connections.turn { state in
      state.rows[0].words = .needsYou
      state.rows[0].reason = "setup_incomplete"
      state.conversations[id] = [
        ConnectionChoice(id: "desk", title: "Desk", kind: "mac_partial"),
        ConnectionChoice(id: "cloud", title: "iCloud", kind: "account", access: .read),
        ConnectionChoice(id: "a", title: "Receipts", kind: "folder:cloud", access: .read),
        ConnectionChoice(id: "b", title: "Receipts", kind: "folder:cloud"),
      ]
    }
    await scene.model.load()
    let repair = scene.flow(.detail, id: id)
    await repair.repair()
    #expect(repair.page == .notes)
    repair.notes?.toggleFolder("b")
    repair.notes?.toggleAll()
    await repair.signNotes()
    #expect(!repair.isDone)
    #expect(await scene.asked("/policy/pending").isEmpty)
  }

  @Test func aNameUnavailableOnTheMacStaysOutOfTheSelectedScope() throws {
    let rows = [
      mac, cloud,
      ConnectionChoice(id: "other", title: "Work", kind: "ambiguous_account"),
      ConnectionChoice(id: "a", title: "Bills", kind: "ambiguous_folder:cloud"),
      ConnectionChoice(id: "b", title: "Receipts (iCloud)", kind: "folder:cloud"),
      ConnectionChoice(id: "office", title: "Office", kind: "account"),
      ConnectionChoice(id: "c", title: "Receipts (Office)", kind: "folder:office"),
    ]
    var choices = try #require(NotesChoices(rows))
    #expect(choices.needsCheck)
    #expect(choices.unavailableAccounts == ["Work"])
    #expect(choices.unavailable(in: "cloud") == ["Bills"])
    choices.toggleAccount("other")
    choices.toggleFolder("a")
    #expect(!choices.canGoOn)
    choices.toggleFolder("b")
    let item = try #require(choices.item(for: "notes"))
    guard case .object(let value) = item.value else {
      Issue.record("No Notes scope")
      return
    }
    let selected: JSONValue = .object(["id": .string("b"), "name": .string("Receipts (iCloud)")])
    #expect(value["folders"] == .array([selected]))
  }
}

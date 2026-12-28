import XinuProtocol
import XinuSync

/// A look lists names only. A missing folder never means "every folder", even when it was the last one.
struct NotesChoices {
  let mac: ConnectionChoice
  let accounts: [ConnectionChoice]
  private let folders: [ConnectionChoice]
  private(set) var selectedAccounts: Set<String>
  private(set) var selectedFolders: Set<String>
  private(set) var allFolders = false

  init?(_ choices: [ConnectionChoice]) {
    guard let first = choices.first, first.kind == "mac" || first.kind == "mac_partial",
      choices.allSatisfy({ !$0.id.isEmpty && !$0.title.isEmpty })
    else { return nil }
    let accounts = choices.filter { $0.kind == "account" }
    let kinds = Set(accounts.map { "folder:\($0.id)" })
    let folders = choices.filter { kinds.contains($0.kind) }
    guard !accounts.isEmpty, accounts.count <= 20, accounts.count == kinds.count,
      Set(folders.map(\.id)).count == folders.count,
      choices.count == 1 + accounts.count + folders.count
    else { return nil }
    self.mac = first
    self.accounts = accounts
    self.folders = folders
    let selected = accounts.filter { $0.access == .read }
    selectedAccounts = Set(selected.map(\.id))
    let included = Set(selected.map { "folder:\($0.id)" })
    selectedFolders = Set(
      folders.filter { included.contains($0.kind) && $0.access == .read }.map(\.id))
  }

  var isPartial: Bool { mac.kind == "mac_partial" }
  var isTooMuch: Bool { !allFolders && selectedFolders.count > 50 }
  var canGoOn: Bool {
    guard !selectedAccounts.isEmpty, !isTooMuch else { return false }
    if allFolders { return !isPartial }
    return selectedAccounts.allSatisfy { account in
      folders(in: account).contains { selectedFolders.contains($0.id) }
    }
  }

  func folders(in account: String) -> [ConnectionChoice] {
    folders.filter { $0.kind == "folder:\(account)" }
  }

  mutating func toggleAccount(_ id: String) {
    guard accounts.contains(where: { $0.id == id }) else { return }
    allFolders = false
    if selectedAccounts.remove(id) == nil {
      selectedAccounts.insert(id)
    } else {
      selectedFolders.subtract(folders(in: id).map(\.id))
    }
  }

  mutating func toggleFolder(_ id: String) {
    guard !allFolders, let folder = folders.first(where: { $0.id == id }),
      selectedAccounts.contains(where: { folder.kind == "folder:\($0)" })
    else { return }
    if selectedFolders.remove(id) == nil { selectedFolders.insert(id) }
  }

  mutating func toggleAll() {
    guard !selectedAccounts.isEmpty, !isPartial else { return }
    allFolders.toggle()
  }

  func item(for id: AccountId) -> PolicyNow.Item? {
    guard canGoOn else { return nil }
    func named(_ row: ConnectionChoice) -> JSONValue {
      .object(["id": .string(row.id), "name": .string(row.title)])
    }
    var value: JSONObject = [
      "v": .integer(1), "mac": named(mac),
      "accounts": .array(accounts.filter { selectedAccounts.contains($0.id) }.map(named)),
    ]
    if !allFolders {
      value["folders"] = .array(folders.filter { selectedFolders.contains($0.id) }.map(named))
    }
    return PolicyNow.Item(kind: "thing_setting", key: "notes.\(id).read", value: .object(value))
  }
}

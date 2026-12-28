import XinuProtocol
import XinuSync

/// A look lists names only. A missing folder never means "every folder", even when it was the last one.
struct NotesChoices {
  let mac: ConnectionChoice
  let accounts: [ConnectionChoice]
  let unavailableAccounts: [String]
  private let folders: [ConnectionChoice]
  private let unavailableFolders: [ConnectionChoice]
  private(set) var selectedAccounts: Set<String>
  private(set) var selectedFolders: Set<String>
  private(set) var allFolders = false

  init?(_ choices: [ConnectionChoice]) {
    guard let first = choices.first, first.kind == "mac" || first.kind == "mac_partial",
      choices.allSatisfy({ !$0.id.isEmpty && !$0.title.isEmpty })
    else { return nil }
    let accounts = choices.filter { $0.kind == "account" || $0.kind == "ambiguous_account" }
    let kinds = Set(accounts.map { "folder:\($0.id)" })
    let blockedKinds = Set(kinds.map { "ambiguous_\($0)" })
    let folders = choices.filter { kinds.contains($0.kind) || blockedKinds.contains($0.kind) }
    guard !accounts.isEmpty, accounts.count <= 20, accounts.count == kinds.count,
      Set(folders.map(\.id)).count == folders.count,
      choices.count == 1 + accounts.count + folders.count
    else { return nil }
    // Earlier daemons can send two ordinary rows that read the same on the sheet.
    func unavailable(_ rows: [ConnectionChoice]) -> Set<String> {
      let groups = Dictionary(grouping: rows, by: \.title)
      let blocked = groups.filter { _, group in
        group.count > 1 || group.contains { $0.kind.hasPrefix("ambiguous_") }
      }
      return Set(blocked.keys)
    }
    let blockedAccounts = unavailable(accounts)
    let blockedFolders = unavailable(folders)
    self.mac = first
    self.accounts = accounts.filter { !blockedAccounts.contains($0.title) }
    unavailableAccounts = blockedAccounts.sorted()
    self.folders = folders.filter { !blockedFolders.contains($0.title) }
    unavailableFolders = folders.filter { blockedFolders.contains($0.title) }
    let selected = self.accounts.filter { $0.access == .read }
    selectedAccounts = Set(selected.map(\.id))
    let included = Set(selected.map { "folder:\($0.id)" })
    selectedFolders = Set(
      self.folders.filter { included.contains($0.kind) && $0.access == .read }.map(\.id))
  }

  var isPartial: Bool { mac.kind == "mac_partial" }
  var isTooMuch: Bool { !allFolders && selectedFolders.count > 50 }
  var canGoOn: Bool {
    guard !isPartial, !selectedAccounts.isEmpty, !isTooMuch else { return false }
    if allFolders { return true }
    return selectedAccounts.allSatisfy { account in
      folders(in: account).contains { selectedFolders.contains($0.id) }
    }
  }

  func folders(in account: String) -> [ConnectionChoice] {
    folders.filter { $0.kind == "folder:\(account)" }
  }

  func unavailable(in account: String) -> [String] {
    let rows = unavailableFolders.filter {
      $0.kind == "folder:\(account)" || $0.kind == "ambiguous_folder:\(account)"
    }
    return Set(rows.map(\.title)).sorted()
  }

  var needsCheck: Bool {
    isPartial || !unavailableAccounts.isEmpty
      || selectedAccounts.contains { !unavailable(in: $0).isEmpty }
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

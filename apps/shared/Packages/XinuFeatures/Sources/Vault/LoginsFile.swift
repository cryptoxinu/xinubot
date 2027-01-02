import Foundation
import XinuProtocol
import XinuSync

/// The export file of another password manager (L84a, rules 8 to 15). It is read once and in memory only: nothing of it is
/// written, sent or logged here. What the owner leaves ticked goes into the vault, row by row.
enum LoginsFile {
  /// On since 2027-01-01 by the owner's decision. Still owed: on a real iPhone and a real Mac an export of made-up entries
  /// comes in whole, 1,000 rows of it in less than a minute, "Delete the file" leaves none behind, and no store of the app
  /// holds one of the values.
  static let isOn = true

  enum Refusal: Error, Equatable {
    /// An export of the app Passwords, which nobody reads here (R-194).
    case fromPasswords
    /// The other app has locked the export with a password.
    case locked
    case unknown
    case empty
  }

  /// `leftOut`: what no item of the vault can hold, like a passkey or an attached file.
  struct Contents: Equatable, Sendable {
    let items: [BroughtItem]
    let leftOut: Int
  }

  @concurrent nonisolated static func read(at url: URL) async throws -> Contents {
    try read(try PickedFile(at: url).data)
  }

  static func read(_ data: Data) throws -> Contents {
    let rows = try rows(data)
    let items = rows.enumerated().compactMap { $1.item($0) }
    let lost = rows.reduce(0) { $0 + ($1.item(0) == nil ? max(1, $1.leftOut) : $1.leftOut) }
    guard !items.isEmpty else { throw Refusal.empty }
    return Contents(items: items, leftOut: lost)
  }

  private static func rows(_ data: Data) throws -> [FoundRow] {
    if data.starts(with: [0x50, 0x4B, 3, 4]) {
      guard let tree = Tree(try Archive.file("export.data", in: data)) else {
        throw Refusal.unknown
      }
      return try OnePasswordFile.rows(tree)
    }
    guard let text = text(data) else { throw Refusal.unknown }
    if text.first(where: { !$0.isWhitespace }) == "{" {
      guard let tree = Tree(Data(text.utf8)) else { throw Refusal.unknown }
      return try BitwardenFile.rows(tree)
    }
    return try LoginsTable.rows(text)
  }

  /// A guess at the letters would change a password without a word, so what is neither of these is not read.
  private static func text(_ data: Data) -> String? {
    if data.starts(with: [0xEF, 0xBB, 0xBF]) {
      return String(data: data.dropFirst(3), encoding: .utf8)
    }
    if data.starts(with: [0xFF, 0xFE]) || data.starts(with: [0xFE, 0xFF]) {
      return String(data: data, encoding: .utf16)
    }
    return String(data: data, encoding: .utf8)
  }

  /// Whether it is gone. The system lets go only of a file that the owner has picked, where it may be changed at all.
  @concurrent nonisolated static func delete(_ url: URL) async -> Bool {
    let isOpen = url.startAccessingSecurityScopedResource()
    defer { if isOpen { url.stopAccessingSecurityScopedResource() } }
    var isGone = false
    NSFileCoordinator().coordinate(writingItemAt: url, options: .forDeleting, error: nil) { its in
      isGone = (try? FileManager.default.removeItem(at: its)) != nil
    }
    return isGone
  }

  static func words(_ error: any Error) -> String {
    switch error {
    case Refusal.fromPasswords:
      BringOver.isOn
        ? "This is an export of the app Passwords, which Xinu Bot does not read. Choose the logins in Passwords instead, then Export Data to Another App."
        : "This is an export of the app Passwords, which Xinu Bot does not read. Choose Login below instead: your device fills it in from Passwords."
    case Refusal.locked:
      "This export is locked with a password. Export it once more without one, and delete it after this."
    case Refusal.empty: "There was nothing in this file that the vault can keep."
    case Refusal.unknown:
      "Xinu Bot does not know this kind of file. It reads .1pux of 1Password, .json of Bitwarden, and .csv with a line of names at its top, as Chrome, Firefox, LastPass, Dashlane, NordPass, Proton Pass and KeePass write it."
    case WorkspaceError.tooLarge: "This file is too large to be a list of logins."
    default: "This file could not be opened."
    }
  }
}

/// One entry of the other app, before it is an item of the vault.
struct FoundRow: Equatable {
  var title = ""
  var sites: [String] = []
  var user = ""
  var password = ""
  var seed = ""
  var number = ""
  var expiry = ""
  var code = ""
  var pin = ""
  /// All that the vault has no field for. It goes along as a note, so that nothing is lost with the file.
  var more: [String] = []
  var leftOut = 0

  mutating func add(_ name: String, _ value: String) {
    guard !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    more.append(name.isEmpty ? value : "\(name): \(value)")
  }

  /// Nil: there is nothing in it to keep.
  func item(_ id: Int) -> BroughtItem? {
    let note = more.isEmpty ? nil : more.joined(separator: "\n")
    let site = sites.lazy.compactMap(Self.origin).first
    if !number.isEmpty {
      return BroughtItem(
        id: id, kind: .card, title: title, site: nil,
        values: [("number", number), ("expiry", expiry), ("code", code), ("pin", pin)], note: note)
    }
    if !password.isEmpty || !seed.isEmpty {
      return BroughtItem(
        id: id, kind: .login, title: title, site: site,
        values: [("user", user), ("password", password), ("seed", seed)], note: note)
    }
    let codes = [("Code", code), ("PIN", pin)].filter { !$0.1.isEmpty }
    guard note != nil || !codes.isEmpty else { return nil }
    let lines = (user.isEmpty ? [] : [("User", user)]) + codes
    let text = lines.map { "\($0.0): \($0.1)" } + more
    return BroughtItem(
      id: id, kind: .note, title: title, site: nil,
      values: [("text", text.joined(separator: "\n"))], note: nil)
  }

  /// Many old entries say `http://` of a site that has long been protected. The vault fills only over a protected way, so
  /// the same name with https is its place.
  private static func origin(_ site: String) -> String? {
    if let its = VaultWords.origin(site) { return its }
    let old = "http://"
    guard site.lowercased().hasPrefix(old) else { return nil }
    return VaultWords.origin("https://" + site.dropFirst(old.count))
  }
}

/// A list with commas: its first line says what stands where. Each manager has its own names for the same things.
enum LoginsTable {
  private static let passwords = ["title", "url", "username", "password", "notes", "otpauth"]
  private static let title: Set = ["title", "name", "account"]
  private static let site: Set = ["url", "loginuri", "website", "loginurl", "uri"]
  private static let user: Set = [
    "username", "loginusername", "login", "loginname", "user", "email",
  ]
  private static let password: Set = ["password", "loginpassword", "pwd"]
  private static let seed: Set = ["totp", "logintotp", "otpauth", "otpsecret", "otpurl", "otp"]
  private static let note: Set = ["note", "notes", "extra", "comments"]
  /// How the other app sorts its entries, and when it wrote them.
  private static let order: Set = [
    "folder", "grouping", "group", "fav", "favorite", "type", "reprompt", "collections", "category",
    "tags", "archived", "icon", "lastmodified", "created", "createtime", "modifytime", "vault",
    "httprealm", "formactionorigin", "guid", "timecreated", "timelastused", "timepasswordchanged",
    "matchurl",
  ]

  static func rows(_ text: String) throws -> [FoundRow] {
    let bytes = Array(text.utf8)
    let top = bytes.prefix { $0 != 0x0A && $0 != 0x0D }
    let signs: [UInt8] = [0x2C, 0x3B, 0x09]
    let sign = signs.max { a, b in
      top.count { $0 == a } < top.count { $0 == b }
    }
    let lines = try cells(bytes, by: sign ?? 0x2C)
    guard let first = lines.first else { throw LoginsFile.Refusal.unknown }
    let names = first.map { $0.lowercased().filter { $0.isLetter || $0.isNumber } }
    if names == passwords { throw LoginsFile.Refusal.fromPasswords }
    guard names.contains(where: password.contains),
      names.contains(where: { title.contains($0) || site.contains($0) })
    else { throw LoginsFile.Refusal.unknown }
    return lines.dropFirst().map { row($0, names: names, said: first) }
  }

  private static func row(_ cells: [String], names: [String], said: [String]) -> FoundRow {
    var row = FoundRow()
    for (at, value) in cells.enumerated() where at < names.count && !value.isEmpty {
      let name = names[at]
      switch name {
      case _ where title.contains(name) && row.title.isEmpty: row.title = value
      // Several addresses can stand in one cell. What stands before a comma is enough to know the place.
      case _ where site.contains(name):
        // This is how LastPass writes that it is a note.
        if value != "http://sn" {
          row.sites += value.split(separator: ",").map(String.init)
        }
      case _ where user.contains(name) && row.user.isEmpty: row.user = value
      case _ where password.contains(name) && row.password.isEmpty: row.password = value
      case _ where seed.contains(name) && row.seed.isEmpty: row.seed = value
      case _ where note.contains(name): row.add("", value)
      case "cardnumber": row.number = value
      case "cvc", "cvv": row.code = value
      case "expirydate": row.expiry = value
      case _ where order.contains(name) || value == row.user: break
      default: row.add(said[at], value)
      }
    }
    return row
  }

  /// RFC 4180: a cell in quotes can hold the sign, a new line, and a quote that is written twice.
  static func cells(_ bytes: [UInt8], by sign: UInt8) throws -> [[String]] {
    let quote: UInt8 = 0x22
    var (lines, line, cell): ([[String]], [String], [UInt8]) = ([], [], [])
    var (at, isQuoted) = (0, false)
    func endCell() {
      line.append(String(decoding: cell, as: UTF8.self))
      cell.removeAll(keepingCapacity: true)
    }
    func endLine() {
      endCell()
      if line != [""] { lines.append(line) }
      line = []
    }
    while at < bytes.count {
      let (byte, next) = (bytes[at], at + 1 < bytes.count ? bytes[at + 1] : 0)
      switch byte {
      case quote where isQuoted && next == quote:
        cell.append(quote)
        at += 1
      case quote where isQuoted: isQuoted = false
      case _ where isQuoted: cell.append(byte)
      case quote where cell.isEmpty: isQuoted = true
      case sign: endCell()
      case 0x0D where next == 0x0A: break
      case 0x0A, 0x0D: endLine()
      default: cell.append(byte)
      }
      at += 1
    }
    // The rest of a list that was cut off would be one long password.
    if isQuoted { throw LoginsFile.Refusal.unknown }
    if !cell.isEmpty || !line.isEmpty { endLine() }
    return lines
  }
}

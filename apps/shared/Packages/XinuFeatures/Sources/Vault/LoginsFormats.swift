import Compression
import Foundation
import XinuProtocol

/// A document of another app. What is missing in it reads as empty.
struct Tree {
  private let its: JSONValue?

  private init(its: JSONValue?) { self.its = its }

  init?(_ data: Data) {
    guard let value = try? JSONDecoder().decode(JSONValue.self, from: data) else { return nil }
    its = value
  }

  subscript(_ name: String) -> Tree {
    if case .object(let fields) = its { Tree(its: fields[name]) } else { Tree(its: nil) }
  }
  var isThere: Bool { its != nil && its != .null }
  var isTrue: Bool { its == .bool(true) }
  var list: [Tree] {
    if case .array(let all) = its { all.map { Tree(its: $0) } } else { [] }
  }
  var fields: [(name: String, value: Tree)] {
    guard case .object(let fields) = its else { return [] }
    return fields.sorted { $0.key < $1.key }.map { ($0.key, Tree(its: $0.value)) }
  }
  var number: Int? {
    if case .integer(let number) = its { Int(exactly: number) } else { nil }
  }
  /// What it says, whatever it is made of.
  var text: String {
    switch its {
    case .string(let text): text
    case .integer(let number): String(number)
    case .number(let number): String(number)
    case .bool(let yes): yes ? "yes" : "no"
    case .array: list.map(\.text).filter { !$0.isEmpty }.joined(separator: ", ")
    case .object: fields.map(\.value.text).filter { !$0.isEmpty }.joined(separator: ", ")
    case .null, nil: ""
    }
  }
}

/// The JSON of Bitwarden, as its help page "Import from a custom file" describes it.
enum BitwardenFile {
  static func rows(_ file: Tree) throws -> [FoundRow] {
    if file["encrypted"].isTrue { throw LoginsFile.Refusal.locked }
    guard file["items"].isThere else { throw LoginsFile.Refusal.unknown }
    return file["items"].list.map(row)
  }

  private static func row(_ item: Tree) -> FoundRow {
    var row = FoundRow()
    row.title = item["name"].text
    row.add("", item["notes"].text)
    let login = item["login"]
    row.sites = login["uris"].list.map(\.["uri"].text)
    (row.user, row.password) = (login["username"].text, login["password"].text)
    row.seed = login["totp"].text
    if !login["fido2Credentials"].list.isEmpty { row.leftOut += 1 }
    let card = item["card"]
    (row.number, row.code) = (card["number"].text, card["code"].text)
    row.expiry = expiry(month: card["expMonth"].text, year: card["expYear"].text)
    row.add("Name on the card", card["cardholderName"].text)
    for part in [item["identity"], item["sshKey"]] {
      for (name, value) in part.fields { row.add(spaced(name), value.text) }
    }
    for field in item["fields"].list { row.add(field["name"].text, field["value"].text) }
    return row
  }

  static func expiry(month: String, year: String) -> String {
    guard let month = Int(month), (1...12).contains(month), year.count >= 2 else { return "" }
    return (month < 10 ? "0" : "") + "\(month)/\(year.suffix(2))"
  }

  /// "passportNumber" as "Passport number".
  private static func spaced(_ name: String) -> String {
    let words = name.reduce(into: "") { $0 += $1.isUppercase ? " \($1.lowercased())" : "\($1)" }
    return words.prefix(1).uppercased() + words.dropFirst()
  }
}

/// The `export.data` in a .1pux, as 1Password's page "About the 1Password Unencrypted Export format" describes it.
enum OnePasswordFile {
  static func rows(_ file: Tree) throws -> [FoundRow] {
    guard file["accounts"].isThere else { throw LoginsFile.Refusal.unknown }
    return file["accounts"].list.flatMap(\.["vaults"].list).flatMap(\.["items"].list).map(row)
  }

  private static func row(_ item: Tree) -> FoundRow {
    let (about, details) = (item["overview"], item["details"])
    var row = FoundRow()
    row.title = about["title"].text
    row.sites = [about["url"].text] + about["urls"].list.map(\.["url"].text)
    row.password = details["password"].text
    row.add("", details["notesPlain"].text)
    for field in details["loginFields"].list {
      let value = field["value"].text
      switch field["designation"].text {
      case "username": row.user = value
      case "password": row.password = value
      default:
        // The boxes and buttons of a page say nothing.
        let isTyped = ["T", "E", "P", "N", "A", "TEL"].contains(field["fieldType"].text)
        if isTyped { row.add(field["name"].text, value) }
      }
    }
    for field in details["sections"].list.flatMap(\.["fields"].list) { take(field, &row) }
    if details["passkey"].isThere { row.leftOut += 1 }
    if details["documentAttributes"].isThere || item["file"].isThere { row.leftOut += 1 }
    return row
  }

  private static func take(_ field: Tree, _ row: inout FoundRow) {
    guard let (kind, value) = field["value"].fields.first else { return }
    let isOfCard =
      !row.number.isEmpty || ["ccnum", "cvv", "expiry", "pin"].contains(field["id"].text)
    switch kind {
    case "totp" where row.seed.isEmpty: row.seed = value.text
    case "creditCardNumber" where row.number.isEmpty: row.number = value.text
    case "concealed" where isOfCard && field["id"].text == "cvv": row.code = value.text
    case "concealed" where isOfCard && field["id"].text == "pin": row.pin = value.text
    case "monthYear":
      let (year, month) = (value.number ?? 0).quotientAndRemainder(dividingBy: 100)
      let said = BitwardenFile.expiry(month: String(month), year: String(year))
      if isOfCard, field["id"].text == "expiry" {
        row.expiry = said
      } else {
        row.add(field["title"].text, said)
      }
    case "date":
      guard let seconds = value.number else { return }
      let day = Date(timeIntervalSince1970: TimeInterval(seconds))
      row.add(field["title"].text, day.formatted(.iso8601.year().month().day()))
    case "sshKey": row.add(field["title"].text, value["privateKey"].text)
    case "file": row.leftOut += 1
    default: row.add(field["title"].text, value.text)
    }
  }
}

/// Takes one file out of a zip archive that lies in memory.
enum Archive {
  /// Far above what any list of logins needs. An archive that says more is not unpacked.
  private static let most = 128_000_000

  static func file(_ name: String, in zip: Data) throws -> Data {
    guard
      let end = zip.range(
        of: Data([0x50, 0x4B, 5, 6]), options: .backwards,
        in: max(0, zip.count - 65_557)..<zip.count)?.lowerBound,
      number(zip, end + 20, 2) != nil, var at = number(zip, end + 16, 4)
    else { throw LoginsFile.Refusal.unknown }
    while number(zip, at, 4) == 0x0201_4B50, let length = number(zip, at + 28, 2),
      let more = number(zip, at + 30, 2), let note = number(zip, at + 32, 2)
    {
      if zip.bytes(at + 46, length).map({ String(decoding: $0, as: UTF8.self) }) == name {
        return try unpacked(zip, at)
      }
      at += 46 + length + more + note
    }
    throw LoginsFile.Refusal.unknown
  }

  private static func unpacked(_ zip: Data, _ at: Int) throws -> Data {
    guard let way = number(zip, at + 10, 2), let packed = number(zip, at + 20, 4),
      let size = number(zip, at + 24, 4), let head = number(zip, at + 42, 4),
      let name = number(zip, head + 26, 2), let more = number(zip, head + 28, 2),
      let its = zip.bytes(head + 30 + name + more, packed)
    else { throw LoginsFile.Refusal.unknown }
    guard size <= most else { throw LoginsFile.Refusal.unknown }
    if way == 0 { return its }
    guard way == 8, !its.isEmpty else { throw LoginsFile.Refusal.unknown }
    // One byte more than it says, to see that it is not longer.
    let open = [UInt8](unsafeUninitializedCapacity: size + 1) { to, count in
      count = its.withUnsafeBytes { from in
        guard let from = from.bindMemory(to: UInt8.self).baseAddress, let to = to.baseAddress else {
          return 0
        }
        return compression_decode_buffer(to, size + 1, from, its.count, nil, COMPRESSION_ZLIB)
      }
    }
    guard open.count == size else { throw LoginsFile.Refusal.unknown }
    return Data(open)
  }

  private static func number(_ zip: Data, _ at: Int, _ count: Int) -> Int? {
    zip.bytes(at, count)?.reversed().reduce(0) { $0 << 8 | Int($1) }
  }
}

extension Data {
  /// Nil where they are not all there.
  fileprivate func bytes(_ at: Int, _ count: Int) -> Data? {
    guard at >= 0, count >= 0, at <= self.count, count <= self.count - at else { return nil }
    return Data(self[(startIndex + at)..<(startIndex + at + count)])
  }
}

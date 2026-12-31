import Foundation
import HelperCore
import XinuProtocol

/// `restore/journal.json`: this app writes the first one and starts the daemon, which carries it through (rule 23). While
/// the daemon is down this app reads from it why.
public struct RestoreJournal: Codable, Sendable, Equatable {
  var v = 1
  var kind = "restore"
  let set: String
  let minEpoch: Int
  let startedAt: Int
  var step = "begun"
  var error: String?
  /// The version that made the backup, when it is newer than the one here.
  var newer: String?
  /// The owner's word: go on without these files.
  var without: [String]?
  /// The set lies checked in the folder of this session, and not at the place of the backups (R-725).
  var session: String?
  /// The daemon notes the id by which the list of installations knows this one.
  var former: String?

  /// Nothing is in its place yet, so another set can be taken.
  var isBeforePlacing: Bool { ["begun", "fetched", "verified"].contains(step) }
  /// Why it has stopped, if it has.
  var trouble: String? { error.map { RestoreTrouble.sentence($0, newer: newer) } }
  /// The way back of an update has the same journal and no disk.
  var isRestore: Bool { kind == "restore" }
}

/// The files of a restore in the data folder.
public struct RestoreFiles: Sendable {
  let data: URL
  public init(data: URL) { self.data = data }
  private var folder: URL { data.appending(path: "restore") }

  /// What a look at the journal gives. One that cannot be read is never taken for none.
  public enum Look: Sendable, Equatable {
    case none
    case underWay(RestoreJournal)
    case damaged
    /// The same in the way back of an update.
    case damagedWayBack

    /// Not once the daemon has served from the backup: from then on there is something here that no backup has.
    var mayBeGivenUp: Bool {
      switch self {
      case .none, .damagedWayBack: false
      case .damaged: true
      case .underWay(let journal): journal.isRestore && !journal.isPlacedAndServing
      }
    }
    /// The way back of an update. Its owner may be far from this Mac, so what fails in it is tried again by itself (R-542).
    var isOfUpdate: Bool {
      switch self {
      case .none, .damaged: false
      case .damagedWayBack: true
      case .underWay(let journal): !journal.isRestore
      }
    }
  }

  public func look() -> Look {
    let file = folder.appending(path: "journal.json")
    let bytes: Data
    do {
      bytes = try Data(contentsOf: file)
    } catch CocoaError.fileReadNoSuchFile {
      return .none
    } catch { return unreadable }
    guard let journal = try? JSONDecoder().decode(RestoreJournal.self, from: bytes) else {
      return unreadable
    }
    return .underWay(journal)
  }

  /// The notes of an update that goes back say whose journal it was.
  private var unreadable: Look {
    let back = data.appending(path: "update/back.json").path(percentEncoded: false)
    return FileManager.default.fileExists(atPath: back) ? .damagedWayBack : .damaged
  }

  /// Why the daemon was stopped in the middle of a restore. It is then not started again by itself.
  public func reasonToStay() -> String? {
    let look = look()
    if look.isOfUpdate { return nil }
    return switch look {
    case .none, .damagedWayBack: nil
    case .damaged: RestoreTrouble.sentence("journal_damaged")
    case .underWay(let journal): journal.trouble
    }
  }
  public var isUnderWay: Bool { look() != .none }
  /// No version of Xinu Bot is judged or changed meanwhile.
  public var holdsBuild: Bool {
    let look = look()
    return look != .none && !look.isOfUpdate
  }

  /// The files that the backup cannot give back, in the words that the owner knows them by.
  func lost() -> [LostFile] {
    let file = folder.appending(path: "staging/lost.json")
    return (try? JSONDecoder().decode([LostFile].self, from: Data(contentsOf: file))) ?? []
  }

  /// Where a copy that came back lies, whole and checked, as `sessionAt` of the daemon has it. Nil: no session has this name.
  func copy(of session: String) -> URL? {
    guard session.wholeMatch(of: /[0-9a-f]{16}/) != nil else { return nil }
    return folder.appending(path: "incoming").appending(path: session).appending(path: "copy")
  }

  func write(_ journal: RestoreJournal) throws { try write(journal, "journal.json") }
  /// Why the copy of the owner is not in place (R-725). The daemon that starts next reads it, and tells them.
  func leaveWord(_ why: String) throws { try write(GivenUp(error: why), "given-up.json") }
  private struct GivenUp: Encodable {
    var v = 1
    let error: String
  }
  private func write(_ value: some Encodable, _ name: String) throws {
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    try Files.write(JSONEncoder().encode(value), to: folder.appending(path: name))
  }
}

/// A picture or a file that was sent in a chat, and that no copy of can be opened.
struct LostFile: Decodable, Sendable, Equatable, Identifiable {
  let sha256: String
  let kind: String
  let at: Int
  let talk: String?
  let name: String?
  /// The disk would not give it just now. It may well be whole.
  var unread: Bool?
  var id: String { sha256 }

  var title: String { name ?? (kind == "picture" ? "A picture" : "A file") }
  var line: String {
    let day = Date(timeIntervalSince1970: Double(at) / 1000)
      .formatted(date: .abbreviated, time: .omitted)
    return talk.map { "\($0) · \(day)" } ?? day
  }
}

enum RestoreTrouble {
  /// It waits for a word on files that are damaged, or that the disk does not give just now.
  static let ofFiles: Set = ["files_lost", "files_unread"]

  static func sentence(_ reason: String, newer: String? = nil) -> String {
    switch reason {
    case "destination_missing": "The disk with the backup is not connected."
    case "destination_unreadable":
      "The disk with the backup cannot be read right now. Connect it again, or look for a question of macOS on this screen."
    case "destination_silent":
      "The disk with the backup does not answer. macOS may be asking for permission on this Mac's screen."
    case "destination_full", "disk_low": "This Mac has too little room for the backup."
    case "schema_newer", "format_newer":
      newer.map {
        "This backup is from version \($0) of Xinu Bot, and this Mac has an older one. Update Xinu Host first."
      } ?? "This backup is from a newer Xinu Bot. Update Xinu Host first."
    case "other_key", "wrong_key", "key_damaged": "This backup is under another key."
    case "data_present": "This Mac already holds an Xinu Bot."
    case "journal_damaged": "The notes of this restore cannot be read, so nothing was started."
    case "host_locked": "This Mac has to be unlocked first."
    case "blob_missing", "copy_damaged", "not_as_written", "set_damaged", "file_missing":
      "This backup is damaged."
    case "files_lost": "Some files in this backup are damaged."
    case "files_unread": "Some files in this backup cannot be read right now."
    case "no_backup", "no_snapshot", "not_found": "This backup is not there any more."
    default: "The restore stopped (\(reason.replacing("_", with: " ")))."
    }
  }
  /// Another set may do where this one does not.
  static func isOfTheSet(_ reason: String) -> Bool {
    ![
      "destination_missing", "destination_silent", "destination_full", "disk_low", "data_present",
      "host_locked", "journal_damaged", "key_damaged",
    ].contains(reason)
  }
}

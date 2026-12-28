import Foundation
import XinuProtocol

/// Why Notes did not say what it was asked.
enum NotesFault: Error, Equatable {
  /// macOS does not let this app into Notes.
  case refused
  /// macOS has a question to the owner about it.
  case waiting
  case closed
  /// There is no such account, folder or note.
  case gone
  case failed

  var reason: NotesAnswer.Reason {
    switch self {
    case .refused: .refused
    case .waiting: .waiting
    case .closed: .closed
    case .gone: .gone
    case .failed: .failed
    }
  }
}

/// What a list tells of a note. Its text is not among it.
struct NoteLine: Equatable, Sendable {
  var id: String
  var title: String
  var changed: Date
  var created: Date?
  var isLocked = false
  var isShared = false
}

/// What Notes can be asked. Nothing here changes a note.
protocol NotesSource: Sendable {
  func accounts() throws -> [NotesAccount]
  /// Every folder of the account, also one within another, and "Recently Deleted" among them.
  func folders(of account: String) throws -> [NotesFolder]
  func lines(in folder: String) throws -> [NoteLine]
  /// The notes of the folder that are not locked and hold these words, each with its text, by id.
  func texts(holding words: String, in folder: String) throws -> [String: String]
  func line(of note: String) throws -> (line: NoteLine, folder: String)
  /// Never asked of a locked note.
  func text(of note: String) throws -> String
}

/// Answers one question of the daemon: only from the accounts and folders that it names, a locked note by its title alone,
/// and nothing that was thrown away (R-640).
struct NotesDesk {
  /// What the daemon takes (07-contracts, `NotesAnswer`).
  enum Most {
    static let accounts = 20
    static let folders = 500
    static let notes = 50
    static let id = 512
    static let name = 500
    static let excerpt = 500
    static let text = 100_000
  }

  let source: any NotesSource

  func answer(_ asked: NotesAsked) throws -> NotesAnswer {
    // Only a look for consent can discover accounts without a selection.
    if asked.what != .look {
      guard let selected = asked.accounts, !selected.isEmpty,
        selected.allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
      else { throw NotesFault.failed }
    }
    let accounts = try source.accounts().filter { asked.accounts?.contains($0.id) ?? true }
    let folders = try accounts.prefix(Most.accounts).flatMap { account in
      try source.folders(of: account.id).filter { !DeletedNotes.isName($0.name) }
    }.filter { asked.folders?.contains($0.id) ?? true }
    switch asked.what {
    case .look: return look(asked, accounts, folders)
    case .find: return try find(asked, folders)
    case .get: return try get(asked, folders)
    case .unknown: throw NotesFault.failed
    }
  }

  private func look(
    _ asked: NotesAsked, _ accounts: [NotesAccount], _ folders: [NotesFolder]
  ) -> NotesAnswer {
    // At the account limit the daemon needs an explicit end to distinguish older, truncated lists.
    let overflow = accounts.count > Most.accounts || folders.count > Most.folders
    return NotesAnswer(
      askId: asked.askId,
      accounts: accounts.prefix(Most.accounts).map {
        NotesAccount(id: $0.id, name: $0.name.cut(to: Most.name))
      },
      folders: folders.prefix(Most.folders).map {
        NotesFolder(
          id: $0.id, name: $0.name.cut(to: Most.name), account: $0.account, shared: $0.shared)
      },
      more: overflow ? true : (accounts.count == Most.accounts ? false : nil))
  }

  private struct Hit {
    let line: NoteLine
    let folder: NotesFolder
    var text: String?
  }

  private func find(_ asked: NotesAsked, _ open: [NotesFolder]) throws -> NotesAnswer {
    let words = asked.text.flatMap { $0.isEmpty ? nil : $0 }
    let folders = asked.within.map { wanted in open.filter { $0.isCalled(wanted) } } ?? open
    if folders.isEmpty, asked.within != nil { throw NotesFault.gone }
    var hits: [String: Hit] = [:]
    for folder in folders {
      do {
        for hit in try found(words, in: folder, asked) { hits[hit.line.id] = hit }
      } catch NotesFault.gone {
        // It was deleted since the folders were listed.
        continue
      }
    }
    let newest = hits.values.sorted {
      ($0.line.changed, $0.line.id) > ($1.line.changed, $1.line.id)
    }
    let most = min(asked.limit ?? Most.notes, Most.notes)
    return NotesAnswer(
      askId: asked.askId,
      notes: newest.prefix(most).map { hit in
        shown(hit.line, in: hit.folder, excerpt: words.flatMap { hit.text?.excerpt(around: $0) })
      },
      more: newest.count > most ? true : nil)
  }

  private func found(_ words: String?, in folder: NotesFolder, _ asked: NotesAsked) throws -> [Hit]
  {
    let lines = try source.lines(in: folder.id).filter { line in
      line.id.utf16.count <= Most.id
        && line.changed.millis >= asked.since ?? .min && line.changed.millis <= asked.until ?? .max
    }
    guard let words, !lines.isEmpty else { return lines.map { Hit(line: $0, folder: folder) } }
    let texts = try source.texts(holding: words, in: folder.id)
    return lines.compactMap { line in
      let text = line.isLocked ? nil : texts[line.id]
      guard text != nil || line.title.holds(words) else { return nil }
      return Hit(line: line, folder: folder, text: text)
    }
  }

  private func get(_ asked: NotesAsked, _ open: [NotesFolder]) throws -> NotesAnswer {
    guard let id = asked.id else { throw NotesFault.failed }
    guard !open.isEmpty else { throw NotesFault.gone }
    let (line, place) = try source.line(of: id)
    // One that was thrown away still answers by its id, and its folder tells it.
    guard line.id == id, let folder = open.first(where: { $0.id == place }) else {
      throw NotesFault.gone
    }
    let note = shown(line, in: folder)
    if line.isLocked { return NotesAnswer(askId: asked.askId, notes: [note]) }
    let whole = try source.text(of: id)
    let text = whole.cut(to: Most.text)
    return NotesAnswer(
      askId: asked.askId, notes: [note], text: text,
      cut: text.utf16.count < whole.utf16.count ? true : nil)
  }

  private func shown(_ line: NoteLine, in folder: NotesFolder, excerpt: String? = nil) -> FoundNote
  {
    FoundNote(
      id: line.id, title: line.title.cut(to: Most.name), account: folder.account,
      folder: folder.id, folderName: folder.name.cut(to: Most.name), changed: line.changed.millis,
      created: line.created?.millis, locked: line.isLocked ? true : nil,
      shared: line.isShared ? true : nil, excerpt: excerpt)
  }
}

extension NotesFolder {
  fileprivate func isCalled(_ wanted: String) -> Bool {
    id == wanted || name.compare(wanted, options: .caseInsensitive) == .orderedSame
  }
}

extension Date {
  /// Never before 1970: the contract has no such time.
  fileprivate var millis: Millis { Millis(max(0, (timeIntervalSince1970 * 1000).rounded())) }
}

extension String {
  private static let loosely: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]

  fileprivate func holds(_ words: String) -> Bool { range(of: words, options: Self.loosely) != nil }

  /// Whole characters only. Counted as the daemon counts them.
  func cut(to most: Int) -> String {
    guard utf16.count > most else { return self }
    var (end, length) = (startIndex, 0)
    while end < endIndex {
      let next = index(after: end)
      length += self[end..<next].utf16.count
      if length > most { break }
      end = next
    }
    return String(self[..<end])
  }

  /// Some words before and after the first place that has these.
  func excerpt(around words: String) -> String {
    let (before, whole) = (100, 400)
    let place = range(of: words, options: Self.loosely)?.lowerBound ?? startIndex
    let start = index(place, offsetBy: -before, limitedBy: startIndex) ?? startIndex
    let end = index(start, offsetBy: whole, limitedBy: endIndex) ?? endIndex
    let part = self[start..<end].split(whereSeparator: \.isWhitespace).joined(separator: " ")
    let shown = (start > startIndex ? "…" : "") + part + (end < endIndex ? "…" : "")
    return shown.cut(to: NotesDesk.Most.excerpt)
  }
}

/// The folder of what was thrown away. Notes lists it like any other and marks it by nothing but its name, which follows
/// the language of Notes. So a folder of the owner with one of these names is left out too.
enum DeletedNotes {
  static func isName(_ name: String) -> Bool { names.contains(name) }

  /// "Recently Deleted" in every language that Notes has (macOS 27, NotesShared.framework).
  private static let names: Set<String> = [
    "Apagadas", "Baru Dihapus", "Eliminadas", "Eliminades fa poc", "Eliminate",
    "Nedavno izbrisano", "Nedavno obrisano", "Nedávno smazané", "Nedávno vymazané",
    "Nemrég törölt", "Nylig slettet", "Ostatnio usunięte", "Recent verwijderd",
    "Recently Deleted", "Recién eliminado", "Senast raderade", "Slettet for nylig",
    "Son Silinenler", "Suppr. récentes", "Terbaru Dipadam", "Zuletzt gelöscht",
    "Äskettäin poistetut", "Đã xóa gần đây", "Șterse recent", "Πρόσφατες διαγραφές",
    "Недавно видалені", "Недавно удаленные", "נמחקו לאחרונה", "المحذوفة مؤخرًا",
    "हालिया डिलीट किए गए", "ที่ลบล่าสุด", "最近删除", "最近刪除", "最近削除した項目", "최근 삭제된 항목",
  ]
}

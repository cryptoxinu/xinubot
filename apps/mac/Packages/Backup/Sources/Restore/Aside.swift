import Foundation
import HelperCore

/// What was here when a restore began. It is put aside whole by renaming, comes back when the restore is given up, and is
/// deleted only on the owner's word.
public struct Aside: Sendable {
  let data: URL
  let service: HelperService
  let memory: any PlaceMemory
  /// Before each change, for a test of a kill.
  var gate: @Sendable () throws -> Void = {}

  public init(data: URL, service: HelperService, memory: any PlaceMemory) {
    (self.data, self.service, self.memory) = (data, service, memory)
  }

  /// `restore/aside.json`. It is written before the first file moves and goes after the last.
  struct Note: Codable, Equatable {
    enum Step: String, Codable {
      /// Things go aside. When no journal follows, they come back.
      case goes
      /// The restore is under way.
      case lies
      /// It was given up: what it had put in place goes out of the way.
      case leaves
      /// What was here before comes back.
      case returns
    }
    var v = 1
    var step: Step
    /// In `restore/aside/`. Nil: there was nothing here.
    let folder: String?
    let at: Date
    /// Where the backups went.
    let place: BackupPlace?
    /// What the restore had put here goes too. Not when its journal cannot be read: then nobody knows what it is.
    var forgets = true
  }

  /// A folder that still lies there after its restore.
  struct Kept: Sendable, Equatable, Identifiable {
    let name: String
    let at: Date
    /// Of a restore that was given up.
    let isOfRestore: Bool
    var id: String { name }
  }

  /// Of this Mac and not of its Xinu Bot, or worth nothing.
  private static let stays: Set = [
    "restore", "logs", "run", "runtimes", "vm", "previous", "tmp", "backup",
  ]
  private static let report = "report.json"
  private static let database = "xinu.db"

  private var restore: URL { data.appending(path: "restore") }
  private var file: URL { restore.appending(path: "aside.json") }
  private var folders: URL { restore.appending(path: "aside") }
  private var files: RestoreFiles { RestoreFiles(data: data) }

  private func note() throws -> Note? {
    guard try PathFacts(file, .data) != nil else { return nil }
    return try JSONDecoder().decode(Note.self, from: Data(contentsOf: file))
  }
  private func write(_ note: Note) throws {
    try gate()
    try Self.make(restore)
    try Files.write(JSONEncoder().encode(note), to: file)
  }

  // -- Only while no daemon runs

  /// Rule 22. The journal is last: without it nothing is restored, and with it everything before was done.
  func begin(
    _ set: SetName, _ bundle: KeyBundle, _ place: BackupPlace, at now: Date, replaces: Bool
  ) throws {
    try settle()
    guard files.look() == .none else {
      throw HelperFailure(.conflict, "a restore is under way already")
    }
    let folder = DataFolder(url: data)
    let state = folder.state()
    guard state != .used || replaces else { throw DataFolder.inUse }
    do {
      let name = state == .used ? Self.name(now) : nil
      try write(Note(step: .goes, folder: name, at: now, place: memory.load()))
      try gate()
      if state == .unused { try folder.clearUnused() }
      if let name {
        try move(data, to: folders.appending(path: name))
        try moveReport(from: restore, to: folders.appending(path: name))
      }
      let minEpoch = try service.prepareRestore(bundle)
      memory.save(place)
      try gate()
      try files.write(RestoreJournal(set: set.text, minEpoch: minEpoch, startedAt: now.millis))
    } catch {
      try? settle()
      throw error
    }
    // What does not get done here is done before the start.
    try? settle()
  }

  /// The owner's word: back to what was here. `settle` does it.
  func giveUp(at now: Date) throws {
    let look = files.look()
    guard look.mayBeGivenUp else {
      throw HelperFailure(.conflict, "Xinu Bot runs from the backup already")
    }
    // Without a note nothing is known to be here from before, and the place stays as it is.
    var note = try note() ?? Note(step: .leaves, folder: nil, at: now, place: memory.load())
    note.step = .leaves
    note.forgets = look != .damaged
    try write(note)
    try settle()
  }

  /// Ends what was cut in the middle. It runs before each start of the daemon, which must never meet half of anything.
  public func settle() throws {
    guard var note = try note() else { return }
    let isUnderWay = files.look() != .none
    if note.step == .goes {
      note.step = isUnderWay ? .lies : .returns
      try write(note)
    }
    if note.step == .lies {
      try gate()
      if !isUnderWay { try Files.remove(file, .data) }
      return
    }
    let left = folders.appending(path: Self.name(note.at) + Self.ofRestore)
    if note.step == .leaves {
      try move(data, to: left)
      // It speaks of the restore that is given up.
      try gate()
      try Files.remove(restore.appending(path: Self.report), .data)
      note.step = .returns
      try write(note)
    }
    if let name = note.folder {
      let folder = folders.appending(path: name)
      if try PathFacts(folder, .data) != nil {
        try moveReport(from: folder, to: restore)
        try move(folder, to: data)
        try gate()
        try FileManager.default.removeItem(at: folder)
      }
    }
    try service.undoRestore()
    memory.save(note.place)
    // From here on nothing of the restore is left that a daemon would go on with.
    for name in ["journal.json", "found.json"] {
      try gate()
      try Files.remove(restore.appending(path: name), .data)
    }
    let staging = restore.appending(path: "staging")
    try gate()
    if try PathFacts(staging, .data) != nil { try FileManager.default.removeItem(at: staging) }
    try gate()
    if try PathFacts(left, .data) != nil,
      try note.forgets || Files.names(in: left, .data).isEmpty
    {
      try FileManager.default.removeItem(at: left)
    }
    try gate()
    try Files.remove(file, .data)
  }

  /// Before each start of the daemon: why it must not be started, or nil.
  public func reasonNotToStart() -> String? {
    do {
      try settle()
      return nil
    } catch {
      return
        "What was here before the restore is not back in its place. Is the disk of this Mac full?"
    }
  }

  /// Everything of Xinu Bot in a folder, one name after the other. What was moved before is not there any more.
  private func move(_ from: URL, to: URL) throws {
    try Self.make(to)
    for name in try Files.names(in: from, .data) where !Self.stays.contains(name) {
      try gate()
      try Files.rename(from.appending(path: name), to.appending(path: name), .data)
    }
    try Files.flush(folder: to, .data)
    try Files.flush(folder: from, .data)
  }
  /// What the owner has to read of the restore before this one.
  private func moveReport(from: URL, to: URL) throws {
    let old = from.appending(path: Self.report)
    guard try PathFacts(old, .data) != nil else { return }
    try gate()
    try Files.rename(old, to.appending(path: Self.report), .data)
  }
  private static func make(_ folder: URL) throws {
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
  }

  // -- At any time

  /// Something was cut in the middle, and the daemon waits for it.
  var isBetween: Bool {
    do {
      guard let note = try note() else { return false }
      return note.step != .lies
    } catch { return true }
  }

  /// When what is still here whole was put aside, for a restore that is under way.
  var before: Date? {
    guard let note = try? note(), let name = note.folder,
      (try? PathFacts(folders.appending(path: name).appending(path: Self.database), .data)) != nil
    else { return nil }
    return note.at
  }

  /// What the owner may delete, the oldest first.
  func kept() -> [Kept] {
    guard !isBetween else { return [] }
    let own = files.look() == .none ? nil : (try? note())?.folder
    let names = (try? Files.names(in: folders, .data)) ?? []
    return names.filter { $0 != own }.compactMap(Self.read).sorted { $0.name < $1.name }
  }
  func delete(_ kept: Kept) throws {
    guard self.kept().contains(kept) else { return }
    try FileManager.default.removeItem(at: folders.appending(path: kept.name))
  }

  // -- Its name says when

  private static let ofRestore = "-restored"
  private static let style = Date.VerbatimFormatStyle(
    format:
      "\(year: .defaultDigits)-\(month: .twoDigits)-\(day: .twoDigits)T\(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased))\(minute: .twoDigits)\(second: .twoDigits)",
    timeZone: .gmt, calendar: Calendar(identifier: .gregorian))
  private static func name(_ at: Date) -> String { at.formatted(style) }
  private static func read(_ name: String) -> Kept? {
    let isOfRestore = name.hasSuffix(ofRestore)
    let day = isOfRestore ? String(name.dropLast(ofRestore.count)) : name
    guard let at = try? Date(day, strategy: style.parseStrategy) else { return nil }
    return Kept(name: name, at: at, isOfRestore: isOfRestore)
  }
}

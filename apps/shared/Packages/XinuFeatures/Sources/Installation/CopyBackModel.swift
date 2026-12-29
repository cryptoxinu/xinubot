import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSigning
import XinuSync

/// The name of a whole backup, which says when it was made. Of two the one with the higher epoch and the later event is
/// the newer.
struct CopySet: Equatable, Comparable {
  let name: String
  let at: Date
  private let order: [Int]

  init?(_ name: String) {
    guard let found = name.wholeMatch(of: /([0-9]{8}T[0-9]{6}Z)-e([0-9]{1,16})-s([0-9]{1,16})/),
      let epoch = Int(found.2), let last = Int(found.3),
      let at = try? Date(String(found.1), strategy: Self.time)
    else { return nil }
    (self.name, self.at, order) = (name, at, [epoch, last])
  }
  private static let time = Date.ISO8601FormatStyle(
    dateSeparator: .omitted, timeSeparator: .omitted)
  static func < (a: Self, b: Self) -> Bool { a.order.lexicographicallyPrecedes(b.order) }
}

/// The person's own copy goes back to a new bot on the computer of somebody else (R-725): from the folder that they pick,
/// in parts, from where it stopped. The computer says each time what is still missing, so nothing of it is noted here.
@MainActor @Observable
final class CopyBackModel {
  enum Step: Equatable {
    /// The computer has not said yet how it stands.
    case looking
    /// The bot is in use, and a copy comes only to an empty one.
    case used
    case folder
    /// The key of the copy that was found.
    case key(CopySet)
    /// The sheet with the first signature.
    case signing(CopySet)
    case sending(left: Int, of: Int)
    /// Every file is there. `lost`: so many the copy itself lacks.
    case ready(lost: Int)
    case placing
    /// It is in place, and this device is a stranger there.
    case over
  }

  /// What it needs of the computer.
  struct Source {
    let state: @MainActor () async throws -> RestoreStaging
    let hasKey: @MainActor () async throws -> Bool
    let keep: @MainActor (KeyBundle) async throws -> Void
    let bring: @MainActor (String, Range<Int>, Int, URL) async throws -> RestorePart
    let close: @MainActor () async throws -> Void
    /// Shows the sheet. What came of it the computer says.
    let sign: @MainActor (OwnerRestore) async -> Void
    /// The computer has another bot now than the one that this device was paired with.
    let isAnother: @MainActor () -> Bool
  }

  private(set) var step: Step = .looking
  private(set) var problem: String?
  private(set) var isBusy = false
  var typed = ""

  @ObservationIgnored private let source: Source
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private var found: (folder: URL, set: CopySet)?
  /// The folder that the system has opened for this page.
  @ObservationIgnored private var opened: URL?
  /// What follows from the key, until the computer has it.
  @ObservationIgnored private var bundle: KeyBundle? { didSet { knowsKey = bundle != nil } }
  @ObservationIgnored private var hasHanded = false
  /// The one that the owner has signed for, as the computer names it.
  private var signed: (set: String, fingerprint: String)?
  @ObservationIgnored private var work: Task<Void, Never>?

  /// Small enough that a cut costs little, and large enough that nine gigabytes are not a day of questions.
  static let part = 8 * 1024 * 1024
  private static let pause: Duration = .seconds(5)
  /// The line may be gone for so many pauses in a row.
  private static let patience = 120
  /// The computer reads a very large file once more when all of it is there, and puts a whole copy in place.
  private static let longPatience = 720

  init(_ source: Source, clock: any Clock<Duration> = ContinuousClock()) {
    self.source = source
    self.clock = clock
  }

  var isUnderWay: Bool { signed != nil }
  /// Nobody types it twice because the sheet was closed.
  private(set) var knowsKey = false
  var mayGoOn: Bool {
    !isBusy && (knowsKey || RecoveryKey.plain(typed).count >= RecoveryKey.groupCount * 4)
  }

  // MARK: What the computer says

  /// At the start of the page, with each connection and after each signature.
  func look() async {
    guard work == nil, !isBusy, step != .over else { return }
    isBusy = true
    defer { isBusy = false }
    do { try await take(source.state()) } catch is CancellationError {} catch {
      problem = Self.words(error)
    }
  }

  private func take(_ now: RestoreStaging) async throws {
    signed = now.set.flatMap { set in now.fingerprint.map { (set: set, fingerprint: $0) } }
    switch now.state {
    case .none where now.reason == "data_present": step = .used
    case .none:
      // The sheet was closed without a signature, or nothing has begun.
      if let found { step = .key(found.set) } else { step = .folder }
    case .open, .whole:
      if now.state == .whole, now.wanted.isEmpty { return isReady(now) }
      guard let found, found.set.name == now.set else {
        step = .folder
        return
      }
      if let bundle {
        try await source.keep(bundle)
        (self.bundle, hasHanded) = (nil, true)
      } else if !hasHanded, try await asksForKey(now) {
        step = .key(found.set)
        return
      }
      send(from: found.folder)
    case .placing:
      step = .placing
      watch()
    case .unknown: throw Trouble.reason("unknown")
    }
  }
  private func asksForKey(_ now: RestoreStaging) async throws -> Bool {
    if now.reason == "other_key" { return true }
    return try await !source.hasKey()
  }
  private func isReady(_ now: RestoreStaging) {
    problem = now.reason.map(Self.words)
    step = .ready(lost: now.lost)
  }

  // MARK: The folder and the key

  func pick(_ folder: URL) async {
    guard work == nil else { return }
    problem = nil
    leaveFolder()
    if folder.startAccessingSecurityScopedResource() { opened = folder }
    do {
      found = try Self.copy(in: folder, named: signed?.set)
      await look()
    } catch {
      leaveFolder()
      problem = Self.words(error)
    }
  }

  /// The folder that this app made, or the place where it lies. `name`: the one that was signed for.
  static func copy(in folder: URL, named name: String?) throws -> (folder: URL, set: CopySet) {
    let files = FileManager.default
    let inside = folder.appending(path: CopyModel.folder, directoryHint: .isDirectory)
    for root in [inside, folder] {
      let sets = root.appending(path: "sets", directoryHint: .isDirectory)
      let names = (try? files.contentsOfDirectory(atPath: sets.path)) ?? []
      let whole = names.compactMap(CopySet.init).filter {
        files.fileExists(atPath: sets.appending(path: $0.name).appending(path: "manifest.age").path)
      }
      guard let newest = whole.max() else { continue }
      guard let name else { return (root, newest) }
      guard let same = whole.first(where: { $0.name == name }) else {
        throw Trouble.otherCopy(CopySet(name)?.at)
      }
      return (root, same)
    }
    throw Trouble.noCopy
  }

  /// The key is looked at before anything is signed: a wrong one would be known only after everything was sent.
  func goOn() async {
    guard let found, case .key = step, !isBusy else { return }
    problem = nil
    do {
      let made = try bundle ?? RecoveryKey(typed: typed).derive()
      let own = signed?.fingerprint ?? Self.fingerprint(in: found.folder)
      guard own == nil || own == made.fingerprint else {
        bundle = nil
        throw RecoveryKey.Fault.other
      }
      (typed, bundle, hasHanded) = ("", made, false)
      if signed != nil { return await look() }
      step = .signing(found.set)
      await source.sign(word(.open, found.set.name, made.fingerprint))
    } catch { problem = Self.words(error) }
  }
  /// `format.json`, the one file of a copy that is not sealed.
  private static func fingerprint(in folder: URL) -> String? {
    struct Format: Decodable { let fingerprint: String }
    let file = folder.appending(path: "format.json")
    return (try? JSONDecoder().decode(Format.self, from: Data(contentsOf: file)))?.fingerprint
  }
  private func word(
    _ step: OwnerRestore.Step, _ set: String, _ fingerprint: String, without: Int = 0
  ) -> OwnerRestore {
    OwnerRestore(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", step: step, set: set,
      fingerprint: fingerprint, without: without)
  }

  // MARK: The files

  private func send(from folder: URL) {
    guard work == nil else { return }
    problem = nil
    step = .sending(left: 0, of: 0)
    work = Task { [weak self] in
      await self?.sendAll(from: folder)
      self?.work = nil
    }
  }

  private func sendAll(from folder: URL) async {
    var damaged: Set<String> = []
    var misses = 0
    while !Task.isCancelled {
      do {
        let now = try await source.state()
        let here = now.wanted.filter { Self.size(of: $0.name, in: folder) != nil }
        if !here.isEmpty {
          show(now.leftBytes)
          for file in here { try await send(file, from: folder) }
          misses = 0
          continue
        }
        switch now.state {
        case .whole: return isReady(now)
        case .open where now.left > 0: throw Trouble.lacks(now.left)
        case .open: throw Trouble.reason(now.reason ?? "unknown")
        case .placing, .none, .unknown:
          step = .looking
          return
        }
      } catch is CancellationError { return } catch {
        // Once more from its beginning. A second time it is the copy itself.
        if let name = Self.damaged(error), damaged.insert(name).inserted { continue }
        misses += 1
        guard misses < Self.most(error), (try? await clock.sleep(for: Self.pause)) != nil else {
          if !Task.isCancelled { stop(Self.words(error)) }
          return
        }
      }
    }
  }
  private func stop(_ why: String) {
    problem = why
    // The folder stays, and "Go on" looks at the computer again.
    step = .looking
  }

  private func send(_ file: RestoreFile, from folder: URL) async throws {
    guard let size = Self.size(of: file.name, in: folder) else { throw Trouble.lacks(1) }
    var held = file.held
    guard held <= size else { throw Trouble.damaged(file.name) }
    while true {
      try Task.checkCancellation()
      let end = min(held + Self.part, size)
      let answer: RestorePart
      do {
        answer = try await source.bring(file.name, held..<end, size, folder)
      } catch  where Self.reason(error) == "not_as_sent" {
        throw Trouble.damaged(file.name)
      }
      if case .sending(let left, let all) = step, file.mayLack != true, file.size != nil {
        step = .sending(left: max(0, left - (end - held)), of: all)
      }
      if answer.whole { return }
      guard answer.held > held else { throw DaemonError.unreadable }
      held = answer.held
    }
  }
  private func show(_ left: Int) {
    if case .sending(_, let all) = step { step = .sending(left: left, of: max(all, left)) }
  }
  private static func size(of name: String, in folder: URL) -> Int? {
    guard let url = try? Workspace.place(of: name, in: folder).url else { return nil }
    return try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize
  }
  private static func damaged(_ error: any Error) -> String? {
    if case Trouble.damaged(let name) = error { name } else { nil }
  }
  /// How often it is tried again in a row.
  private static func most(_ error: any Error) -> Int {
    switch reason(error) {
    // It still looks at the file before this one.
    case "busy": return longPatience
    // The computer and this page disagree about how far it is. The next look tells.
    case "offset", "other_file": return 5
    default: break
    }
    return switch error {
    case is Trouble, is CocoaError, DaemonError.refused: 1
    default: patience
    }
  }
  private static func reason(_ error: any Error) -> String? {
    guard case DaemonError.refused(let body) = error,
      case .string(let reason)? = body.details?["reason"]
    else { return nil }
    return reason
  }

  // MARK: In its place, or not at all

  func place() async {
    guard case .ready(let lost) = step, let signed, !isBusy else { return }
    problem = nil
    await source.sign(word(.place, signed.set, signed.fingerprint, without: lost))
  }

  private func watch() {
    guard work == nil else { return }
    problem = nil
    work = Task { [weak self] in
      await self?.watchAll()
      self?.work = nil
    }
  }
  private func watchAll() async {
    for _ in 0..<Self.longPatience {
      if source.isAnother() {
        step = .over
        leaveFolder()
        return
      }
      // The computer is away while it works on it.
      if let now = try? await source.state(), now.state != .placing {
        if now.state == .whole { isReady(now) } else { stop(Self.words(now.reason ?? "stopped")) }
        return
      }
      guard (try? await clock.sleep(for: Self.pause)) != nil else { return }
    }
    problem = "It takes longer than an hour. Ask the one who runs the computer how it stands."
  }

  /// The way to the computer is another. A restored bot has a key of its own, and knows this device no more.
  func lineChanged() {
    guard signed != nil, source.isAnother() else { return }
    switch step {
    case .ready, .placing, .looking:
      work?.cancel()
      leaveFolder()
      (problem, step) = (nil, .over)
    default: break
    }
  }

  /// "Not after all".
  func close() async {
    guard step != .placing, step != .over else { return }
    work?.cancel()
    await work?.value
    problem = nil
    do {
      try await source.close()
      (bundle, signed, hasHanded) = (nil, nil, false)
      leaveFolder()
      step = .folder
    } catch { problem = Self.words(error) }
  }

  /// The page is gone. What has come so far stays at the computer.
  func leave() {
    work?.cancel()
    (typed, bundle) = ("", nil)
    leaveFolder()
    if step != .over { step = .looking }
  }
  private func leaveFolder() {
    opened?.stopAccessingSecurityScopedResource()
    (opened, found) = (nil, nil)
  }

  // MARK: Words

  enum Trouble: Error, Equatable {
    case noCopy
    case otherCopy(Date?)
    case lacks(Int)
    case damaged(String)
    case reason(String)
  }

  static func words(_ error: any Error) -> String {
    switch error {
    case Trouble.noCopy:
      "There is no copy in this folder. Pick the one that is called “\(CopyModel.folder)”."
    case Trouble.otherCopy(let at):
      at.map {
        "This folder has another copy. The one that you signed for is from \(Words.moment($0, now: .now))."
      } ?? "This folder has another copy than the one that you signed for."
    case Trouble.lacks(1): "A file of the copy is missing in this folder."
    case Trouble.lacks(let count): "\(count) files of the copy are missing in this folder."
    case Trouble.damaged:
      "A file of the copy is damaged. Take it from another place if you have one."
    case Trouble.reason(let reason): words(reason)
    case RecoveryKey.Fault.length: "The key has 14 groups of four."
    case RecoveryKey.Fault.letters:
      "One of the letters is not right. Compare it with your paper."
    case RecoveryKey.Fault.other: "That is a recovery key, and not the one of this copy."
    case is CocoaError: "A file of the copy could not be read. Is the disk still connected?"
    case DaemonError.refused(let body):
      reason(error).flatMap { sentence($0, body) } ?? Words.problem(error)
    default: Words.problem(error)
    }
  }
  private static func sentence(_ reason: String, _ body: ErrorBody) -> String? {
    if reason == "no_room", case .integer(let needs)? = body.details?["needs"],
      case .integer(let free)? = body.details?["free"]
    {
      let missing = max(needs - free, 1).formatted(.byteCount(style: .file))
      return
        "There is too little room for your copy: \(missing) more are needed. Ask the one who runs the computer."
    }
    return sentences[reason]
  }
  static func words(_ reason: String) -> String {
    sentences[reason]
      ?? "It did not work, and what was there before is back. You can try it again."
  }
  private static let sentences: [String: String] = [
    "not_configured":
      "The one who runs the computer has not given a place for your backups yet. Your copy goes there, so ask them for one.",
    "destination_missing":
      "The place for the backups is not there. Ask the one who runs the computer.",
    "destination_unreadable":
      "The place for the backups cannot be read. Ask the one who runs the computer.",
    "destination_full": "The place for the backups is full. Ask the one who runs the computer.",
    "disk_low": "The computer has too little room for your copy. Ask the one who runs it.",
    "no_room": "The computer has too little room for your copy. Ask the one who runs it.",
    "other_key":
      "The place for the backups holds some under another key. Ask the one who runs the computer to choose an empty folder.",
    "data_present": "You have written to this bot already, and a copy comes only to an empty one.",
    "clock_wrong":
      "The clock of the computer is behind your copy. Ask the one who runs it to set it.",
    "schema_newer":
      "Your copy is from a newer Xinu Bot. Ask the one who runs the computer to update it first.",
    "format_newer":
      "Your copy is from a newer Xinu Bot. Ask the one who runs the computer to update it first.",
    "set_damaged": "Your copy is damaged. What was there before is back.",
    "retiring": "You are leaving this computer, so nothing comes back to it.",
  ]
}

extension CopyBackModel {
  convenience init(_ workspace: Workspace, _ stage: Stage) {
    self.init(
      Source(
        state: { try await workspace.staging() },
        hasKey: { try await workspace.installation().recoveryKey == true },
        keep: { try await workspace.keep(working: $0) },
        bring: { try await workspace.bring($0, $1, of: $2, from: $3) },
        close: { try await workspace.closeStaging() },
        sign: { await stage.perform(.sign(.owner(.restore($0))), card: nil) },
        isAnother: { [.notVerified, .notListed].contains(workspace.link) }))
  }
}

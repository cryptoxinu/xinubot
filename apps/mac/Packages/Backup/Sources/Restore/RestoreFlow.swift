import Foundation
import HelperCore
import Observation
import XinuProtocol

/// The daemon that Xinu Host runs, as far as a restore needs it.
public protocol DaemonControl: Sendable {
  /// False when it lives on. Then nothing here may be touched.
  func stop() async -> Bool
  func start() async
  func daemon() throws -> any DaemonCalling
}

/// What the windows of this package stand on.
public struct BackupParts: Sendable {
  let service: HelperService
  let memory: any PlaceMemory
  let control: any DaemonControl
  let clock: any HostClock
  let data: URL

  public init(
    service: HelperService, memory: any PlaceMemory, control: any DaemonControl,
    clock: any HostClock, data: URL
  ) {
    self.service = service
    self.memory = memory
    self.control = control
    self.clock = clock
    self.data = data
  }
  var files: RestoreFiles { RestoreFiles(data: data) }
}

/// A folder with backups, before anything in it is opened.
struct FoundBackups: Sendable, Equatable {
  let folder: URL
  let fingerprint: String
  /// The newest first.
  let sets: [SetName]

  /// Only names and sizes: no key was typed yet.
  init(in chosen: URL, data: URL) throws {
    let root = try BackupPlace.root(in: chosen)
    guard let format = try BackupFormat(in: root) else {
      throw HelperFailure(.notFound, "this folder holds no backup")
    }
    let files = try FolderPlace(root: root, data: data).list("sets/")
    folder = root
    fingerprint = format.fingerprint
    // One without its manifest is not whole.
    sets = files.filter { $0.name.hasSuffix("/manifest.age") }
      .compactMap { SetName(String($0.name.split(separator: "/")[1])) }.sorted(by: >)
    guard !sets.isEmpty else { throw HelperFailure(.notFound, "this folder holds no whole backup") }
  }
}

/// `format.json`, the one file there that is not sealed.
struct BackupFormat: Decodable, Equatable {
  let v: Int
  let fingerprint: String

  /// Nil when nothing lies there yet.
  init?(in root: URL) throws {
    let bytes: Data
    do {
      bytes = try Data(contentsOf: root.appending(path: "format.json"))
    } catch CocoaError.fileReadNoSuchFile { return nil }
    guard let format = try? JSONDecoder().decode(Self.self, from: bytes) else {
      throw HelperFailure(.toolFailed, "this backup cannot be read")
    }
    guard format.v == 1 else {
      throw HelperFailure(.unsupported, "this backup is from a newer Xinu Bot")
    }
    self = format
  }
}

/// From a folder and the key on paper to a daemon that restores (rule 22), and on from an error in between (rule 23).
@MainActor @Observable
final class RestoreFlow {
  enum Stage: Equatable {
    /// Which backup, and the key for it.
    case choose(FoundBackups)
    case preparing
    /// The daemon works on it, or stopped with a sentence.
    case underWay(stopped: String?, doing: String = "")
    case report(RestoreReport)
    case none
  }

  private(set) var stage = Stage.none
  var fault: String?
  /// The set to take. The newest at first.
  var set: SetName?
  /// The owner says that the old Mac is stopped, erased or lost. No machine can see that.
  var isOldHostGone = false
  /// The key is right, and that question is on the screen.
  private(set) var asksForOldHost = false
  @ObservationIgnored var key: KeyForm
  @ObservationIgnored private let parts: BackupParts

  init(_ parts: BackupParts) {
    self.parts = parts
    key = KeyForm(clock: parts.clock)
  }

  func open(_ chosen: URL) {
    fault = nil
    do {
      let found = try FoundBackups(in: chosen, data: parts.data)
      set = found.sets.first
      stage = .choose(found)
    } catch { fault = sentence(error) }
  }

  func leave() {
    key.clear()
    (isOldHostGone, asksForOldHost) = (false, false)
    if case .choose = stage { stage = .none }
  }

  /// The key first: a wrong one is said before anything else is asked.
  func goOn() {
    guard case .choose(let found) = stage else { return }
    fault = nil
    isOldHostGone = false
    do {
      try key.check(under: found.fingerprint)
      asksForOldHost = true
    } catch { fault = sentence(error) }
  }
  func goBack() { asksForOldHost = false }

  /// Everything that can be known to be wrong is found before the owner signs, and nothing is changed before that.
  func begin() async {
    guard case .choose(let found) = stage, let set, isOldHostGone else { return }
    fault = nil
    defer { asksForOldHost = false }
    let derived: RecoveryKey.Derived
    do {
      derived = try key.take(under: found.fingerprint)
      guard set.at <= parts.clock.now() else {
        throw HelperFailure(.conflict, "the clock of this Mac is wrong: the backup is newer")
      }
    } catch {
      fault = sentence(error)
      return
    }
    stage = .preparing
    do {
      guard try await parts.service.confirmRestore(of: set.at) else {
        stage = .choose(found)
        return
      }
      try await prepare(found, set, derived)
      isOldHostGone = false
      stage = .underWay(stopped: nil)
    } catch {
      fault = sentence(error)
      stage = .choose(found)
    }
  }

  private func prepare(
    _ found: FoundBackups, _ set: SetName, _ derived: RecoveryKey.Derived
  ) async throws {
    guard await parts.control.stop() else {
      throw HelperFailure(.conflict, "Xinu Bot could not be ended")
    }
    do {
      // The journal is last: without it nothing is restored, and with it everything before was done.
      let place = try BackupPlace(found.folder)
      let data = DataFolder(url: parts.data)
      switch data.state() {
      case .empty: break
      case .unused: try data.clearUnused()
      case .used: throw DataFolder.inUse
      }
      let minEpoch = try parts.service.prepareRestore(
        derived.bundle, vaultPoint: derived.vaultPoint)
      parts.memory.save(place)
      try parts.files.write(
        RestoreJournal(set: set.text, minEpoch: minEpoch, startedAt: parts.clock.millis()))
    } catch {
      await parts.control.start()
      throw error
    }
    await parts.control.start()
  }

  // -- After that

  /// What the journal and the daemon say now.
  func look() async {
    switch parts.files.look() {
    case .damaged:
      stage = .underWay(stopped: RestoreTrouble.sentence("journal_damaged"))
      return
    case .underWay(let journal) where !journal.isPlacedAndServing:
      let stopped = journal.error.map(RestoreTrouble.sentence)
      stage = .underWay(stopped: stopped, doing: stopped == nil ? journal.doing : "")
      return
    default: break
    }
    guard let daemon = try? parts.control.daemon(),
      let status: RestoreStatus = try? await daemon.call(.daemonRestoreStatus, Nothing())
    else { return }
    if let report = status.report, report.resumedAt == nil,
      !parts.service.hasAccepted(epoch: report.epoch)
    {
      stage = .report(report)
    } else {
      switch stage {
      case .underWay, .report: stage = .none
      case .choose, .preparing, .none: break
      }
    }
  }

  func tryAgain() async {
    stage = .underWay(stopped: nil)
    await parts.control.start()
  }

  /// The next older one, where the one that was taken does not hold. Nil when that is not what went wrong.
  func olderSet() -> SetName? {
    guard case .underWay(let journal) = parts.files.look(), journal.kind == "restore",
      journal.isBeforePlacing, let error = journal.error, RestoreTrouble.isOfTheSet(error),
      let now = SetName(journal.set), let folder = parts.memory.load()?.folder(),
      let found = try? FoundBackups(in: folder, data: parts.data)
    else { return nil }
    return found.sets.first { $0 < now }
  }

  /// Those that the restore waits for a word about. Empty when it stopped for another reason.
  func lostFiles() -> [LostFile] {
    guard case .underWay(let journal) = parts.files.look(),
      journal.error == RestoreTrouble.filesLost
    else { return [] }
    return parts.files.lost()
  }

  /// The word is for the files that were on the screen. One that is found damaged later is asked for again.
  func goOn(without files: [LostFile]) async {
    guard case .underWay(let shown) = parts.files.look(), !files.isEmpty,
      shown.error == RestoreTrouble.filesLost, let set = SetName(shown.set)
    else { return }
    fault = nil
    do {
      guard try await parts.service.confirmRestore(of: set.at, without: files.count) else { return }
      // The window stays open while the owner signs.
      guard case .underWay(var journal) = parts.files.look(), journal == shown else { return }
      journal.without = Set(files.map(\.sha256)).union(journal.without ?? []).sorted()
      journal.error = nil
      try parts.files.write(journal)
      await tryAgain()
    } catch { fault = sentence(error) }
  }

  func take(older set: SetName) async {
    guard case .underWay(let journal) = parts.files.look(), olderSet() == set else { return }
    fault = nil
    do {
      guard try await parts.service.confirmRestore(of: set.at) else { return }
      guard await parts.control.stop() else {
        throw HelperFailure(.conflict, "Xinu Bot could not be ended")
      }
      try parts.files.write(
        RestoreJournal(
          set: set.text, minEpoch: journal.minEpoch, startedAt: parts.clock.millis()))
      await tryAgain()
    } catch { fault = sentence(error) }
  }

  /// Read by the owner. The system stays paused all the same.
  func accept(_ report: RestoreReport) async {
    fault = nil
    do {
      if try await parts.service.acceptRestore(epoch: report.epoch) { stage = .none }
    } catch { fault = sentence(error) }
  }
}

extension RestoreJournal {
  /// What the daemon does after the step that it has noted.
  var doing: String {
    switch step {
    case "begun": "Reading the backup."
    case "fetched": "Checking it."
    case "verified": "Putting it in place."
    default: "Deleting again what you had deleted."
    }
  }
  /// The daemon serves, and only the first new backup is still owed.
  var isPlacedAndServing: Bool { ["replayed", "claimed"].contains(step) }
}

/// One sentence for the owner.
func sentence(_ error: any Error) -> String {
  switch error {
  case let fault as RecoveryKey.Fault:
    switch fault {
    case .length: "The key has 14 groups of four."
    case .letters: "A letter of the key is wrong."
    case .other: "This is the key of another backup."
    }
  case let failure as HelperFailure:
    failure.message.prefix(1).uppercased() + failure.message.dropFirst() + "."
  default: "That did not work."
  }
}

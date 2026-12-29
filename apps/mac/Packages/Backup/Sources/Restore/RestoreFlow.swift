import CryptoKit
import Foundation
import HelperCore
import Observation
import XinuProtocol

/// The daemon that Xinu Host runs, as far as a restore needs it.
public protocol DaemonControl: Sendable {
  /// Ends the daemon and does this before anything can start it again. False when it lives on: then nothing was done.
  func whileStopped(_ work: @escaping @Sendable () throws -> Void) async throws -> Bool
  func start() async
  func daemon() throws -> any DaemonCalling
  /// Why it does not run and will not by itself. Nil while it runs or is about to.
  func standsStill() async -> String?
}

/// What the windows of this package stand on.
public struct BackupParts: Sendable {
  let service: HelperService
  let memory: any PlaceMemory
  let control: any DaemonControl
  let clock: any HostClock
  let data: URL
  let vault: any VaultOpening
  let disk: DiskLook

  public init(
    service: HelperService, memory: any PlaceMemory, control: any DaemonControl,
    clock: any HostClock, data: URL, vault: any VaultOpening = NoVaultOpening()
  ) {
    self.init(
      service: service, memory: memory, control: control, clock: clock, data: data, vault: vault,
      disk: DiskLook(clock))
  }
  init(
    service: HelperService, memory: any PlaceMemory, control: any DaemonControl,
    clock: any HostClock, data: URL, vault: any VaultOpening, disk: DiskLook
  ) {
    self.service = service
    self.memory = memory
    self.control = control
    self.clock = clock
    self.data = data
    self.vault = vault
    self.disk = disk
  }
  var files: RestoreFiles { RestoreFiles(data: data) }
  var aside: Aside { Aside(data: data, service: service, memory: memory) }

  /// Then the daemon starts, also when it did not work.
  func whileStopped(_ work: @escaping @Sendable () throws -> Void) async throws {
    let result: Result<Bool, any Error>
    do { result = .success(try await control.whileStopped(work)) } catch {
      result = .failure(error)
    }
    if case .success(false) = result {
      throw HelperFailure(.conflict, "Xinu Bot could not be ended")
    }
    await control.start()
    _ = try result.get()
  }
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
    let file = root.appending(path: "format.json")
    guard try PathFacts(file, .place) != nil else { return nil }
    let bytes: Data
    do { bytes = try Data(contentsOf: file) } catch { throw PlaceFault.unreadable }
    // A newer one may have another shape, so its number comes first.
    struct Version: Decodable { let v: Int }
    let version = try? JSONDecoder().decode(Version.self, from: bytes).v
    if let version, version > 1 {
      throw HelperFailure(
        .unsupported, "this backup is from a newer Xinu Bot. Update Xinu Host first")
    }
    guard version == 1, let format = try? JSONDecoder().decode(Self.self, from: bytes) else {
      throw HelperFailure(.toolFailed, "the first file of this backup is damaged")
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
    /// The daemon works on it.
    case underWay(title: String, line: String)
    case stopped(Stop)
    case report(RestoreReport)
    case none
  }

  /// Why it stands still, and what there is to do beside trying again.
  struct Stop: Equatable {
    static let wayBack = "Going back to the version before has stopped"
    var title = "The restore has stopped"
    let line: String
    /// Those that it waits for a word about.
    var files: [LostFile] = []
    /// The next older one, where another backup may do.
    var older: SetName?
    /// Nothing is in its place yet, so it can go on from another folder.
    var mayMove = false
    var mayLeave = false
    /// When what comes back then was put aside. Nil: this Mac starts anew.
    var before: Date?
  }

  private(set) var stage = Stage.none
  var fault: String?
  /// The set to take. The newest at first.
  var set: SetName?
  /// The owner says that no other Mac runs this Xinu Bot. No machine can see that.
  var isOldHostGone = false
  /// The key is right, and that question is on the screen.
  private(set) var asksForOldHost = false
  /// What is on this Mac is in use, and the owner has read that it is put aside.
  private(set) var replaces = false
  /// "Stop Restoring" was chosen, and the page says what that means.
  var asksToLeave = false
  /// A disk is being read.
  private(set) var isReading = false
  @ObservationIgnored var key: KeyForm
  @ObservationIgnored private let parts: BackupParts

  init(_ parts: BackupParts) {
    self.parts = parts
    key = KeyForm(clock: parts.clock)
  }

  /// The owner of what is here sits at this Mac. Otherwise nothing is restored from this window (R-725).
  var isOwnMac: Bool { !parts.service.installation.isHosted }

  func open(_ chosen: URL) async {
    fault = nil
    guard isOwnMac else { return }
    isReading = true
    defer { isReading = false }
    do {
      let data = parts.data
      let found = try await parts.disk.ask { try FoundBackups(in: chosen, data: data) }
      set = found.sets.first
      replaces = (try? parts.service.secrets.backupKey()) != nil || parts.service.knowsDevices
      stage = .choose(found)
    } catch { fault = sentence(error) }
  }

  func leave() {
    key.clear()
    (isOldHostGone, asksForOldHost, asksToLeave) = (false, false, false)
    if case .choose = stage { stage = .none }
  }

  /// The key of these backups is on this Mac, so the paper is not needed.
  func hasKey(for found: FoundBackups) -> Bool { own(found) != nil }
  private func own(_ found: FoundBackups) -> KeyBundle? {
    (try? parts.service.secrets.backupKey()).flatMap {
      $0.fingerprint == found.fingerprint ? $0 : nil
    }
  }

  /// The key first: a wrong one is said before anything else is asked.
  func goOn() {
    guard case .choose(let found) = stage else { return }
    fault = nil
    isOldHostGone = false
    do {
      if own(found) == nil { try key.check(under: found.fingerprint) }
      asksForOldHost = true
    } catch { fault = sentence(error) }
  }
  func goBack() { asksForOldHost = false }

  /// Everything that can be known to be wrong is found before the owner signs, and nothing is changed before that.
  func begin() async {
    guard case .choose(let found) = stage, let set, isOldHostGone else { return }
    fault = nil
    let bundle: KeyBundle
    // Nil where this Mac has the key of these backups: then nobody was asked for the paper.
    var paper: P256.KeyAgreement.PrivateKey?
    do {
      if let own = own(found) {
        bundle = own
      } else {
        let typed = try key.key(under: found.fingerprint)
        (bundle, paper) = (typed.bundle, try typed.paper.vaultKey())
      }
      guard set.at <= parts.clock.now() else {
        throw HelperFailure(.conflict, "the clock of this Mac is wrong: the backup is newer")
      }
    } catch {
      (fault, asksForOldHost) = (sentence(error), false)
      return
    }
    stage = .preparing
    do {
      let place = try await parts.disk.ask { try BackupPlace(found.folder) }
      guard try await parts.service.confirmRestore(of: set.at) else {
        (stage, asksForOldHost) = (.choose(found), false)
        return
      }
      let (aside, now, replaces) = (parts.aside, parts.clock.now(), replaces)
      let (vault, opening) = (parts.vault, paper)
      try await parts.whileStopped {
        try aside.begin(set, bundle, place, at: now, replaces: replaces)
        // Before the daemon starts, which may ask for it at once.
        vault.hold(opening)
      }
      key.clear()
      (isOldHostGone, asksForOldHost) = (false, false)
      stage = Self.working("Reading the backup.")
    } catch let failure as HelperFailure where failure == DataFolder.inUse {
      // Nobody could know it while the daemon ran. The page says now what happens to it.
      (stage, self.replaces, isOldHostGone) = (.choose(found), true, false)
    } catch {
      (fault, stage, asksForOldHost) = (sentence(error), .choose(found), false)
    }
  }

  private static func working(_ doing: String) -> Stage {
    .underWay(
      title: "Bringing Xinu Bot back",
      line: "\(doing) It goes on by itself, also after a restart. Leave the disk connected.")
  }

  // -- After that

  /// What the journal and the daemon say now. No disk but that of the data is asked.
  func look() async {
    let look = parts.files.look()
    if look == .none, !parts.aside.isBetween { return await lookAtReport() }
    if case .underWay(let journal) = look, journal.isPlacedAndServing {
      return await lookAtReport()
    }
    let stillness = await parts.control.standsStill()
    // It went on while the daemon was asked.
    guard parts.files.look() == look else { return }
    if let stop = stop(look, stillness) {
      stage = .stopped(stop)
    } else if case .underWay(let journal) = look {
      stage =
        journal.isRestore
        ? Self.working(journal.doing)
        : .underWay(
          title: "Going back to the version before",
          line: "It goes on by itself, also after a restart.")
    }
  }

  private func stop(_ look: RestoreFiles.Look, _ stillness: String?) -> Stop? {
    switch look {
    case .none:
      return stillness.map { Stop(line: $0) }
    case .damaged:
      return Stop(
        line: RestoreTrouble.sentence("journal_damaged"), mayLeave: isOwnMac,
        before: parts.aside.before
      )
    case .damagedWayBack:
      return Stop(
        title: Stop.wayBack, line: "Its notes cannot be read. Xinu Bot tries again by itself.")
    case .underWay(let journal):
      // Without a reason of its own the daemon was given up, or never came so far.
      guard let line = journal.trouble ?? stillness else { return nil }
      guard journal.isRestore else {
        return Stop(title: Stop.wayBack, line: line)
      }
      var stop = Stop(
        line: line, mayMove: journal.isBeforePlacing && isOwnMac,
        mayLeave: isOwnMac && look.mayBeGivenUp,
        before: parts.aside.before)
      // On the computer of another person nobody sees here what their files are called.
      if let error = journal.error, RestoreTrouble.ofFiles.contains(error), isOwnMac {
        stop.files = parts.files.lost()
      }
      // As it was found last. Another look at the disk follows.
      if case .stopped(let last) = stage, last.line == stop.line { stop.older = last.older }
      return stop
    }
  }

  private func lookAtReport() async {
    guard let daemon = try? parts.control.daemon(),
      let status: RestoreStatus = try? await daemon.call(.daemonRestoreStatus, Nothing())
    else { return }
    // Also when the bots go on already: until it is accepted this Mac refuses every signature.
    if let report = status.report, needsWord(report) {
      stage = .report(report)
    } else {
      switch stage {
      case .underWay, .stopped, .report: stage = .none
      case .choose, .preparing, .none: break
      }
    }
    knowsReport = true
  }
  private func needsWord(_ report: RestoreReport) -> Bool {
    report.isWayBack
      ? parts.service.needsWord(forWayBackTo: report.epoch)
      // On the computer of another person its owner reads it, on their own device.
      : isOwnMac && !parts.service.hasAccepted(epoch: report.epoch)
  }
  /// The daemon has said whether there is something to read.
  @ObservationIgnored private(set) var knowsReport = false

  /// The next older one, where the one that was taken does not hold. It lies on the disk of the backups.
  func lookForOlder() async {
    guard isOwnMac, case .stopped = stage, case .underWay(let journal) = parts.files.look(),
      journal.isRestore, journal.isBeforePlacing,
      let error = journal.error, RestoreTrouble.isOfTheSet(error), let now = SetName(journal.set)
    else { return }
    let (memory, data) = (parts.memory, parts.data)
    let older = try? await parts.disk.glance { () -> SetName? in
      guard let folder = try memory.load()?.folder() else { return nil }
      return try FoundBackups(in: folder, data: data).sets.first { $0 < now }
    }
    guard let older, case .stopped(var stop) = stage, parts.files.look() == .underWay(journal)
    else { return }
    stop.older = older
    stage = .stopped(stop)
  }

  func tryAgain() async {
    fault = nil
    stage = Self.working("")
    await parts.control.start()
  }

  /// The word is for the files that were on the screen. One that is found damaged later is asked for again.
  func goOn(without files: [LostFile]) async {
    guard case .underWay(let shown) = parts.files.look(), !files.isEmpty,
      RestoreTrouble.ofFiles.contains(shown.error ?? ""), let set = SetName(shown.set)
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
    guard case .stopped(let stop) = stage, stop.older == set else { return }
    await take(set, from: nil)
  }

  /// The same backups in another folder, as after the first disk has died. Without the same set the newest there.
  func move(to chosen: URL) async {
    guard case .underWay(let journal) = parts.files.look() else { return }
    fault = nil
    do {
      let data = parts.data
      let (found, place) = try await parts.disk.ask {
        let found = try FoundBackups(in: chosen, data: data)
        return (found, try BackupPlace(found.folder))
      }
      guard own(found) != nil else { throw RecoveryKey.Fault.other }
      let same = found.sets.first { $0.text == journal.set }
      guard let set = same ?? found.sets.first else { return }
      await take(set, from: place)
    } catch { fault = sentence(error) }
  }

  private func take(_ set: SetName, from place: BackupPlace?) async {
    guard case .underWay(let shown) = parts.files.look(), shown.isRestore, shown.isBeforePlacing
    else { return }
    fault = nil
    do {
      guard try await parts.service.confirmRestore(of: set.at) else { return }
      let (files, memory, now) = (parts.files, parts.memory, parts.clock.now())
      try await parts.whileStopped {
        guard files.look() == .underWay(shown) else { return }
        if let place { memory.save(place) }
        try files.write(
          RestoreJournal(set: set.text, minEpoch: shown.minEpoch, startedAt: now.millis))
      }
      stage = Self.working("Reading the backup.")
    } catch { fault = sentence(error) }
  }

  /// Back to what was here before the restore, or to a new start.
  func giveUp() async {
    guard isOwnMac, case .stopped(let stop) = stage, stop.mayLeave else { return }
    fault = nil
    do {
      guard try await parts.service.confirm(.giveUpRestore) else { return }
      let (aside, now) = (parts.aside, parts.clock.now())
      try await parts.whileStopped { try aside.giveUp(at: now) }
      parts.vault.hold(nil)
      (stage, asksToLeave) = (.none, false)
    } catch { fault = sentence(error) }
  }

  /// Read by the owner. The system stays paused all the same, but may go on now (R-564). A daemon that is away just now
  /// hears it with the next "Resume" at this Mac.
  func accept(_ report: RestoreReport) async {
    fault = nil
    do {
      guard
        try await parts.service.acceptRestore(epoch: report.epoch, isWayBack: report.isWayBack)
      else { return }
      stage = .none
      // The daemon asks only about what came from a backup.
      if report.isWayBack { return }
      let daemon = try? parts.control.daemon()
      let _: Done? = try? await daemon?.call(
        .daemonRestoreSeen, RestoreSeenParams(epoch: report.epoch))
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
  case let fault as FileFault:
    switch (fault.side, [ENOSPC, EDQUOT].contains(fault.number)) {
    case (.data, true): "The disk of this Mac is full."
    case (.data, false): "A file of Xinu Bot on this Mac could not be read or written."
    case (.place, true): sentence(PlaceFault.full)
    case (.place, false): sentence(PlaceFault.unreadable)
    }
  case CocoaError.fileWriteOutOfSpace: "The disk is full."
  case is CocoaError: "A file could not be read or written."
  default: "That did not work."
  }
}

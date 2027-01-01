import Foundation
import HelperCore
import Synchronization
import XinuProtocol
import XinuSigning

/// The owner of a hosted installation has sent their own copy back and signed for it on their device (R-725). It goes in
/// place like any restore of this Mac, and nobody at its window is asked: what stops is given up, and what was here before
/// comes back by itself.
public actor OwnersCopy {
  private nonisolated let held = Mutex<BackupParts?>(nil)
  private var isWorking = false

  public init() {}
  /// It is made before the parts, as one of them asks it.
  public nonisolated func connect(_ parts: BackupParts) { held.withLock { $0 = parts } }

  /// The daemon says that all of it lies whole in the folder of its session. What decides is checked here again. The daemon
  /// has its answer before it is ended.
  func begin(_ p: BackupPlaceBackParams) async throws {
    guard let parts = held.withLock({ $0 }) else {
      throw HelperFailure(.unsupported, "no copy can be put in place now")
    }
    guard !isWorking, parts.files.look() == .none, !parts.aside.isBetween else {
      throw HelperFailure(.conflict, "a restore is under way already")
    }
    let said = try parts.service.takeCopyWord(p.authority)
    let without = Set(p.without)
    guard without.count == said.without, p.without.count == said.without,
      p.without.allSatisfy(Self.isDigest),
      said.missingSha256 == sha256Hex(without.sorted().joined(separator: "\n"))
    else { throw HelperFailure(.approvalMismatch, "signed for other lost files") }
    let copy = try Self.checked(said, p, without.sorted(), parts)
    isWorking = true
    Task { await put(copy, parts) }
  }

  /// What goes in place with one switch.
  private struct Copy: Sendable {
    let set: SetName
    let key: KeyBundle
    /// Where the backups go. It stays as the one who runs this Mac has chosen it.
    let place: BackupPlace
    let session: String
    let without: [String]
    let manifest: URL
    let digest: String
  }
  private static func checked(
    _ said: OwnerRestore, _ p: BackupPlaceBackParams, _ without: [String], _ parts: BackupParts
  ) throws -> Copy {
    guard let place = parts.memory.load() else {
      throw HelperFailure(.conflict, "there is no place for backups here yet")
    }
    guard let set = SetName(said.set), let key = try parts.service.secrets.incomingKey(),
      key.fingerprint == said.fingerprint
    else { throw HelperFailure(.approvalMismatch, "signed for a copy under another key") }
    guard set.at <= parts.clock.now() else {
      // It was set back after the copy was opened. The daemon and the app know this reason from there.
      throw HelperFailure(
        .conflict, "the clock of this Mac is behind the copy",
        details: ["reason": .string("clock_wrong")])
    }
    guard let folder = parts.files.copy(of: p.session) else {
      throw HelperFailure(.invalidArgument, "this names no session")
    }
    let manifest = folder.appending(path: "sets").appending(path: set.text)
      .appending(path: "manifest.age")
    guard try BackupFormat(in: folder)?.fingerprint == key.fingerprint,
      try PathFacts(manifest, .data, followsLinks: false)?.isFile == true
    else { throw HelperFailure(.notFound, "the copy is not in its folder") }
    guard let digest = said.manifestSha256, try Files.digest(manifest, .data).sha256 == digest
    else {
      throw HelperFailure(.approvalMismatch, "signed for another manifest")
    }
    return Copy(
      set: set, key: key, place: place, session: p.session, without: without,
      manifest: manifest, digest: digest)
  }
  private static func isDigest(_ text: String) -> Bool {
    text.utf8.count == 64
      && text.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }

  private static let isInUse = HelperFailure(.conflict, "this bot is in use already")

  private func put(_ copy: Copy, _ parts: BackupParts) async {
    defer { isWorking = false }
    let (service, aside, files, now) = (
      parts.service, parts.aside, parts.files, parts.clock.now()
    )
    // What does not work is in the word that the daemon reads as it starts again. One that would not end goes on, and says
    // by itself after a while that nothing came of it.
    try? await parts.whileStopped {
      do {
        // Nothing writes any more, so this is the last word on it: a message can have come after the daemon looked.
        guard DataFolder(url: parts.data).isNeverUsed() else { throw Self.isInUse }
        guard try Files.digest(copy.manifest, .data).sha256 == copy.digest else {
          throw HelperFailure(.approvalMismatch, "the manifest changed before the switch")
        }
        try service.note(ownersCopy: .init(set: copy.set.text))
        try aside.begin(
          copy.set, copy.key, copy.place, at: now, replaces: true, without: copy.without,
          session: copy.session)
      } catch {
        try? files.leaveWord(Self.reason(error))
        try? service.note(ownersCopy: nil)
        throw error
      }
    }
  }
  private static func reason(_ error: any Error) -> String {
    switch error {
    case let failure as HelperFailure where failure == isInUse: "data_present"
    case let fault as FileFault where [ENOSPC, EDQUOT].contains(fault.number): "disk_low"
    case CocoaError.fileWriteOutOfSpace: "disk_low"
    default: "stopped"
    }
  }

  /// At each look of Xinu Host. `isDown`: the daemon does not run and will not by itself, and nobody has stopped it.
  public func look(isDown: Bool) async {
    guard !isWorking, let parts = held.withLock({ $0 }), let copy = parts.service.ownersCopy else {
      return
    }
    isWorking = true
    defer { isWorking = false }
    switch parts.files.look() {
    case .none:
      if !parts.aside.isBetween { await count(copy, parts, isOver: true) }
    case .underWay(let journal) where journal.isPlacedAndServing:
      await count(copy, parts, isOver: false)
    case .underWay(let journal):
      if let why = journal.error ?? (isDown ? "stopped" : nil) { await giveUp(why, parts) }
    case .damaged: await giveUp("journal_damaged", parts)
    case .damagedWayBack: break
    }
  }

  /// The restored daemon serves. `isOver`: nothing is under way any more, so without a report of this copy there was none.
  private func count(
    _ copy: HelperState.OwnersCopy, _ parts: BackupParts, isOver: Bool
  ) async {
    guard let daemon = try? parts.control.daemon(),
      let status: RestoreStatus = try? await daemon.call(.daemonRestoreStatus, Nothing())
    else { return }
    if let report = status.report, !report.isWayBack, report.set == copy.set {
      // What does not work now is tried again at the next look.
      guard (try? parts.service.countFromOwnersCopy(epoch: report.epoch)) != nil else { return }
    } else if !isOver {
      return
    }
    try? parts.service.note(ownersCopy: nil)
  }

  private func giveUp(_ why: String, _ parts: BackupParts) async {
    let (service, aside, files, now) = (
      parts.service, parts.aside, parts.files, parts.clock.now()
    )
    // What was cut or did not work here is finished before the next start of the daemon, or at the next look.
    try? await parts.whileStopped {
      // It may have come so far meanwhile that there is no way back.
      guard files.look().mayBeGivenUp else { return }
      // A disk that is full takes no word, and what frees it is the way back. So the way back never waits for the word.
      let isSaid = (try? files.leaveWord(why)) != nil
      try aside.giveUp(at: now)
      if !isSaid { try? files.leaveWord(why) }
      try service.note(ownersCopy: nil)
    }
  }
}

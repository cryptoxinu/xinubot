import Foundation
import HelperCore
import Synchronization
import XinuProtocol

/// The owner of a hosted installation has sent their own copy back and signed for it on their device (R-725). It goes in
/// place like any restore of this Mac, and nobody at its window is asked: what stops is given up, and what was here before
/// comes back by itself.
public actor OwnersCopy {
  private nonisolated let held = Mutex<BackupParts?>(nil)
  private var isWorking = false

  public init() {}
  /// It is made before the parts, as one of them asks it.
  public nonisolated func connect(_ parts: BackupParts) { held.withLock { $0 = parts } }

  /// The daemon says that all of it is at the place of the backups. Everything is checked here again. It has its answer
  /// before it is ended.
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
      p.without.allSatisfy(Self.isDigest)
    else { throw HelperFailure(.approvalMismatch, "signed for another number of lost files") }
    isWorking = true
    do {
      let (set, key, place) = try await checked(said, parts)
      Task { await put(set, key, place, without.sorted(), parts) }
    } catch {
      isWorking = false
      throw error
    }
  }

  private func checked(
    _ said: OwnerRestore, _ parts: BackupParts
  ) async throws -> (SetName, KeyBundle, BackupPlace) {
    guard let key = try parts.service.secrets.backupKey(), let place = parts.memory.load() else {
      throw HelperFailure(.conflict, "there is no place for backups here yet")
    }
    guard let set = SetName(said.set), key.fingerprint == said.fingerprint else {
      throw HelperFailure(.approvalMismatch, "signed for a copy under another key")
    }
    guard set.at <= parts.clock.now() else {
      throw HelperFailure(.conflict, "the clock of this Mac is behind the copy")
    }
    let data = parts.data
    let found = try await parts.disk.ask { () -> FoundBackups? in
      try place.folder().map { try FoundBackups(in: $0, data: data) }
    }
    guard let found else {
      throw HelperFailure(.conflict, "the disk with the copy is not connected")
    }
    guard found.fingerprint == key.fingerprint, found.sets.contains(set) else {
      throw HelperFailure(.notFound, "the copy is not at the place of the backups")
    }
    return (set, key, place)
  }
  private static func isDigest(_ text: String) -> Bool {
    text.utf8.count == 64
      && text.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }

  private func put(
    _ set: SetName, _ key: KeyBundle, _ place: BackupPlace, _ without: [String],
    _ parts: BackupParts
  ) async {
    defer { isWorking = false }
    let (service, aside, files, now) = (
      parts.service, parts.aside, parts.files, parts.clock.now()
    )
    // What does not work is in the word that the daemon reads as it starts again. One that would not end goes on, and says
    // by itself after a while that nothing came of it.
    try? await parts.whileStopped {
      do {
        try service.note(ownersCopy: .init(set: set.text))
        try aside.begin(set, key, place, at: now, replaces: true, without: without)
      } catch {
        try? files.leaveWord(Self.reason(error))
        try? service.note(ownersCopy: nil)
        throw error
      }
    }
  }
  private static func reason(_ error: any Error) -> String {
    switch error {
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
    let second = SetName(copy.set).map { $0.at.millis / 1000 }
    if let report = status.report, !report.isWayBack, report.setAt / 1000 == second {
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
      try files.leaveWord(why)
      try aside.giveUp(at: now)
      try service.note(ownersCopy: nil)
    }
  }
}

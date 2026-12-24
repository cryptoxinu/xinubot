import Foundation
import HelperCore
import Observation
import XinuProtocol

/// What the window "Backup" shows: how the backups are, and how they begin.
@MainActor @Observable
public final class BackupModel {
  enum Stage: Equatable {
    /// Nothing was looked at yet.
    case checking
    /// No place was chosen, or no key was made.
    case start
    /// The key is on the screen, this once.
    case write(RecoveryKey)
    /// Three groups of it, typed back from paper.
    case typeBack(RecoveryKey, [Int])
    case kept
    /// The whole key from paper once more, and the whole backup is tried with it (rule 29).
    case tryKey
  }

  /// Longer than a careful hand needs.
  nonisolated static let shownFor: Double = 900
  static let asked = 3

  private(set) var stage = Stage.checking
  private(set) var place: BackupPlace?
  /// Nil while the daemon does not answer.
  private(set) var status: BackupStatus?
  private(set) var isPresent = true
  private(set) var goesWithThisMac = false
  private(set) var losses: [LossItem] = []
  var fault: String?
  /// What was typed for each of the groups that were asked.
  var answers = Array(repeating: "", count: BackupModel.asked)

  let restore: RestoreFlow
  @ObservationIgnored let drill: KeyForm
  /// While a drill goes on: when the one before it was, 0 for never.
  private(set) var drillSince: Int?
  @ObservationIgnored private let parts: BackupParts
  /// Chosen, and kept only once the key is on paper.
  @ObservationIgnored private var chosen: URL?
  @ObservationIgnored private var ending: Task<Void, Never>?

  public init(_ parts: BackupParts) {
    self.parts = parts
    restore = RestoreFlow(parts)
    drill = KeyForm(clock: parts.clock)
  }

  /// A new Mac offers it. One that was used refuses it by its data, whatever is shown.
  var mayRestore: Bool { stage == .start && !parts.service.knowsDevices }
  /// Before the owner has read what a restore changed, the menu leads here and not to "Resume".
  public private(set) var isAsking = false

  public func look() async {
    await restore.look()
    isAsking = if case .report = restore.stage { true } else { false }
    place = parts.memory.load()
    let key = try? parts.service.secrets.backupKey()
    guard let place, let key else {
      if stage == .checking || stage == .kept { stage = .start }
      return
    }
    if stage == .checking || stage == .start { stage = .kept }
    let (folder, data) = (place.folder(), parts.data)
    let there = await Task.detached { FolderPlace(root: folder, data: data).stat() }.value
    (isPresent, goesWithThisMac) = (there.present, there.sameVolumeAsData)
    guard let daemon = try? parts.control.daemon() else {
      status = nil
      return
    }
    status = try? await daemon.call(.daemonBackupStatus, Nothing())
    if let since = drillSince, let status, status.state != "running" {
      drillSince = nil
      if (status.lastDrillAt ?? 0) <= since { fault = "The backup did not open as it was written." }
    }
    // The daemon was away when the place was chosen.
    if status?.state == "not_configured" { try? await tell(daemon, place, key) }
  }

  func lookAtLosses() async {
    guard let daemon = try? parts.control.daemon(),
      let list: LossList = try? await daemon.call(.daemonLossList, Nothing())
    else { return }
    losses = list.items
  }

  // -- The first time, and another place

  /// A new key only where none is, or when the paper is lost: the one on paper goes on opening what was sealed with it.
  func choose(_ folder: URL, isPaperLost: Bool = false) async {
    fault = nil
    do {
      let root = try BackupPlace.root(in: folder)
      let there = try BackupFormat(in: root)
      let own = isPaperLost ? nil : try parts.service.secrets.backupKey()
      if isPaperLost, there != nil {
        throw HelperFailure(.conflict, "a new key needs a folder without backups")
      }
      if let there, there.fingerprint != own?.fingerprint {
        throw HelperFailure(.conflict, "this folder holds the backups of another Xinu Bot")
      }
      chosen = root
      if let own { return try await keep(own) }
      show(.make())
    } catch { fault = sentence(error) }
  }

  private func show(_ key: RecoveryKey) {
    stage = .write(key)
    let clock = parts.clock
    ending?.cancel()
    ending = Task { [weak self] in
      guard (try? await clock.sleep(seconds: Self.shownFor)) != nil else { return }
      self?.forget()
    }
  }

  func wroteItDown() {
    guard case .write(let key) = stage else { return }
    fault = nil
    answers = Array(repeating: "", count: Self.asked)
    let groups = (0..<RecoveryKey.groupCount).shuffled().prefix(Self.asked).sorted()
    stage = .typeBack(key, groups)
  }
  func showAgain() {
    guard case .typeBack(let key, _) = stage else { return }
    fault = nil
    stage = .write(key)
  }

  /// Only somebody who has the paper gets past this, so no backup is ever made that nobody can open (rule 40).
  func check() async {
    guard case .typeBack(let key, let groups) = stage else { return }
    fault = nil
    let isRight = zip(groups, answers).allSatisfy { key.groups[$0] == RecoveryKey.plain($1) }
    guard isRight else {
      fault = "That is not what the paper should say. Look again."
      return
    }
    do {
      let derived = try key.derive()
      try await keep(derived.bundle, vaultPoint: derived.vaultPoint)
    } catch { fault = sentence(error) }
  }

  private func keep(_ bundle: KeyBundle, vaultPoint: String? = nil) async throws {
    guard let chosen else { return }
    let switches = parts.service.switches
    if !switches.isOn("backup") {
      guard try await switches.turnOn("backup") else { return }
    }
    try FileManager.default.createDirectory(
      at: chosen, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let place = try BackupPlace(chosen)
    if let vaultPoint {
      try parts.service.secrets.keepBackupKey(bundle, vaultPoint: vaultPoint)
    }
    parts.memory.save(place)
    forget()
    (self.place, stage) = (place, .kept)
    if let daemon = try? parts.control.daemon() { try await tell(daemon, place, bundle) }
    await look()
  }

  /// It makes the first backup and tries it out.
  private func tell(
    _ daemon: any DaemonCalling, _ place: BackupPlace, _ key: KeyBundle
  ) async throws {
    let _: Done = try await daemon.call(
      .daemonBackupConfigure,
      BackupConfigureParams(label: place.label, fingerprint: key.fingerprint))
  }

  /// The window was closed, the Mac was locked, or it took too long. The next try makes another key.
  func forget() {
    ending?.cancel()
    ending = nil
    chosen = nil
    answers = Array(repeating: "", count: Self.asked)
    switch stage {
    case .write, .typeBack: stage = place == nil ? .start : .checking
    case .checking, .start, .kept, .tryKey: break
    }
    leaveKey()
    restore.leave()
  }

  // -- The drill

  var mayTryKey: Bool { drillSince == nil && isPresent && status?.sets.isEmpty == false }
  var isDrillDue: Bool { status?.drillDueAt.map { $0 <= parts.clock.millis() } ?? false }

  func askForKey() {
    guard stage == .kept else { return }
    (fault, stage) = (nil, .tryKey)
  }
  func leaveKey() {
    guard stage == .tryKey else { return }
    drill.clear()
    (fault, stage) = (nil, .kept)
  }
  /// The key has to be the one in the Keychain, and then every file of the newest backup is opened.
  func tryKey() async {
    guard stage == .tryKey else { return }
    fault = nil
    do {
      guard let own = try parts.service.secrets.backupKey(),
        try drill.take(under: own.fingerprint).bundle == own
      else { throw RecoveryKey.Fault.other }
      let before = status?.lastDrillAt ?? 0
      let _: Done = try await parts.control.daemon().call(
        .daemonRestoreDrill, RestoreDrillParams())
      (drillSince, stage) = (before, .kept)
    } catch { fault = sentence(error) }
    await look()
  }

  // -- What is damaged, and two copies of one Mac

  /// Damaged on this Mac, with a good copy in the backup that did not come back by itself.
  var toPutBack: Int { isPresent ? status?.filesToPutBack ?? 0 : 0 }
  /// Damaged on this Mac, and no backup has it.
  var gone: Int { status?.filesLost ?? 0 }
  var isSecondCopy: Bool { status?.state == "second_copy" }

  func putBack() async {
    fault = nil
    do {
      let _: Done = try await parts.control.daemon().call(.daemonBackupPutBack, Nothing())
    } catch { fault = sentence(error) }
    await look()
  }

  /// The owner gives up on as many files as the window says. Their chats say then that they were lost, and a good copy
  /// that turns up later still comes back.
  func letGo() async {
    let files = gone
    guard files > 0 else { return }
    fault = nil
    do {
      let _: Done = try await parts.control.daemon().call(
        .daemonBackupLetGo, BackupLetGoParams(files: files))
    } catch { fault = sentence(error) }
    await look()
  }

  /// The owner says that this is the Mac that goes on. The other one stops by itself.
  func goOnHere() async {
    fault = nil
    do {
      guard let place, let key = try parts.service.secrets.backupKey() else { return }
      try await tell(parts.control.daemon(), place, key)
    } catch { fault = sentence(error) }
    await look()
  }

  // -- Backups that still hold what was purged

  var stale: [BackupSet] { status?.sets.filter { $0.stale && !$0.kept } ?? [] }

  func decide(_ set: BackupSet, keep: Bool) async {
    fault = nil
    let at = Date(timeIntervalSince1970: Double(set.at) / 1000)
    do {
      guard try await parts.service.confirm(keep ? .keepBackup(at) : .deleteBackup(at)) else {
        return
      }
      let _: Done = try await parts.control.daemon().call(
        .daemonBackupKeep, BackupKeepParams(set: set.name, keep: keep))
    } catch { fault = sentence(error) }
    await look()
  }

  // -- Words

  /// The one sentence on top.
  var headline: String {
    guard isPresent else { return "The backup disk is not connected" }
    if drillSince != nil { return "Trying your whole backup" }
    return switch status?.state {
    case nil: "Xinu Bot does not answer"
    case "ok": "Your backup is up to date"
    case "running": "Copying now"
    case "destination_full": "The backup disk is full"
    case "superseded": "Another Mac has taken over"
    case "second_copy": "Another copy of this Mac backs up here"
    case "damaged":
      gone > 0 || toPutBack > 0 ? "Some of your files are damaged" : "The backup repairs itself"
    case "late", "failed", "destination_missing": "The last backup did not work"
    case "prune_pending": "Older backups wait to be cleared"
    default: "Your backup is being set up"
    }
  }

  var line: String {
    var parts: [String] = []
    if let label = place?.label { parts.append(label) }
    if let at = status?.lastGoodAt {
      parts.append("Last copy \(Self.day(at))")
    } else if status != nil {
      parts.append("No copy yet")
    }
    if let at = status?.lastDrillAt {
      parts.append("Tried with your key \(Self.day(at))")
    } else if status?.lastTestAt != nil, status?.state == "ok" {
      parts.append("Tried out")
    }
    return parts.joined(separator: " · ")
  }

  static func day(_ at: Int) -> String {
    let date = Date(timeIntervalSince1970: Double(at) / 1000)
    let time = date.formatted(date: .omitted, time: .shortened)
    if Calendar.current.isDateInToday(date) { return "today, \(time)" }
    if Calendar.current.isDateInYesterday(date) { return "yesterday, \(time)" }
    return "\(date.formatted(date: .abbreviated, time: .omitted)), \(time)"
  }
}

import Foundation
import HelperCore
import Observation
import XinuProtocol
import XinuSigning

extension KeyBundle {
  fileprivate var recipientHash: String? {
    exportPub.map { sha256Hex("\(fingerprint):\($0)") }
  }
}

/// What the window "Backup" shows: how the backups are, and how they begin.
@MainActor @Observable
public final class BackupModel {
  enum Stage: Equatable {
    /// Nothing was looked at yet.
    case checking
    /// No place was chosen, or no key was made.
    case start
    /// A folder was chosen, and the owner reads what that means.
    case confirm(Choice)
    /// The key is on the screen, this once.
    case write(RecoveryKey)
    /// Three groups of it, typed back from paper.
    case typeBack(RecoveryKey, [Int])
    case kept
    /// The whole key from paper once more, and the whole backup is tried with it (rule 29).
    case tryKey
  }

  /// On the computer of another person the key is made on their own device, and this window never shows one or asks for
  /// one (R-252). Here only the folder is chosen.
  var isHosted: Bool { parts.service.installation.isHosted }
  /// The folder stands, and their key has not come yet.
  var waitsForKey: Bool { isHosted && stage == .start && place != nil }

  /// Longer than a careful hand needs.
  nonisolated static let shownFor: Double = 900
  static let asked = 3

  private(set) var stage = Stage.checking {
    didSet { if stage != oldValue { turns += 1 } }
  }
  /// How often the page has changed. Who waited for something goes on only while it is the same page.
  @ObservationIgnored private var turns = 0
  private(set) var place: BackupPlace?
  /// Nil while the daemon does not answer.
  private(set) var status: BackupStatus?
  private(set) var isPresent = true
  private(set) var goesWithThisMac = false
  /// The disk is there and does not do what it should.
  private(set) var diskFault: String?
  /// Why the daemon does not run and will not by itself.
  private(set) var stillness: String?
  /// Nil while the daemon does not answer: then nobody knows what is on it.
  private(set) var losses: [LossItem]? = []
  /// What restores have put aside.
  private(set) var kept: [Aside.Kept] = []
  var fault: String?
  /// What was typed for each of the groups that were asked.
  var answers = Array(repeating: "", count: BackupModel.asked)

  let restore: RestoreFlow
  @ObservationIgnored let drill: KeyForm
  /// Only public parts of the checked key wait for the result of the drill.
  private struct PendingDrill: Equatable {
    let since: Int
    let fingerprint: String
    let exportPub: String?
  }
  private var pendingDrill: PendingDrill?
  @ObservationIgnored private var isRefreshing = false
  private static let refreshFault =
    "Your key is saved. Xinu Bot will try again to use it for exports."
  /// While a drill goes on: when the one before it was, 0 for never.
  var drillSince: Int? { pendingDrill?.since }
  @ObservationIgnored private let parts: BackupParts
  /// Chosen, and kept only once the key is on paper.
  @ObservationIgnored private var chosen: URL?
  @ObservationIgnored private var ending: Task<Void, Never>?
  @ObservationIgnored private var isTelling = false

  public init(_ parts: BackupParts) {
    self.parts = parts
    restore = RestoreFlow(parts)
    drill = KeyForm(clock: parts.clock)
  }

  /// Before the owner has read what a restore changed, the menu leads here and not to "Resume".
  public private(set) var isAsking = false

  /// At each look of Xinu Host while the daemon serves, whether a window is open or not. `isPaused`: a restore may have
  /// paused it, and then there is a report to read.
  public func follow(isPaused: Bool) async {
    if isPaused || owesLook { await lookAtRestore() }
    await tellPlace()
    // The owner may close the window while the daemon is still trying the backup.
    if pendingDrill != nil, let place = parts.memory.load(),
      let key = try? parts.service.secrets.backupKey()
    {
      await lookAtStatus(place, key)
    }
    await refreshRecipient()
  }

  /// Whether the menu may lack something that `lookAtRestore` would tell it.
  var owesLook: Bool { isAsking || !restore.knowsReport }

  /// For the menu: no disk but that of the data is asked.
  func lookAtRestore() async {
    await restore.look()
    isAsking = if case .report = restore.stage { true } else { false }
  }

  /// A place or a key that was chosen while the daemon was away: each device hears of it as soon as it serves, whether a
  /// window is open or not (R-546). What does not work now is tried again at the next look.
  func tellPlace() async {
    guard let place = parts.memory.load(), place.owesTelling == true,
      let key = try? parts.service.secrets.backupKey(), let daemon = try? parts.control.daemon()
    else { return }
    try? await tell(daemon, place, key)
  }

  func look() async {
    await lookAtRestore()
    await tellPlace()
    await restore.lookForOlder()
    kept = parts.aside.kept()
    place = parts.memory.load()
    let key = try? parts.service.secrets.backupKey()
    guard let place, let key else {
      if stage == .checking || stage == .kept { stage = .start }
      stillness = await parts.control.standsStill()
      return
    }
    if stage == .checking || stage == .start { stage = .kept }
    await lookAtStatus(place, key)
    await refreshRecipient()
    await lookAtDisk(place)
  }

  private func lookAtStatus(_ place: BackupPlace, _ key: KeyBundle) async {
    stillness = await parts.control.standsStill()
    guard let daemon = try? parts.control.daemon() else {
      status = nil
      return
    }
    let pending = pendingDrill
    status = try? await daemon.call(.daemonBackupStatus, Nothing())
    if let pending, pending == pendingDrill, let status, status.state != "running" {
      pendingDrill = nil
      if (status.lastDrillAt ?? 0) <= pending.since {
        fault = status.testReason ?? "The test was stopped before its end. Try your key again."
        parts.vault.hold(nil)
      } else {
        do {
          try await finishDrill(pending)
        } catch { fault = sentence(error) }
      }
    }
    if status?.state == "not_configured" { try? await tell(daemon, place, key) }
  }

  private func lookAtDisk(_ place: BackupPlace) async {
    let data = parts.data
    do {
      let there = try await parts.disk.glance {
        try FolderPlace(root: place.folder(), data: data).stat()
      }
      (isPresent, goesWithThisMac, diskFault) = (there.present, there.sameVolumeAsData, nil)
    } catch is CancellationError {
    } catch { diskFault = sentence(error) }
  }

  func lookAtLosses() async {
    guard let daemon = try? parts.control.daemon(),
      let list: LossList = try? await daemon.call(.daemonLossList, Nothing())
    else {
      losses = nil
      return
    }
    losses = list.items
  }

  // -- The first time, and another place

  /// A folder that was looked at, and what follows when the owner says yes.
  struct Choice: Equatable {
    let root: URL
    let name: String
    /// The key on paper goes on opening what was sealed with it.
    let isNewKey: Bool
    /// The one before is lost, and with it the paper that opened the vault.
    let isPaperLost: Bool
    /// Where the backups went until now, and where the old ones stay.
    let before: String?
  }

  /// A new key only where none is, or when the paper is lost. Nothing changes here.
  func choose(_ folder: URL, isPaperLost: Bool = false) async {
    fault = nil
    do {
      let there = try await parts.disk.ask {
        let root = try BackupPlace.root(in: folder)
        return (
          root: root, format: try BackupFormat(in: root), name: try BackupPlace.label(of: root)
        )
      }
      let own = isPaperLost ? nil : try parts.service.secrets.backupKey()
      if let format = there.format, format.fingerprint != own?.fingerprint {
        throw HelperFailure(
          .conflict,
          isPaperLost
            ? "a new key needs a folder without backups"
            : isHosted
              ? "this folder holds backups under another key. Choose an empty one"
              : "this folder holds backups under another key. To bring them back, choose “Restore from a Backup…”"
        )
      }
      if stage == .tryKey { drill.clear() }
      stage = .confirm(
        Choice(
          root: there.root, name: there.name, isNewKey: own == nil,
          isPaperLost: isPaperLost, before: parts.memory.load()?.label))
    } catch { fault = sentence(error) }
  }
  func leaveChoice() {
    guard case .confirm = stage else { return }
    (fault, stage) = (nil, place == nil ? .start : .kept)
  }

  /// R-546: each time, as whoever holds the folder and the key holds all that is in the backups.
  func confirmChoice() async {
    guard case .confirm(let choice) = stage else { return }
    fault = nil
    let turn = turns
    do {
      guard
        try await parts.service.confirm(
          .backUp(to: choice.name, newKey: choice.isNewKey && !isHosted)),
        turn == turns
      else { return }
      chosen = choice.root
      if choice.isNewKey { return try await isHosted ? keepFolder() : show(.make()) }
      if let own = try parts.service.secrets.backupKey() { try await keep(own) }
    } catch { fault = sentence(error) }
  }

  private func show(_ key: RecoveryKey) {
    stage = .write(key)
    let clock = parts.clock
    ending?.cancel()
    ending = Task { [weak self] in
      guard (try? await clock.sleep(seconds: Self.shownFor)) != nil else { return }
      self?.forget(saying: true)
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
      try await keep(key.derive())
    } catch { fault = sentence(error) }
  }

  /// The owner has said yes to this folder, and to a new key when it is one. The disk may take a while. Whoever left the
  /// page meanwhile, or was told that the key on it was not used, has changed nothing.
  private func keep(_ bundle: KeyBundle) async throws {
    guard let place = try await made() else { return }
    if try parts.service.secrets.backupKey() != bundle {
      // First, as a new key in the place of before is news too, should this end in between.
      if let before = parts.memory.load() { parts.memory.save(before.owing(true)) }
      try parts.service.secrets.keepBackupKey(bundle)
    }
    parts.memory.save(place)
    // From here the paper counts, whatever comes next.
    forget()
    (self.place, stage, fault) = (place, .kept, nil)
    try parts.service.switches.turnOnBackup()
    if let daemon = try? parts.control.daemon() { try await tell(daemon, place, bundle) }
    await look()
  }

  /// The daemon is told of it once the key is here as well.
  private func keepFolder() async throws {
    guard let place = try await made() else { return }
    parts.memory.save(place)
    forget()
    (self.place, stage, fault) = (place, .start, nil)
    try parts.service.switches.turnOnBackup()
    await look()
  }

  /// The folder that was chosen. Nil when its page was left meanwhile.
  private func made() async throws -> BackupPlace? {
    guard let chosen else { return nil }
    let turn = turns
    let place: BackupPlace
    do {
      place = try await parts.disk.ask {
        try FileManager.default.createDirectory(
          at: chosen, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return try BackupPlace(chosen).owing(true)
      }
    } catch {
      guard turn == turns else { return nil }
      throw error
    }
    return turn == turns ? place : nil
  }

  /// It makes the first backup and tries it out. One at a time, as each is news on every device.
  private func tell(
    _ daemon: any DaemonCalling, _ place: BackupPlace, _ key: KeyBundle
  ) async throws {
    guard !isTelling else { return }
    isTelling = true
    defer { isTelling = false }
    let _: Done = try await daemon.call(
      .daemonBackupConfigure,
      BackupConfigureParams(label: place.label, fingerprint: key.fingerprint))
    // Another choice may have been made meanwhile, and that one is still owed.
    guard parts.memory.load() == place, try parts.service.secrets.backupKey() == key else { return }
    parts.memory.save(place.owing(false))
    self.place = parts.memory.load()
  }

  /// The window was closed, the Mac was locked, or it took too long. The next try makes another key, and `saying` tells
  /// that to who was writing one down.
  func forget(saying: Bool = false) {
    ending?.cancel()
    ending = nil
    chosen = nil
    answers = Array(repeating: "", count: Self.asked)
    switch stage {
    case .write, .typeBack:
      stage = place == nil ? .start : .kept
      if saying {
        fault =
          "That took too long, so the key was not used. Throw the paper away: the next key is another one."
      }
    case .confirm: leaveChoice()
    case .checking, .start, .kept, .tryKey: break
    }
    leaveKey()
    restore.leave()
  }

  // -- The drill

  var mayTryKey: Bool {
    !isHosted && drillSince == nil && isPresent && diskFault == nil && status?.sets.isEmpty == false
      && !isRunning
  }
  private var isRunning: Bool { status?.state == "running" }
  var isDrillDue: Bool { status?.drillDueAt.map { $0 <= parts.clock.millis() } ?? false }

  func askForKey() {
    guard stage == .kept, !isHosted else { return }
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
      guard let own = try parts.service.secrets.backupKey() else { throw RecoveryKey.Fault.other }
      let typed = try drill.key(under: own.fingerprint)
      guard typed.bundle.isOfTheKey(of: own) else { throw RecoveryKey.Fault.other }
      // Without a status, the date of an earlier drill could pass for this one.
      guard let status else { throw HelperFailure(.toolFailed, "Xinu Bot does not answer") }
      let before = status.lastDrillAt ?? 0
      let started: Done = try await parts.control.daemon().call(
        .daemonRestoreDrill, RestoreDrillParams())
      guard started.ok else { throw HelperFailure(.toolFailed, "the test could not start") }
      // Not before: 56 letters are not typed twice because a backup was under way.
      drill.clear()
      parts.vault.hold(try typed.paper.vaultKey())
      pendingDrill = PendingDrill(
        since: before, fingerprint: own.fingerprint,
        exportPub: own.exportPub == nil ? typed.bundle.exportPub : nil)
      stage = .kept
    } catch { fault = sentence(error) }
    await look()
  }

  private func finishDrill(_ pending: PendingDrill) async throws {
    do {
      defer { parts.vault.hold(nil) }
      try await parts.vault.opensInDrill()
    }
    // The owner may have changed keys since the drill began. Add only the missing public half.
    guard let recipient = pending.exportPub, let key = try parts.service.secrets.backupKey(),
      key.fingerprint == pending.fingerprint, key.exportPub == nil, var saved = parts.memory.load()
    else { return }
    let upgraded = KeyBundle(
      ageIdentity: key.ageIdentity, macKey: key.macKey, fingerprint: key.fingerprint,
      vaultPoint: key.vaultPoint, exportPub: recipient)
    // Save the reminder first. If Host stops before the Keychain write, the old key won't match.
    saved.pendingRecipientHash = upgraded.recipientHash
    parts.memory.save(saved)
    guard parts.memory.load() == saved else {
      throw HelperFailure(.toolFailed, "the backup setting could not be saved")
    }
    place = saved
    try parts.service.secrets.keepBackupKey(upgraded)
  }

  /// The window and the menu both look. One request at a time, until the daemon answers yes.
  private func refreshRecipient() async {
    guard !isRefreshing, let pending = parts.memory.load()?.pendingRecipientHash else { return }
    isRefreshing = true
    defer { isRefreshing = false }
    do {
      // The owner may have replaced the key while the daemon was away.
      if try parts.service.secrets.backupKey()?.recipientHash == pending {
        let answer: Done = try await parts.control.daemon().call(.daemonBackupLook, Nothing())
        guard answer.ok else { throw HelperFailure(.toolFailed, "the key was not refreshed") }
      }
      // Keep any newer choice or drill made while the daemon was answering.
      guard var saved = parts.memory.load(), saved.pendingRecipientHash == pending else { return }
      saved.pendingRecipientHash = nil
      parts.memory.save(saved)
      place = saved
      if fault == Self.refreshFault { fault = nil }
    } catch {
      if parts.memory.load()?.pendingRecipientHash == pending && fault == nil {
        fault = Self.refreshFault
      }
    }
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

  /// "Try Again", where the daemon has given up.
  func startAgain() async {
    fault = nil
    await parts.control.start()
    await look()
  }

  // -- What a restore has put aside

  func delete(_ one: Aside.Kept) async {
    fault = nil
    do {
      guard try await parts.service.confirm(.deleteAside(one.at)) else { return }
      let aside = parts.aside
      try await Task.detached { try aside.delete(one) }.value
    } catch { fault = sentence(error) }
    kept = parts.aside.kept()
  }

  // -- Backups that still hold what was purged

  /// Also one that the owner has kept before, when something was purged after that: it goes unless they keep it again.
  var stale: [BackupSet] { status?.sets.filter(\.stale) ?? [] }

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
    if stillness != nil { return "Xinu Bot is not running" }
    if diskFault != nil { return "The backup disk cannot be used right now" }
    guard isPresent else { return "The backup disk is not connected" }
    if drillSince != nil { return "Trying your whole backup" }
    return switch status?.state {
    case nil: "Xinu Bot does not answer"
    case "ok": "Your backup is up to date"
    case "running": "Copying now"
    case "destination_full": "The backup disk is full"
    case "superseded": "Another Mac has taken over"
    case "second_copy": "Another copy of this Mac backs up here"
    case "failed" where isDataDamaged: "The data on this Mac is damaged"
    case "damaged":
      gone > 0 || toPutBack > 0 ? "Some of your files are damaged" : "The backup repairs itself"
    case "late", "failed", "destination_missing": "The last backup did not work"
    case "prune_pending": "Older backups wait to be cleared"
    default: "Your backup is being set up"
    }
  }

  /// The backups there are good, and what they were made of is not.
  var isDataDamaged: Bool {
    ["copy_damaged", "home_damaged"].contains(status?.destination)
  }

  /// Why it is not well, and what to do. The daemon has a sentence for each reason of its own.
  var reason: String? {
    if let stillness { return stillness }
    if let diskFault { return diskFault }
    guard isPresent else { return "Connect it, and the next backup is made within the hour." }
    return switch status?.state {
    case "superseded":
      "Xinu Bot on this Mac is paused and makes no more backups. To go on here after all, stop it on the other Mac and restore the newest backup."
    case "second_copy": "This one has stopped, so that neither harms the backups of the other."
    case "running", nil: nil
    default: status?.reason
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

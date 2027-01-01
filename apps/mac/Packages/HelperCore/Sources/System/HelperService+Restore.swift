import Foundation
import XinuProtocol

extension HelperService {
  /// Asks before a restore, and before anything on this Mac is changed for it.
  public func confirmRestore(of set: Date) async throws -> Bool {
    try requireOwnMac()
    return try await confirm(.restore(set))
  }

  /// The same as for the restore itself, as what is left out is gone.
  public func confirmRestore(of set: Date, without files: Int) async throws -> Bool {
    try requireOwnMac()
    return try await confirm(.restoreWithout(files: files, set))
  }
  /// On the computer of another person whoever sits here is not the owner. That one brings their copy back from their own
  /// device, and reads there what it changed (R-725).
  private func requireOwnMac() throws {
    guard !installation.isHosted else {
      throw HelperFailure(
        .policyBlocked, "only the person whose Xinu Bot this is brings a copy back, on their device"
      )
    }
  }

  /// Everything of an earlier host ends here, and the key of the backups takes its place. It gives the least epoch that
  /// the restored one may have. What was here before lies aside until the owner has read what the restore changed.
  public func prepareRestore(_ bundle: KeyBundle) throws -> Int {
    // Of a restore before this one, whose report nobody read.
    try parts.state.change { $0.aside = nil }
    try secrets.copyAside()
    try parts.state.change { state in
      state.aside = .init(
        devices: state.devices, keys: state.keys, switches: state.switches,
        pendingRevocations: state.pendingRevocations, returnsUntil: state.returnsUntil,
        alarmDevices: state.alarmDevices, alarmRung: state.alarmRung)
    }
    try secrets.forgetHost()
    try secrets.keepBackupKey(bundle)
    return try parts.state.change { state in
      for id in state.devices.keys { state.devices[id]?.revoked = true }
      for id in state.keys.keys { state.keys[id]?.state = .retired }
      state.pendingRevocations = nil
      // The epoch of a restore counts by the word on its report alone, and not by a way back that was signed before.
      state.returnsUntil = nil
      // Those phones are of the earlier host. The restored daemon names its own.
      (state.alarmDevices, state.alarmRung) = (nil, nil)
      state.switches.insert("backup")
      return (state.epoch ?? 0) + 1
    }
  }
  /// What was here before still lies aside, and the owner has not read what the restore changed.
  public var mayUndoRestore: Bool { parts.state.now.aside != nil }
  /// The restore was given up before the restored one ever served: this Mac is what it was.
  public func undoRestore() throws {
    guard let aside = parts.state.now.aside else { return }
    try secrets.bringBack()
    try parts.state.change { state in
      (state.devices, state.keys) = (aside.devices, aside.keys)
      (state.switches, state.pendingRevocations) = (aside.switches, aside.pendingRevocations)
      state.returnsUntil = aside.returnsUntil
      (state.alarmDevices, state.alarmRung) = (aside.alarmDevices, aside.alarmRung)
      state.aside = nil
    }
    try secrets.forgetAside()
  }
  /// What a crash may have left of a restore that has ended, and of a change of the key. Once at each start.
  public func tidyKeys() throws {
    if parts.state.now.aside == nil { try secrets.forgetAside() }
    if let bundle = try secrets.backupKey() { try secrets.writePoint(of: bundle) }
  }

  /// After the way back of an update nobody is asked (R-542): the owner has signed it, so this Mac takes its epoch from the
  /// daemon. Only where that came to nothing is a word needed, for nothing could be signed here any more.
  public func needsWord(forWayBackTo epoch: Int) -> Bool {
    let state = parts.state.now
    guard let own = state.epoch, epoch > own else { return false }
    return state.returnsUntil.map { $0 <= parts.clock.millis() } ?? true
  }
  /// The owner has read what the restore changed. From now on this Mac counts with the epoch of the restore.
  public func acceptRestore(epoch: Int, isWayBack: Bool = false) async throws -> Bool {
    // The way back of an update was signed by the owner, and only this Mac could not follow.
    if !isWayBack { try requireOwnMac() }
    guard epoch >= (parts.state.now.epoch ?? 0) else {
      throw HelperFailure(.staleEpoch, "the report is of an earlier restore")
    }
    guard try await confirm(.acceptRestore) else { return false }
    try count(from: epoch, isRead: !isWayBack)
    return true
  }
  /// `isRead`: the owner has read here what a restore changed. Only then may a "Resume" at this Mac say so.
  private func count(from epoch: Int, isRead: Bool) throws {
    try parts.state.change { state in
      state.epoch = epoch
      if isRead { state.acceptedRestore = epoch }
      state.aside = nil
    }
    try secrets.forgetAside()
  }
  /// The last restore whose report the owner has read at this Mac.
  public var acceptedRestore: Int? { parts.state.now.acceptedRestore }
  /// One that this Mac is past needs no word any more.
  public func hasAccepted(epoch: Int) -> Bool {
    parts.state.now.acceptedRestore == epoch || epoch < parts.state.now.epoch ?? 0
  }

  /// Whether a device was ever paired here.
  public var knowsDevices: Bool { !parts.state.now.devices.isEmpty }
}

/// The copy that the owner of a hosted installation has sent back from their own device (R-725). They have signed for it
/// there, and the one who sits at this Mac is asked nothing.
extension HelperService {
  /// What the owner has signed, once. The daemon that hands it over is not believed.
  public func takeCopyWord(_ signed: OwnerSigned) throws -> OwnerRestore {
    guard installation.isHosted else {
      throw HelperFailure(
        .unsupported, "on this Mac a backup is restored in the window of Xinu Host")
    }
    let now = parts.clock.millis()
    do {
      let body = try parts.state.change {
        try $0.take(signed, .restore, for: "backup.place_back", now: now)
      }
      guard case .restore(let said) = body, said.step == .place else { throw PlaceFault.notSigned }
      return said
    } catch let fault as PlaceFault { throw fault.failure }
  }
  /// From just before anything moves until the epoch of the copy counts here, or until it was given up.
  public var ownersCopy: HelperState.OwnersCopy? { parts.state.now.ownersCopy }
  public func note(ownersCopy: HelperState.OwnersCopy?) throws {
    try parts.state.change { $0.ownersCopy = ownersCopy }
  }
  /// The copy is in place. Its owner has signed for exactly this one, so its epoch counts without another word. That the
  /// bots go on waits all the same until they have read on their own device what it changed, and nothing here says that they have.
  public func countFromOwnersCopy(epoch: Int) throws {
    guard installation.isHosted, ownersCopy != nil else {
      throw HelperFailure(.policyBlocked, "the owner has signed for no copy")
    }
    guard epoch >= (parts.state.now.epoch ?? 0) else {
      throw HelperFailure(.staleEpoch, "the report is of an earlier restore")
    }
    try count(from: epoch, isRead: false)
  }
}

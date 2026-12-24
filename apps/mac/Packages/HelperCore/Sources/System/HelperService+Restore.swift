import Foundation

extension HelperService {
  /// Asks before a restore, and before anything on this Mac is changed for it.
  public func confirmRestore(of set: Date) async throws -> Bool { try await confirm(.restore(set)) }

  /// The same as for the restore itself, as what is left out is gone.
  public func confirmRestore(of set: Date, without files: Int) async throws -> Bool {
    try await confirm(.restoreWithout(files: files, set))
  }

  /// Everything of an earlier host ends here, and the key of the backups takes its place. It gives the least epoch that
  /// the restored one may have. Doing it twice changes nothing more.
  public func prepareRestore(_ bundle: KeyBundle, vaultPoint: String) throws -> Int {
    try secrets.forgetBeforeRestore()
    try secrets.keepBackupKey(bundle, vaultPoint: vaultPoint)
    return try parts.state.change { state in
      for id in state.devices.keys { state.devices[id]?.revoked = true }
      for id in state.keys.keys { state.keys[id]?.state = .retired }
      state.pendingRevocations = nil
      state.switches.insert("backup")
      return (state.epoch ?? 0) + 1
    }
  }

  /// The owner has read what the restore changed. From now on this Mac counts with the epoch of the restore.
  public func acceptRestore(epoch: Int) async throws -> Bool {
    guard epoch >= (parts.state.now.epoch ?? 0) else {
      throw HelperFailure(.staleEpoch, "the report is of an earlier restore")
    }
    guard try await confirm(.acceptRestore) else { return false }
    try parts.state.change { state in
      state.epoch = epoch
      state.acceptedRestore = epoch
    }
    return true
  }
  public func hasAccepted(epoch: Int) -> Bool { parts.state.now.acceptedRestore == epoch }

  /// Whether a device was ever paired here.
  public var knowsDevices: Bool { !parts.state.now.devices.isEmpty }
}

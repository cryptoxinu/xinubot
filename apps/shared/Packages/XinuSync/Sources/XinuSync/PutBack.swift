import XinuProtocol

extension Workspace {
  /// The newest restore of the Mac and what it left for the owner to do. Nil: there never was one. The app keeps nothing
  /// of it.
  public func restore() async throws -> RestoreView? {
    let answer: RestoreAnswer = try await read("/restore")
    return answer.restore
  }

  /// How many entries of the log this device had seen that did not come back with the backup. Nil when it cannot tell:
  /// it is new here, or knew less than the backup holds.
  public func entriesLost(by restore: RestoreView) -> Int? {
    guard let auditSeen, auditSeen >= restore.auditN else { return nil }
    return auditSeen - restore.auditN
  }

  /// What this device knows was removed and the Mac that came back could not check, so it changed nothing there.
  public func openLedger() async throws -> [ClientEntry] { try await store.openLedger() }
}

extension ErrorBody {
  /// Nothing goes on before the owner has read what the last restore changed (R-564). The page of it is `put_back`.
  public var asksToReadRestore: Bool { isRefusedResume("restore_unread") }
  /// After a restore without its list of what was deleted: a device that could still know it has not come back.
  public var waitsForDevices: Bool { isRefusedResume("ledger_missing") }

  private func isRefusedResume(_ reason: String) -> Bool {
    code == .conflict && details?["reason"] == .string(reason)
  }
}

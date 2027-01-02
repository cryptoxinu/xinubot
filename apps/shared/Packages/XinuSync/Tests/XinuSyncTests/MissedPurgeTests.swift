import Foundation
import Testing
import XinuProtocol
import XinuVerify

@testable import XinuSync

/// Something was deleted for good while this device was away, and the log no longer goes back that far. The pages that
/// keep copies in memory hear of it by the same number as from the event.
@MainActor @Suite struct MissedPurgeTests {
  private func opened(_ daemon: FakeDaemon) async throws -> Workspace {
    await daemon.add(thread: plainThread())
    return try await Device(daemon, id: "dev_1").open()
  }

  /// `kind`: what else a snapshot tells of. The event of it is behind the end of the log.
  private func miss(_ kind: MissedEntry.Kind?, _ daemon: FakeDaemon) async {
    await daemon.turn {
      if let kind {
        $0.missed.append(
          MissedEntry(
            kind: kind, id: "tmb_1", refs: ["rec_1"], proof: Proof(keyId: "k", sig: "s"), n: 1))
      }
      $0.append(.systemResumed(PausedOrResumed(by: "dev_2")), in: nil)
      $0.oldest = $0.log.last!.seq + 1
    }
  }

  @Test func aPurgeThatOnlyASnapshotTellsOfIsReported() async throws {
    let daemon = FakeDaemon()
    let workspace = try await opened(daemon)
    let before = workspace.news.library.purges
    let jumps = workspace.news.jumps
    let generation = try await workspace.store.link().purgeGeneration
    await workspace.pauseSync()
    await miss(.purge, daemon)
    await workspace.resumeSync()
    try await eventually("told") { workspace.news.jumps == jumps + 1 }
    #expect(workspace.news.library.purges == before + 1)
    #expect(try await workspace.store.link().purgeGeneration == generation + 1)
    #expect(!workspace.news.isUnsure)
    await workspace.close()
  }

  @Test(arguments: [nil, MissedEntry.Kind.device])
  func aSnapshotWithoutOneReportsNone(kind: MissedEntry.Kind?) async throws {
    let daemon = FakeDaemon()
    let workspace = try await opened(daemon)
    let before = workspace.news.library.purges
    let jumps = workspace.news.jumps
    await workspace.pauseSync()
    await miss(kind, daemon)
    await workspace.resumeSync()
    try await eventually("told") { workspace.news.jumps == jumps + 1 }
    #expect(workspace.news.library.purges == before)
    #expect(!workspace.news.isUnsure)
    await workspace.close()
  }

  /// The connection ends between the refusal of the old cursor and the snapshot, and stays away.
  @Test func untilTheSnapshotIsInNobodyKnowsWhatWasDeleted() async throws {
    let daemon = FakeDaemon()
    let workspace = try await opened(daemon)
    let before = workspace.news.library.purges
    #expect(!workspace.news.isUnsure)
    await workspace.pauseSync()
    await miss(.purge, daemon)
    await daemon.turn {
      $0.refusals["/snapshot"] = ErrorBody(code: .timeout, message: "", retryable: true)
    }
    await workspace.resumeSync()
    try await eventually("in doubt") { workspace.news.isUnsure }
    #expect(workspace.news.library.purges == before)
    await daemon.turn { $0.refusals["/snapshot"] = nil }
    try await eventually("known") { !workspace.news.isUnsure }
    #expect(workspace.news.library.purges == before + 1)
    await workspace.close()
  }

  /// What was read of the Mac before is not what it has after it came back from a backup.
  @Test func aRestoredMacCountsAsOne() async throws {
    let daemon = FakeDaemon()
    let workspace = try await opened(daemon)
    let before = workspace.news.library.purges
    await daemon.restore(for: "dev_1")
    try await eventually("in the new epoch") {
      let epoch = try await workspace.store.link().epoch
      return epoch == 2 && workspace.link.isLive
    }
    #expect(workspace.news.library.purges == before + 1)
    await workspace.close()
  }
}

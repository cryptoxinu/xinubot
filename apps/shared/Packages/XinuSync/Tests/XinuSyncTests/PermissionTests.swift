import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuVerify

@testable import XinuSync

/// A standing permission is taken back, with the Mac there and without.
@MainActor @Suite struct PermissionTests {
  private let one = "grt_01JZ0000000000000000000001"
  private let two = "grt_01JZ0000000000000000000002"

  private func open() async throws -> (FakeDaemon, Workspace) {
    let daemon = FakeDaemon()
    await daemon.set { [one, two] settings in
      settings.grants = [one, two].map { Rules.Grant(id: $0, counts: true, body: nil) }
    }
    let workspace = try await Device(daemon, id: "dev_1").open()
    try await eventually("read") { workspace.permissions?.grants.count == 2 }
    return (daemon, workspace)
  }

  @Test func oneIsTakenBackAndTheOtherStays() async throws {
    let (daemon, workspace) = try await open()
    try await workspace.takeBack(one)
    try await eventually("ended") { await daemon.settings.grants.map(\.id) == [two] }
    try await eventually("gone here") {
      workspace.permissions?.grants.map(\.id) == [two] && workspace.takenBack.isEmpty
    }
  }

  /// One that says only that it is there is read with the others, and does not end by itself here.
  @Test func oneOfAnotherDeviceSaysNoEndAndNoUses() throws {
    let answer = """
      {"grants": [{"id": "\(one)", "state": "in_force", "counts": true, "words": "Elsewhere."},
        {"id": "\(two)", "state": "in_force", "counts": true, "uses": 1, "notAfter": 5, "body": {}}]}
      """
    let all = try JSONDecoder().decode(StandingGrants.self, from: Data(answer.utf8)).grants
    #expect(all.map(\.uses) == [nil, 1])
    #expect(all.map { $0.hasEnded(at: 9) } == [false, true])
  }

  /// The list is there without the Mac, and what was taken back goes out with the next connection.
  @Test func itWaitsForTheMacAndSaysSo() async throws {
    let (daemon, workspace) = try await open()
    await daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("away") { !workspace.link.isLive }
    try await workspace.takeBack(one)
    try await eventually("waits") { workspace.takenBack == [one: .queued] }
    #expect(await daemon.settings.grants.count == 2)

    // What the phone has kept is enough to read them, also after the app was ended.
    workspace.permissions = nil
    try await workspace.readPermissions()
    #expect(workspace.permissions?.grants.count == 2)
    await daemon.turn { $0.unreachable = nil }
    await workspace.retry()
    try await eventually("ended") { await daemon.settings.grants.map(\.id) == [two] }
    try await eventually("gone here") {
      workspace.permissions?.grants.map(\.id) == [two] && workspace.takenBack.isEmpty
    }
  }

  /// Another device was faster. It is as ended as the owner wants it.
  @Test func oneThatIsGoneAlreadyIsNoFailure() async throws {
    let (daemon, workspace) = try await open()
    await daemon.set { $0.grants = [] }
    try await workspace.takeBack(one)
    try await eventually("gone here") {
      workspace.takenBack.isEmpty && workspace.permissions?.grants.map(\.id) == [two]
    }
    #expect(try await workspace.store.outbox().isEmpty)
  }
}

import Testing
import XinuProtocol
import XinuSecurity
import XinuStore

@testable import XinuSync

/// What a device hears of a restore of its Mac, and that nothing goes on before it was read (R-564).
@MainActor @Suite struct PutBackTests {
  private let daemon = FakeDaemon()

  private func view(_ id: Int, auditN: Int = 13) -> RestoreView {
    RestoreView(
      id: id, kind: .restore, setAt: 1, restoredAt: 2, auditN: auditN, seen: false, paused: true,
      unconfirmed: 0, lost: 0, signIn: [], grants: [], automations: [], settings: [])
  }

  private func open(auditN: Int? = nil) async throws -> Workspace {
    let device = try await Device(daemon, id: "dev_01JZ0000000000000000000001")
    var identity = try #require(try device.identities.identity())
    identity.auditN = auditN
    device.identities.save(.paired(identity))
    return try await device.open()
  }

  private func resume(_ workspace: Workspace) async throws {
    try await workspace.submit(
      .resume(OwnerResume(expiresAt: 0, epoch: 0, deviceId: "", nonce: "")), reason: "Go on")
  }

  @Test func aMacThatWasNeverRestoredHasNothingToRead() async throws {
    let workspace = try await open()
    #expect(try await workspace.restore() == nil)
    try await resume(workspace)
  }

  @Test func whatIsGoneIsCountedFromTheLastEntryThatWasSeen() async throws {
    let workspace = try await open(auditN: 20)
    #expect(workspace.entriesLost(by: view(2, auditN: 13)) == 7)
    #expect(workspace.entriesLost(by: view(2, auditN: 20)) == 0)
    // The backup holds more than this device had ever seen.
    #expect(workspace.entriesLost(by: view(2, auditN: 25)) == nil)
  }

  @Test func aNewDeviceCannotTellWhatIsGone() async throws {
    let workspace = try await open()
    #expect(workspace.entriesLost(by: view(2)) == nil)
  }

  @Test func theRestoreShowsTheCurrentPauseEvenAfterSettingsChange() async throws {
    let workspace = try await open()
    await daemon.cameBack(view(2))
    await daemon.set { $0.isPaused = false }
    #expect(try await workspace.restore()?.paused == false)
    #expect(try await workspace.restore()?.seen == false)
  }

  @Test func aResumeIsTakenOnlyAfterThisRestoreWasRead() async throws {
    let workspace = try await open()
    await daemon.cameBack(view(2))
    #expect(try await workspace.restore() == view(2))
    do {
      try await resume(workspace)
      Issue.record("it went on")
    } catch DaemonError.refused(let body) {
      #expect(body.asksToReadRestore && !body.waitsForDevices)
    }
    let read = { (id: Int64) in
      try await workspace.now(
        Mutation(kind: .other, route: "POST /restore/seen", body: ["restore": .integer(id)]))
    }
    await #expect(throws: DaemonError.self) { try await read(1) }
    #expect(await daemon.restored?.seen == false)
    _ = try await read(2)
    #expect(try await workspace.restore()?.seen == true)
    try await resume(workspace)
    #expect(try await workspace.restore()?.paused == false)
  }
}

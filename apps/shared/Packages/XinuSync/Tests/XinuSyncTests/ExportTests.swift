import Foundation
import Testing
import XinuProtocol
import XinuSigning
import XinuStore

@testable import XinuSync

/// The sealed file of an export on its way to this device (part 5 of L34).
@MainActor @Suite struct ExportTests {
  private let daemon = FakeDaemon()

  private func opened(_ sha: Sha256? = nil) async throws -> (Workspace, ExportState) {
    let device = try await Device(daemon, id: "dev_01JZ0000000000000000000001")
    let workspace = try await device.open()
    let bytes = await daemon.exports.bytes
    let export = ExportState(
      id: "exp_1", space: "work", at: 1, state: .ready, size: bytes.count,
      sha256: sha ?? sha256Hex(bytes), leftOut: [])
    await daemon.turn { $0.exports.all = [export] }
    return (workspace, export)
  }

  @Test func itComesUnderItsNameAndWhole() async throws {
    let (workspace, export) = try await opened()
    #expect(try await workspace.exports() == [export])
    let url = try await workspace.fetch(export, named: "Xinu Work.tar.age")
    #expect(url.lastPathComponent == "Xinu Work.tar.age")
    let bytes = await daemon.exports.bytes
    #expect(try Data(contentsOf: url) == bytes)
    #expect(try await workspace.digest(ofFileAt: url) == export.sha256)
    try await workspace.saved(export, as: try #require(export.sha256))
    #expect(try await workspace.exports().first?.state == .saved)
  }

  /// The Mac says one digest in the state and gives other bytes.
  @Test func otherBytesAreRefused() async throws {
    let (workspace, export) = try await opened(sha256Hex(Data("another".utf8)))
    await #expect(throws: WorkspaceError.wrongBytes) {
      try await workspace.fetch(export, named: "Xinu Work.tar.age")
    }
  }

  @Test func aFileOfSeveralPiecesHasOneDigest() async throws {
    let (workspace, _) = try await opened()
    let bytes = Data((0..<2_500_000).map { UInt8(truncatingIfNeeded: $0 &* 31) })
    let url = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try bytes.write(to: url)
    defer { try? FileManager.default.removeItem(at: url) }
    #expect(try await workspace.digest(ofFileAt: url) == sha256Hex(bytes))
  }

  @Test func theReasonOfARefusalIsKnown() async throws {
    let (workspace, export) = try await opened()
    await daemon.turnExport { $0.state = .making }
    do {
      try await workspace.saved(export, as: try #require(export.sha256))
      Issue.record("it was taken")
    } catch DaemonError.refused(let body) { #expect(body.exportRefusal == .notReady) }
    let other = ErrorBody(code: .conflict, message: "", retryable: false)
    #expect(other.exportRefusal == nil)
  }
}

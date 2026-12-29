import Foundation
import Synchronization
import Testing
import XinuProtocol
import XinuSigning
import XinuStore

@testable import XinuSync

/// A file that breaks off on its way to this device goes on where it stopped, as when the phone leaves the Wi-Fi.
@MainActor @Suite(.closesFirst) struct DownloadResume {
  private let file = Data((0..<900_000).map { UInt8(truncatingIfNeeded: ($0 &* 31) >> 5) })

  private func opened(_ line: BreakingLine, _ daemon: FakeDaemon) async throws -> Workspace {
    await daemon.keep(file)
    return try await Device(daemon, id: "dev_1", way: line).open()
  }

  @Test func previewMovesToMobile() async throws {
    let daemon = FakeDaemon()
    let large = Data(repeating: 5, count: SyncEngine.largestUnaskedCostly + 1)
    await daemon.keep(large)
    let line = BreakingLine(daemon.transport, breaks: [100_000], goesMobile: true)
    let workspace = try await opened(line, daemon)
    let sha = sha256Hex(large)
    await #expect(throws: AnswerTooLarge.self) { try await workspace.unaskedBlob(sha) }
    #expect(workspace.store.file(sha) == nil)
    #expect(try await workspace.blob(sha) == large)
    await workspace.close()
  }

  @Test func eachByteComesOnce() async throws {
    let daemon = FakeDaemon()
    let line = BreakingLine(daemon.transport, breaks: [100_000, 0, 1, 300_000])
    let workspace = try await opened(line, daemon)
    #expect(try await workspace.blob(sha256Hex(file)) == file)
    #expect(line.asked == [nil, 100_000, 100_000, 100_001, 400_001])
    await workspace.close()
  }

  /// A host that knows nothing of this gives the whole file each time.
  @Test func aHostWithoutItGivesTheWholeOnceMore() async throws {
    let daemon = FakeDaemon()
    let line = BreakingLine(daemon.transport, breaks: [100_000, 50_000], givesRest: false)
    let workspace = try await opened(line, daemon)
    #expect(try await workspace.blob(sha256Hex(file)) == file)
    #expect(line.asked.count == 3)
    await workspace.close()
  }

  /// The first part is of another file. The signature for the whole does not fit then.
  @Test func aRestThatDoesNotFitIsRefused() async throws {
    let daemon = FakeDaemon()
    let line = BreakingLine(daemon.transport, breaks: [100_000], changes: true)
    let workspace = try await opened(line, daemon)
    let sha = sha256Hex(file)
    await #expect(throws: DaemonError.notVerified) { try await workspace.blob(sha) }
    #expect(workspace.store.file(sha) == nil)
    await workspace.close()
  }

  @Test func itEndsWhenNothingMoreComes() async throws {
    let daemon = FakeDaemon()
    let line = BreakingLine(
      daemon.transport, breaks: [100_000] + Array(repeating: 0, count: 2 * SyncEngine.fileTries))
    let workspace = try await opened(line, daemon)
    let sha = sha256Hex(file)
    await #expect(throws: TransportError.hostSilent) { try await workspace.blob(sha) }
    #expect(line.asked.count == 1 + SyncEngine.fileTries)
    await workspace.close()
  }
}

/// Breaks off each file after so many bytes, one number for each time that it is asked for.
private final class BreakingLine: Transport {
  private let inner: any Transport
  private let givesRest: Bool
  private let changes: Bool
  private let goesMobile: Bool
  var isCostly: Bool { goesMobile && !asked.isEmpty }
  private let state: Mutex<(breaks: [Int], asked: [Int?])>

  init(
    _ inner: any Transport, breaks: [Int], givesRest: Bool = true, changes: Bool = false,
    goesMobile: Bool = false
  ) {
    self.goesMobile = goesMobile
    self.inner = inner
    self.givesRest = givesRest
    self.changes = changes
    state = Mutex((breaks, []))
  }

  /// From which byte the file was asked for, each time.
  var asked: [Int?] { state.withLock { $0.asked } }

  var path: PathState { inner.path }
  var pathChanges: AsyncStream<PathState> { inner.pathChanges }
  func send(_ request: WireRequest) async throws -> WireAnswer { try await inner.send(request) }
  func open(_ request: WireRequest) async throws -> any Socket { try await inner.open(request) }

  func fetch(_ request: WireRequest, to file: BodyFile) async throws -> WireAnswer {
    let range = request.headers["Range"]
    let end = state.withLock { state in
      state.asked.append(range.flatMap { Int($0.dropFirst("bytes=".count).dropLast()) })
      return state.breaks.isEmpty ? nil : state.breaks.removeFirst()
    }
    var request = request
    if !givesRest { request.headers["Range"] = nil }
    let answer = try await inner.send(request)
    file.begins(answer.status)
    var body = answer.body
    if let end {
      body = body.prefix(end)
      if changes { body = Data(body.map { $0 ^ 1 }) }
    }
    if let limit = request.largestAnswer, body.count > limit {
      throw AnswerTooLarge(size: body.count)
    }
    try file.write(body)
    if end != nil { throw TransportError.hostSilent }
    return WireAnswer(status: answer.status, headers: answer.headers, body: Data())
  }
}

import Foundation
import Synchronization
import Testing
import XinuProtocol
import XinuSigning
import XinuStore

@testable import XinuSync

/// The second lock (SEC-349). The link lets nobody in between, and if somebody were there all the same, the app still
/// believes only what the pinned key of the daemon signed for the very question it asked.
@MainActor @Suite struct LyingWay {
  private let file = Data("the plan of the garden".utf8)

  @Test func aChangedAnswerIsNotTaken() async throws {
    try await isRefused { genuine, _ in
      var body = genuine.body
      body[body.startIndex] ^= 1
      return WireAnswer(status: genuine.status, headers: genuine.headers, body: body)
    }
  }

  @Test func aGenuineAnswerToAnEarlierQuestionIsNotTaken() async throws {
    try await isRefused { _, earlier in earlier }
  }

  @Test func theWordForAnotherStatusIsNotTaken() async throws {
    try await isRefused { genuine, _ in
      WireAnswer(status: 201, headers: genuine.headers, body: genuine.body)
    }
  }

  private func isRefused(
    _ lie: @escaping @Sendable (_ genuine: WireAnswer, _ earlier: WireAnswer) -> WireAnswer
  ) async throws {
    let daemon = FakeDaemon()
    await daemon.keep(file)
    let liar = Liar(daemon.transport)
    let device = try await Device(daemon, id: "dev_1", way: liar)
    let workspace = try await device.open()
    let sha = sha256Hex(file)

    // The first answer is kept back, so that it can be given again.
    liar.says { _, _ in nil }
    await #expect(throws: TransportError.hostSilent) { try await workspace.blob(sha) }
    liar.says(lie)
    await #expect(throws: DaemonError.notVerified) { try await workspace.blob(sha) }
    #expect(workspace.store.file(sha) == nil)

    liar.says { genuine, _ in genuine }
    #expect(try await workspace.blob(sha) == file)
    await workspace.close()
  }
}

/// Stands between the app and the daemon and reads everything. It lies about files alone.
private final class Liar: Transport {
  typealias Lie = @Sendable (_ genuine: WireAnswer, _ earlier: WireAnswer) -> WireAnswer?
  private struct State {
    var lie: Lie = { genuine, _ in genuine }
    var earlier: WireAnswer?
  }
  private let inner: any Transport
  private let state = Mutex(State())

  init(_ inner: any Transport) { self.inner = inner }

  func says(_ lie: @escaping Lie) { state.withLock { $0.lie = lie } }

  var path: PathState { inner.path }
  var pathChanges: AsyncStream<PathState> { inner.pathChanges }

  func send(_ request: WireRequest) async throws -> WireAnswer {
    let genuine = try await inner.send(request)
    guard request.path.contains("/blobs/") else { return genuine }
    let said = state.withLock {
      let earlier = $0.earlier ?? genuine
      $0.earlier = earlier
      return $0.lie(genuine, earlier)
    }
    guard let said else { throw TransportError.hostSilent }
    return said
  }

  func open(_ request: WireRequest) async throws -> any Socket { try await inner.open(request) }
}

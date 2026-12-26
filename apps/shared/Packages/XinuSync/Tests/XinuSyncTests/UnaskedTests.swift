import Foundation
import Network
import Testing
import XinuProtocol
import XinuSigning

@testable import XinuSync

/// What a screen loads without a tap stays small, above all where each byte costs the owner something.
@MainActor @Suite struct UnaskedTests {
  @Test func aLargeFileWaitsForATap() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let daemon = FakeDaemon()
    let (small, middle) = (Data(count: 4_000_000), Data(count: 6_000_000))
    let large = Data(count: 26_000_000)
    for data in [small, middle, large] { await daemon.keep(data) }
    let workspace = try await Device(
      daemon, id: "dev_1", mirror: FolderVault(folder: folder)
    ).open()
    daemon.way.isCostly = true
    #expect(try await workspace.unaskedBlob(sha256Hex(small)) == small)
    await #expect(throws: AnswerTooLarge(size: middle.count)) {
      try await workspace.unaskedBlob(sha256Hex(middle))
    }
    daemon.way.isCostly = false
    #expect(try await workspace.unaskedBlob(sha256Hex(middle)) == middle)
    await #expect(throws: AnswerTooLarge(size: large.count)) {
      try await workspace.unaskedBlob(sha256Hex(large))
    }
    #expect(try await workspace.blob(sha256Hex(large)) == large)
    // It is on this device now, so showing it costs nothing.
    #expect(try await workspace.unaskedBlob(sha256Hex(large)) == large)
    await workspace.close()
  }

  /// A slow line is full of what the talk loads by itself, and a tap waits for none of it (FP-21).
  @Test func aTappedPictureDoesNotWaitBehindPreviews() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let daemon = FakeDaemon()
    let previews = (0..<10).map { Data("preview \($0)".utf8) }
    let tapped = Data("tapped".utf8)
    for data in previews + [tapped] { await daemon.keep(data) }
    let workspace = try await Device(
      daemon, id: "dev_1", mirror: FolderVault(folder: folder)
    ).open()
    await daemon.turn { $0.holds = "/blobs/" }
    func asked() async -> [String] {
      await daemon.seen.map(\.path).filter { $0.hasPrefix("/blobs/") }
    }
    let loads = previews.map { data in
      Task { try await workspace.unaskedBlob(sha256Hex(data)) }
    }
    try await eventually("no more previews go") { await workspace.engine.transfers.waiting == 3 }
    try await eventually("seven are asked for") { await asked().count == 7 }
    let tap = Task { try await workspace.blob(sha256Hex(tapped)) }
    try await eventually("the tapped one is asked for") {
      await asked().last == "/blobs/\(sha256Hex(tapped))"
    }
    await daemon.letGo()
    #expect(try await tap.value == tapped)
    for (load, data) in zip(loads, previews) { #expect(try await load.value == data) }
    await workspace.close()
  }

  #if os(macOS)
    /// Over real HTTP. The first answer names a size and sends one byte, so only its head
    /// can have ended the wait.
    @Test func nothingButTheHeadOfALargeAnswerIsLoaded() async throws {
      let server = try await OneAnswer("content-length: 60000000\r\n\r\n%")
      await #expect(throws: AnswerTooLarge(size: 60_000_000)) {
        try await server.ask(atMost: 5_000_000)
      }
      let small = try await OneAnswer("content-length: 5\r\n\r\nhello")
      #expect(try await small.ask(atMost: 5).body == Data("hello".utf8))
      // Without a size in its head it ends at the byte that is one too many.
      let silent = try await OneAnswer("connection: close\r\n\r\nhello")
      await #expect(throws: AnswerTooLarge(size: 5)) { try await silent.ask(atMost: 4) }
    }

    /// A server on this machine that says the same to everybody.
    private final class OneAnswer: Sendable {
      private let listener: NWListener
      private let transport: URLSessionTransport

      init(_ rest: String) async throws {
        listener = try NWListener(using: .tcp)
        let queue = DispatchQueue(label: "answer")
        listener.newConnectionHandler = { connection in
          connection.start(queue: queue)
          connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { _, _, _, _ in
            connection.send(
              content: Data("HTTP/1.1 200 OK\r\ncontent-type: application/pdf\r\n\(rest)".utf8),
              completion: .idempotent)
          }
        }
        let (states, continuation) = AsyncStream.makeStream(of: NWListener.State.self)
        listener.stateUpdateHandler = { continuation.yield($0) }
        listener.start(queue: queue)
        for await state in states where state == .ready { break }
        let port = try #require(listener.port)
        transport = try #require(URLSessionTransport(host: "127.0.0.1:\(port.rawValue)"))
      }

      deinit { listener.cancel() }

      func ask(atMost limit: Int) async throws -> WireAnswer {
        var request = WireRequest(method: "GET", path: "/v1/blobs/x", headers: [:], body: Data())
        request.largestAnswer = limit
        return try await transport.send(request)
      }
    }
  #endif
}

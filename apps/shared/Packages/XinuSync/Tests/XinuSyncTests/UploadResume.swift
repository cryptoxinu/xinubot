import Foundation
import Network
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSigning
import XinuStore

@testable import XinuSync

/// A transfer that breaks off begins again by itself, and ends in one file and one message (L48, rule 6).
@MainActor @Suite struct UploadResume {
  @Test func threeHundredCutsLoseAndDoubleNothing() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    await daemon.turn { daemon in
      daemon.line.cuts = (0..<300).map { [0.1, 0.5, 0.99][$0 % 3] }
      daemon.lostRoutes = ["/messages": 5, "/blobs": 5]
    }
    var sent: [[MessageBlock]] = []
    for message in 0..<20 {
      var blocks: [MessageBlock] = []
      for file in 0..<3 {
        blocks.append(
          .attachment(
            try await workspace.attach(
              Data("\(message) \(file)".utf8), name: "\(file).jpg", mediaType: "image/jpeg")))
      }
      sent.append(blocks)
      try await workspace.send(blocks, in: thread)
    }
    let end = ContinuousClock.now + .seconds(60)
    while await daemon.messages.count < 20, ContinuousClock.now < end {
      try await Task.sleep(for: .milliseconds(20))
    }
    #expect(await daemon.messages.map(\.blocks) == sent)
    #expect(await daemon.line.cuts.isEmpty)
    #expect(await daemon.uploads == 60)
    try await eventually("nothing waits") { try await workspace.store.outbox().isEmpty }
    await workspace.close()
  }

  #if os(macOS)
    /// Over real HTTP: a line that is cut at some part of the file, and then holds.
    @Test(arguments: [0.1, 0.5, 0.99])
    func theCarrierSaysThatItWasCutAndThenBringsAllOfIt(part: Double) async throws {
      let bytes = Data((0..<3_000_000).map { UInt8(truncatingIfNeeded: $0 &* 31) })
      let file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      try bytes.write(to: file)
      defer { try? FileManager.default.removeItem(at: file) }
      let server = try await CuttingServer(after: Int(Double(bytes.count) * part))
      let transport = try #require(URLSessionTransport(host: "127.0.0.1:\(server.port)"))
      let shares = Mutex<[Double]>([])
      func bring(_ nonce: String) async throws -> (answer: WireAnswer, nonce: String) {
        try await transport.upload(
          WireRequest(method: "POST", path: "/v1/blobs", headers: [:], body: Data()), .disk(file),
          name: "a", nonce: nonce
        ) { share in shares.withLock { $0.append(share) } }
      }
      await #expect(throws: TransportError.hostSilent) { try await bring("one") }
      let (answer, nonce) = try await bring("two")
      #expect(answer.status == 201 && nonce == "two")
      #expect(server.taken.withLock { $0 } == [sha256Hex(bytes)])
      #expect(shares.withLock { $0.last } == 1)
    }

    /// Reads one request on each connection. The first is closed after so many bytes of its body.
    private final class CuttingServer: Sendable {
      let taken = Mutex<[String]>([])
      private let isCut = Mutex(false)
      private let listener: NWListener
      private let limit: Int
      let port: UInt16

      init(after limit: Int) async throws {
        self.limit = limit
        listener = try NWListener(using: .tcp)
        let (ready, isReady) = AsyncStream<Void>.makeStream()
        let listener = listener
        listener.stateUpdateHandler = { if case .ready = $0 { isReady.finish() } }
        let handler = Mutex<(@Sendable (NWConnection) -> Void)?>(nil)
        listener.newConnectionHandler = { connection in handler.withLock { $0 }?(connection) }
        listener.start(queue: DispatchQueue(label: "cutting"))
        for await _ in ready {}
        port = listener.port?.rawValue ?? 0
        handler.withLock { $0 = { [weak self] in self?.take($0) } }
      }

      deinit { listener.cancel() }

      private func take(_ connection: NWConnection) {
        connection.start(queue: DispatchQueue(label: "cutting.line"))
        let cuts = isCut.withLock { cut in
          defer { cut = true }
          return !cut
        }
        read(connection, Data(), cuts)
      }

      private func read(_ connection: NWConnection, _ before: Data, _ cuts: Bool) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 16) {
          [weak self] data, _, isEnd, error in
          guard let self, error == nil, !isEnd || data != nil else { return connection.cancel() }
          let all = before + (data ?? Data())
          guard let head = all.range(of: Data("\r\n\r\n".utf8)) else {
            return read(connection, all, cuts)
          }
          let body = all[head.upperBound...]
          if cuts, body.count >= limit { return connection.forceCancel() }
          let text = String(decoding: all[..<head.lowerBound], as: UTF8.self).lowercased()
          let size =
            text.split(separator: "\r\n").first { $0.hasPrefix("content-length:") }
            .flatMap { Int($0.dropFirst(15).trimmingCharacters(in: .whitespaces)) } ?? 0
          guard body.count >= size else { return read(connection, all, cuts) }
          taken.withLock { $0.append(sha256Hex(Data(body))) }
          let answer = "HTTP/1.1 201 Created\r\ncontent-length: 2\r\n\r\n{}"
          connection.send(
            content: Data(answer.utf8),
            completion: .contentProcessed { _ in connection.cancel() })
        }
      }
    }
  #endif
}

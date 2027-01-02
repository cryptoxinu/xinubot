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
@MainActor @Suite(.closesFirst) struct UploadResume {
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

  /// Twelve megabytes that go in three parts, each with other bytes.
  private static let large = Data(
    (0..<12_000_000).map { UInt8(truncatingIfNeeded: ($0 &* 31 >> 7) ^ ($0 >> 20)) })

  private func partsOfLarge() -> [Sha256] {
    stride(from: 0, to: Self.large.count, by: Store.partSize).map {
      sha256Hex(Self.large[$0..<min($0 + Store.partSize, Self.large.count)])
    }
  }

  /// One part breaks off, the answer to the joining is lost, and each part still goes once.
  @Test func aLargeFileGoesInPartsAndOnlyTheMissingOneGoesAgain() async throws {
    let folder = Opened.folder()
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    await daemon.turn { daemon in
      daemon.line.cuts = [0.5]
      daemon.lostRoutes = ["/blobs/join": 1]
    }
    let file = try await workspace.attach(
      Self.large, name: "large.pdf", mediaType: "application/pdf")
    try await workspace.send([.attachment(file)], in: thread)
    try await eventually("it arrives") { await daemon.messages.count == 1 }
    #expect(await daemon.taken.sorted() == partsOfLarge().sorted())
    #expect(await daemon.line.begun == 4)
    #expect(await daemon.blob(file.blob) == Self.large)
    #expect(await daemon.uploads == 1)
    #expect(await daemon.parts.isEmpty, "no part is left")
    try await eventually("nothing waits") { try await workspace.store.outbox().isEmpty }
    await workspace.close()
  }

  /// The app is ended with one part missing, and starts again away from home. What is there does not cost data again.
  @Test func afterARestartOnMobileDataOnlyTheMissingPartGoes() async throws {
    let folder = Opened.folder()
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(
      daemon, id: "dev_1", mirror: FolderVault(folder: folder), clock: StoppedClock())
    let workspace = try await device.open()
    await daemon.turn { $0.line.cuts = [0.5] }
    let file = try await workspace.attach(
      Self.large, name: "large.pdf", mediaType: "application/pdf")
    try await workspace.send([.attachment(file)], in: thread)
    try await eventually("two parts are up") {
      let names = partsOfLarge()
      return try await workspace.store.areUp(names, at: Date().millis).count == 2
    }
    await workspace.close()
    let before = await daemon.taken

    daemon.way.isCostly = true
    let later = try await device.relaunched().open()
    try await eventually("it arrives") { await daemon.messages.count == 1 }
    let after = await daemon.taken.dropFirst(before.count)
    #expect(before.count == 2 && after.count == 1)
    #expect(Set(before + after) == Set(partsOfLarge()))
    #expect(await daemon.blob(file.blob) == Self.large)
    await later.close()
  }

  /// The phone locks itself behind the owner, and from then on nothing new can be signed. So all of a film has begun by
  /// then, and the system goes on with it (FP-20).
  @Test func allOfAFilmIsUnderWayWhereTheSystemCarriesItOn() async throws {
    let folder = Opened.folder()
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    await daemon.turn { $0.line.isHeld = true }
    daemon.way.carriesOn = true
    let workspace = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
      .open()
    let file = try await workspace.attach(film(0), name: "0.mov", mediaType: "video/quicktime")
    try await workspace.send([.attachment(file)], in: thread)
    try await eventually("all ten parts are on their way") { await daemon.line.begun == 10 }
    await daemon.letFilesGo()
    try await eventually("it arrives") { await daemon.messages.count == 1 }
    #expect(await daemon.line.most == 10)
    await workspace.close()
  }

  @Test func onlyASessionOfTheSystemCarriesOn() throws {
    let copies = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let system = UploadCarrier(system: .ephemeral, copies: copies)
    #expect(try #require(URLSessionTransport(host: "mac.example.net", carrier: system)).carriesOn)
    #expect(try !#require(URLSessionTransport(host: "mac.example.net")).carriesOn)
  }

  /// Fourteen parts wait, and each is signed when it leaves: a signature counts for a minute (FP-14). The films of the
  /// tests of the link have seventy; here so many would hold up all other tests.
  @Test func sevenFilmsLeaveAFewPartsAtATimeAndStandInNobodysWay() async throws {
    let folder = Opened.folder()
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let shown = Data("a picture of another device".utf8)
    await daemon.turn { daemon in
      daemon.line.isHeld = true
      daemon.keep(shown)
    }
    let workspace = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
      .open()
    var films: [MessageBlock] = []
    for number in 0..<7 {
      films.append(
        .attachment(
          try await workspace.attach(
            film(number, size: 8_000_000), name: "\(number).mov", mediaType: "video/quicktime")))
    }
    try await workspace.send(films, in: thread)
    try await eventually("they are on their way") {
      await daemon.line.begun == Transfers.Room.link.up
    }
    #expect(try await workspace.blob(sha256Hex(shown)) == shown)

    let freed = Date().millis
    await daemon.turn { daemon in
      daemon.letFilesGo()
      daemon.line.isHeld = true
    }
    try await eventually("the next ones begin") {
      await daemon.line.begun == 2 * Transfers.Room.link.up
    }
    #expect(await daemon.line.most == Transfers.Room.link.up)
    #expect(await daemon.line.signedAt.dropFirst(Transfers.Room.link.up).allSatisfy { $0 >= freed })
    await daemon.turn { daemon in
      daemon.unreachable = .hostSilent
      daemon.letFilesGo()
    }
    await workspace.close()
  }

  /// Ten parts when it is as large as it may be. No two of all films are the same.
  private func film(_ number: Int, size: Int = 49_000_000) -> Data {
    var data = Data(count: size)
    for (part, start) in stride(from: 0, to: data.count, by: Store.partSize).enumerated() {
      data[start] = UInt8(number * 10 + part + 1)
    }
    return data
  }

  /// The parts count as up, so only the joining would be asked for again and again (FP-18).
  @Test func aJoinThatWasRefusedIsRepairedBySendingAgain() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    await daemon.turn {
      $0.refusals["/blobs/join"] = ErrorBody(
        code: .invalidFile, message: "other bytes", retryable: false)
    }
    let file = try await workspace.attach(
      Self.large, name: "large.pdf", mediaType: "application/pdf")
    try await workspace.send([.attachment(file)], in: thread)
    try await eventually("it is refused") {
      try await workspace.store.outbox().first?.state == .refused
    }
    #expect(try await workspace.store.areUp(partsOfLarge(), at: Date().millis).isEmpty)
    await daemon.turn { $0.refusals = [:] }
    let item = try #require(try await workspace.store.outbox().first)
    try await workspace.outbox.resend(item.id)
    try await eventually("it arrives") { await daemon.messages.count == 1 }
    #expect(await daemon.blob(file.blob) == Self.large)
    #expect(await daemon.line.begun == 6)
    await workspace.close()
  }

  @Test func aHostThatHasNoPartsGetsTheFileWhole() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    await daemon.turn {
      $0.refusals["/blobs/parts"] = ErrorBody(code: .notFound, message: "", retryable: false)
    }
    let file = try await workspace.attach(
      Self.large, name: "large.pdf", mediaType: "application/pdf")
    try await workspace.send([.attachment(file)], in: thread)
    try await eventually("it arrives") { await daemon.messages.count == 1 }
    #expect(await daemon.taken == [file.blob])
    await workspace.close()
  }

  #if os(macOS)
    /// The system ends a transfer, and the app is ended before anybody could take the answer. The next start finds it.
    @Test func anAnswerThatNobodyTookIsThereAfterTheAppWasEnded() async throws {
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      defer { try? FileManager.default.removeItem(at: folder) }
      let bytes = Data((0..<3_000_000).map { UInt8(truncatingIfNeeded: $0 &* 31) })
      let file = folder.appending(path: "file")
      try bytes.write(to: file)
      let range = 1_000_000..<2_500_000
      let copies = folder.appending(path: "copies")
      let server = try await CuttingServer(after: .max)
      func bring(_ carrier: UploadCarrier, _ nonce: String) async throws -> String {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(server.port)/v1/blobs")!)
        request.httpMethod = "POST"
        return try await carrier.carry(
          request, .slice(file, range), name: "large-1", nonce: nonce, share: { _ in }
        ).nonce
      }
      // A session of the app plays the one of the system, which a test cannot have.
      let before = UploadCarrier(system: .ephemeral, copies: copies)
      let waiting = Task { try await bring(before, "one") }
      waiting.cancel()
      _ = await waiting.result
      try await eventually("the answer is on the disk, and the copy is gone") {
        try FileManager.default.contentsOfDirectory(atPath: copies.path) == ["large-1.answer"]
      }

      let after = UploadCarrier(system: .ephemeral, copies: copies)
      #expect(try await bring(after, "two") == "one")
      #expect(server.taken.withLock { $0 } == [sha256Hex(bytes[range])])
      // The store has noted it, so nothing of it stays.
      await after.end("large")
      #expect(try FileManager.default.contentsOfDirectory(atPath: copies.path).isEmpty)
      #expect(try await bring(after, "three") == "three")
    }

    /// Hands on what the session tells, and says when the carrier knows the end. The state of a task says so earlier.
    private final class Teller: NSObject, URLSessionDataDelegate {
      let hasTold = Mutex(false)
      private let carrier: UploadCarrier
      init(_ carrier: UploadCarrier) { self.carrier = carrier }

      func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data
      ) { carrier.urlSession(session, dataTask: dataTask, didReceive: data) }

      func urlSession(
        _ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?
      ) {
        carrier.urlSession(session, task: task, didCompleteWithError: error)
        hasTold.withLock { $0 = true }
      }
    }

    /// A transfer that was begun before the app was ended tells its answer to a carrier that knows nothing of it (FP-3).
    @Test func theAnswerToATransferOfTheAppBeforeIsWhole() async throws {
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      defer { try? FileManager.default.removeItem(at: folder) }
      let server = try await CuttingServer(after: .max)
      let carrier = UploadCarrier(system: .ephemeral, copies: folder)
      var request = URLRequest(url: URL(string: "http://127.0.0.1:\(server.port)/v1/blobs")!)
      request.httpMethod = "POST"
      let teller = Teller(carrier)
      let session = URLSession(configuration: .ephemeral, delegate: teller, delegateQueue: nil)
      defer { session.invalidateAndCancel() }
      let task = session.uploadTask(with: request, from: Data("some bytes".utf8))
      task.taskDescription = #"{"name":"a","nonce":"one"}"#
      task.resume()
      try await eventually("the carrier knows the end") { teller.hasTold.withLock { $0 } }
      let (answer, nonce) = try await carrier.carry(
        request, .memory(Data("some bytes".utf8)), name: "a", nonce: "two", share: { _ in })
      #expect(nonce == "one" && answer.status == 201 && answer.body == Data("{}".utf8))
      #expect(server.taken.withLock { $0.count } == 1)
    }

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

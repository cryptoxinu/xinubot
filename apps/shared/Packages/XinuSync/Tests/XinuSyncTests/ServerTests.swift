#if os(macOS)
  import CryptoKit
  import Foundation
  import Synchronization
  import Testing
  import XinuPlatform
  import XinuProtocol
  import XinuSecurity
  import XinuSigning
  import XinuStore
  import XinuVerify

  @testable import XinuSync

  /// The command that starts a server, such as `node daemon/test/support/mac-server.ts`. It takes `--data` and
  /// `--port`, and prints a pairing code for each line `pair` on its input.
  private let command = ProcessInfo.processInfo.environment["XINU_SERVER"]?
    .split(separator: " ").map(String.init)

  /// The client over real HTTP and WebSockets, against a server in another process.
  @MainActor @Suite(.enabled(if: command != nil)) struct AgainstAServer {
    @Test func itPairsAndNothingIsLostOrDoubled() async throws {
      let server = try Server()
      defer { server.stop() }
      let cuts = Cuts()
      let app = App(cuts)
      let workspace = try await app.pair(.first, try await server.code())
      let talk = try await workspace.newThread(bot: "primary", space: "work").id
      await workspace.pauseSync()
      await workspace.resumeSync()
      let sent = (0..<30).map { "message \($0)" }
      for (n, text) in sent.enumerated() {
        if n % 3 == 0 { cuts.loseAnswer() }
        if n % 7 == 0 { cuts.closeAll() }
        try await workspace.send([.text(TextBlock(text: text, inputKind: .typed))], in: talk)
      }
      try await soon("all of it is there, once and in order") {
        let waiting = try await workspace.store.outbox()
        return try await workspace.texts(talk, of: .owner) == sent && waiting.isEmpty
      }
      cuts.loseAnswer()
      let other = try await workspace.newThread(bot: "primary", space: "work").id
      let page: SyncPage = try await workspace.engine.daemon.get("/sync?after=0&epoch=1")
      #expect(page.events.compactMap(\.madeThread) == [talk, other])
      await workspace.close()
    }

    @Test func filesAndTheOwnersStateArriveOnASecondDevice() async throws {
      let server = try Server()
      defer { server.stop() }
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      defer { try? FileManager.default.removeItem(at: folder) }
      let first = try await App(Cuts(), mirror: FolderVault(folder: folder))
        .pair(.first, try await server.code())
      let talk = try await first.newThread(bot: "primary", space: "work").id
      let data = invented(bytes: 3_000_000)
      let file = try await first.attach(data, name: "film.mov", mediaType: "video/quicktime")
      try await first.send([.attachment(file)], in: talk)
      await first.ownerState.type(unsent("half a thought"), in: talk)
      let second = try await App(Cuts()).pair(.first, try await server.code())
      try await soon("the message") {
        try await !second.store.thread(talk, limit: 10).messages.isEmpty
      }
      #expect(try await second.blob(file.blob) == data)
      try await soon("the unsent text") {
        try await second.store.composer(talk).text.text == "half a thought"
      }
      await first.close()
      await second.close()
    }

    @Test func twelveFilesOverABadLineAreOneMessage() async throws {
      let server = try Server()
      defer { server.stop() }
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      defer { try? FileManager.default.removeItem(at: folder) }
      let cuts = Cuts()
      let first = try await App(cuts, mirror: FolderVault(folder: folder))
        .pair(.first, try await server.code())
      let talk = try await first.newThread(bot: "primary", space: "work").id
      var blocks: [MessageBlock] = []
      var contents: [Data] = []
      for number in 0..<12 {
        let data = Data("file \(number) ".utf8) + Data(repeating: UInt8(number), count: 300_000)
        contents.append(data)
        blocks.append(
          .attachment(
            try await first.attach(data, name: "\(number).pdf", mediaType: "application/pdf")))
      }
      for _ in 0..<5 { cuts.loseAnswer() }
      try await first.send(blocks, in: talk)
      cuts.closeAll()
      try await soon("nothing waits") { try await first.store.outbox().isEmpty }
      #expect(!cuts.isLost(), "each lost answer was met")

      let second = try await App(Cuts()).pair(.first, try await server.code())
      func arrived() async throws -> [[MessageBlock]] {
        try await second.store.thread(talk, limit: 50).messages
          .filter { $0.role == .owner }.map(\.blocks)
      }
      try await soon("one message with all of them") { try await arrived() == [blocks] }
      for (block, data) in zip(blocks, contents) {
        guard case .attachment(let file) = block else { continue }
        #expect(try await second.blob(file.blob) == data)
      }
      await first.close()
      await second.close()
    }

    /// The process of the app is killed when three of five parts are up. The next one brings the other two.
    @Test func aKillBetweenThePartsOfALargeFileCostsNothing() async throws {
      let server = try Server()
      defer { server.stop() }
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      defer { try? FileManager.default.removeItem(at: folder) }
      let code = try await server.code()
      await #expect(processExitsWith: .signal(SIGKILL)) {
        [path = folder.path as String, code = code as String] in
        try await sendUntilKilled(URL(filePath: path), code)
      }

      let cuts = Cuts()
      let kept = try JSONDecoder().decode(
        KeptPairing.self, from: Data(contentsOf: folder.appending(path: "pairing")))
      let app = try App(cuts, mirror: FolderVault(folder: folder), as: kept)
      await app.client.start()
      guard case .open(let first) = app.client.phase else { throw CancellationError() }
      try await soon("nothing waits") { try await first.store.outbox().isEmpty }
      let sha = sha256Hex(largeFile)
      #expect(cuts.brought.count == 2)
      #expect(cuts.brought.allSatisfy { $0.hasPrefix(sha + "-") }, "parts, and not the file")

      let second = try await App(Cuts()).pair(.first, try await server.code())
      try await soon("one message") {
        try await second.store.thread(kept.talk, limit: 50).messages.filter { $0.role == .owner }
          .map(\.blocks.count) == [1]
      }
      #expect(try await second.blob(sha) == largeFile)
      await first.close()
      await second.close()
    }

    /// The real policy asks, and takes a permission only for what it offered: "for this task" names the task (rule 15).
    @Test(arguments: [ApprovalDecision.once, .task, .always])
    func aPermissionIsTakenAsItWasOffered(decision: ApprovalDecision) async throws {
      let server = try Server(asks: true)
      defer { server.stop() }
      let workspace = try await App(Cuts()).pair(.first, try await server.code())
      let talk = try await workspace.newThread(bot: "primary", space: "personal").id
      func ask() async throws {
        try await workspace.send([.text(TextBlock(text: "post it", inputKind: .typed))], in: talk)
      }
      func content() async throws -> ThreadContent { try await workspace.store.thread(talk) }

      try await ask()
      try await soon("it asks") { try await content().cards.contains { $0.kind == "approval" } }
      let card = try #require(try await content().cards.first { $0.kind == "approval" })
      let approval = try verify(card)
      #expect(
        approval.choices.contains(decision), "\(approval.rule), on the floor: \(approval.floor)")
      try await workspace.decide(
        approval, decision, reason: "Post it", thread: talk, card: card.id)
      try await soon("it was done") {
        let now = try await content()
        let waiting = try await workspace.store.outbox()
        return now.cards.allSatisfy { $0.state == .resolved } && waiting.isEmpty
          && now.actions[approval.actionId] == .confirmed && now.run?.state == .succeeded
      }
      let first = try await content().run?.id

      // The next message is another task. Only a standing permission reaches it.
      try await ask()
      try await soon("it is done, or it asks again") {
        let now = try await content()
        let open = now.cards.count { $0.kind == "approval" && $0.state == .open }
        guard decision == .always else { return open == 1 }
        return now.cards.count == 1 && now.run?.id != first && now.run?.state == .succeeded
      }
      await workspace.close()
    }

    @Test func aNewFaceMeansNewKeysAndTheOldDeviceEnds() async throws {
      let server = try Server()
      defer { server.stop() }
      let app = App(Cuts())
      let first = try await app.pair(.first, try await server.code())
      app.vault.state.withLock { $0.changeFaces() }
      let second = try await app.pair(.newKeys, try await server.code())
      #expect(second.canApprove && second.deviceId != first.deviceId)
      try await soon("the old device is revoked") {
        let devices: DevicesAnswer = try await second.engine.daemon.get("/devices")
        return devices.devices.first { $0.id == first.deviceId }?.state == .revoked
          && devices.devices.first { $0.id == second.deviceId }?.canApprove == true
      }
      await second.close()
    }

    /// The real daemon signs which side is too old. What the owner wrote waits, and Stop and Deny go out (R-334).
    @Test(arguments: [LinkState.TooOld.app, .daemon])
    func whatWasWrittenWaitsForTheUpdate(side: LinkState.TooOld) async throws {
      let server = try Server()
      defer { server.stop() }
      let cuts = Cuts()
      let workspace = try await App(cuts).pair(.first, try await server.code())
      let talk = try await workspace.newThread(bot: "primary", space: "work").id
      let foreign = side == .app ? ProtocolRange(min: 0, max: 0) : ProtocolRange(min: 2, max: 3)
      cuts.greet(as: foreign)
      cuts.closeAll()
      try await soon("it says which side") { workspace.link == .tooOld(side) }
      try await workspace.send([.text(TextBlock(text: "waits", inputKind: .typed))], in: talk)
      try await workspace.deny("act_none", expiresAt: nil, thread: talk, card: nil)
      try await soon("the denial has its answer") {
        try await workspace.store.outbox().filter { $0.state == .queued }.map(\.mutation.kind) == [
          .message
        ]
      }
      cuts.greet(as: nil)
      await workspace.retry()
      try await soon("sent") { try await workspace.texts(talk, of: .owner) == ["waits"] }
      await workspace.close()
    }

    @Test(arguments: [
      (ProtocolRange(min: 0, max: 0), ErrorCode.clientTooOld),
      (ProtocolRange(min: 2, max: 3), .daemonTooOld),
    ])
    func theStreamIsRefusedWithItsReason(range: ProtocolRange, code: ErrorCode) async throws {
      let server = try Server()
      defer { server.stop() }
      let workspace = try await App(Cuts()).pair(.first, try await server.code())
      let socket = try await workspace.engine.daemon.stream(epoch: 1, after: 0, speaking: range)
      let body = try JSONDecoder().decode(
        ErrorBody.self, from: Data(try await socket.receive().utf8))
      #expect(body.code == code)
      await #expect(throws: TransportError.closed(4426)) { try await socket.receive() }
      await workspace.close()
    }

    /// The other devices learn of a new one, and each of them can end it.
    @Test func aNewDeviceIsToldToTheOthersAndCanBeEnded() async throws {
      let server = try Server()
      defer { server.stop() }
      let first = try await App(Cuts()).pair(.first, try await server.code())
      let second = try await App(Cuts()).pair(.first, try await server.code())
      func told(_ workspace: Workspace) async throws -> [DeviceId] {
        let page: SyncPage = try await workspace.engine.daemon.get("/sync?after=0&epoch=1")
        return page.events.compactMap {
          if case .deviceEnrolled(let new) = $0.payload { new.device.id } else { nil }
        }
      }
      #expect(try await told(first).contains(second.deviceId))
      #expect(try await !told(second).contains(second.deviceId))
      try await first.now(
        Mutation(kind: .other, route: "POST /devices/\(second.deviceId)/revoke"))
      try await soon("it is ended") { second.link == .revoked }
      await first.close()
      await second.close()
    }

    /// Leaving the rules as they are asks for no signature, so a device that cannot approve may do it.
    @Test func aChangeOfTheRulesIsPutAwayWithoutAnApprovalKey() async throws {
      let server = try Server()
      defer { server.stop() }
      let app = App(Cuts())
      let workspace = try await app.pair(.first, try await server.code())
      // Another face ends the approval key and leaves the device its own.
      app.vault.state.withLock { $0.changeFaces() }
      await workspace.pauseSync()
      await workspace.resumeSync()
      try await soon("live") { workspace.link.isLive }
      #expect(!workspace.canApprove)
      let answer = try await workspace.now(
        Mutation(
          kind: .other, route: "POST /policy/pending",
          body: [
            "items": .array([
              .object([
                "kind": .string("thing_setting"), "key": .string("undo_seconds"),
                "value": .integer(20),
              ])
            ])
          ]))
      let change: PolicyPendingAnswer = try #require(Lenient.decode(answer))
      try await workspace.decline(change: change.pendingId)
      let refused = await #expect(throws: DaemonError.self) {
        try await workspace.decline(change: change.pendingId)
      }
      guard case .refused(let body) = refused else {
        Issue.record("not refused: \(String(describing: refused))")
        return
      }
      #expect(body.code == .conflict)
      await workspace.close()
    }
  }

  /// Goes in five parts.
  private let largeFile = invented(bytes: 24_000_000)

  /// No two parts are alike. Made in blocks: byte by byte takes seconds on the main thread, and all apps of the tests
  /// stand still for them.
  private func invented(bytes: Int) -> Data {
    let block = Data((0..<10_000).map { UInt8(truncatingIfNeeded: $0 &* 31 &+ $0 >> 9) })
    return (0..<bytes / block.count).reduce(into: Data(capacity: bytes)) { data, number in
      data += withUnsafeBytes(of: number.littleEndian) { Data($0) } + block.dropFirst(8)
    }
  }

  /// What the Keychain holds of a real app.
  private struct KeptPairing: Codable {
    let identity: Identity
    let deviceKey: Data
    let talk: ThreadId
  }

  /// The life of an app in a process of its own, which ends as the system ends one: without a word.
  @MainActor
  private func sendUntilKilled(_ folder: URL, _ code: String) async throws {
    let cuts = Cuts(killAfter: 3)
    let app = App(cuts, mirror: FolderVault(folder: folder))
    let workspace = try await app.pair(.first, code)
    let talk = try await workspace.newThread(bot: "primary", space: "work").id
    let identity = try #require(try app.identities.identity())
    let key = try #require(app.vault.state.withLock { $0.device[identity.keys] })
    try JSONEncoder()
      .encode(KeptPairing(identity: identity, deviceKey: key.rawRepresentation, talk: talk))
      .write(to: folder.appending(path: "pairing"))
    let file = try await workspace.attach(
      largeFile, name: "large.pdf", mediaType: "application/pdf")
    try await workspace.send([.attachment(file)], in: talk)
    try await Task.sleep(for: .seconds(60))
  }

  extension EventFrame {
    fileprivate var madeThread: ThreadId? {
      if case .threadCreated = payload { threadId } else { nil }
    }
  }

  @MainActor
  private func soon(
    _ what: Comment, _ location: SourceLocation = #_sourceLocation,
    _ holds: () async throws -> Bool
  ) async throws {
    let end = ContinuousClock.now + .seconds(15)
    while ContinuousClock.now < end {
      if (try? await holds()) == true { return }
      try await Task.sleep(for: .milliseconds(50))
    }
    Issue.record(what, sourceLocation: location)
  }

  @MainActor
  private struct App {
    let vault = SoftwareVault()
    let identities: MemoryIdentityStore
    let client: Client

    /// The app of a pairing that was made in another process.
    init(_ cuts: Cuts, mirror: any MirrorVault, as kept: KeptPairing) throws {
      self.init(cuts, mirror: mirror, identity: kept.identity)
      let key = try P256.Signing.PrivateKey(rawRepresentation: kept.deviceKey)
      vault.state.withLock { $0.device[kept.identity.keys] = key }
    }

    init(_ cuts: Cuts, mirror: any MirrorVault = MemoryVault(), identity: Identity? = nil) {
      identities = MemoryIdentityStore(identity)
      client = Client(
        platform: Platform(
          keys: vault, mirror: mirror, notifier: TestNotifier(), links: TestLinks(),
          session: TestSession()),
        identities: identities,
        transport: { place, _ in
          guard case .name(let host) = place else { return nil }
          return URLSessionTransport(host: host).map { Cutting(inner: $0, cuts: cuts) }
        })
    }

    func pair(_ reason: PairingReason, _ code: String) async throws -> Workspace {
      await client.start()
      client.beginPairing(reason)
      let pairing = try #require(client.pairing)
      await pairing.scanned(code, deviceName: "Test phone")
      await pairing.answer(match: true)
      try #require(pairing.step == .done)
      guard case .open(let workspace) = client.phase else { throw CancellationError() }
      try await soon("live") { workspace.link.isLive }
      return workspace
    }
  }

  private final class Server {
    private let process = Process()
    private let input = Pipe()
    private let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    private var lines: AsyncLineSequence<FileHandle.AsyncBytes>.AsyncIterator

    init(asks: Bool = false) throws {
      let command = try #require(command)
      let output = Pipe()
      process.executableURL = URL(filePath: "/usr/bin/env")
      process.arguments =
        command + ["--data", folder.path, "--port", String(Int.random(in: 20_000..<60_000))]
        + (asks ? ["--asks"] : [])
      process.standardInput = input
      process.standardOutput = output
      process.standardError = FileHandle.nullDevice
      lines = output.fileHandleForReading.bytes.lines.makeAsyncIterator()
      try process.run()
    }

    func code() async throws -> String {
      try input.fileHandleForWriting.write(contentsOf: Data("pair\n".utf8))
      return try #require(await lines.next())
    }

    func stop() {
      process.terminate()
      process.waitUntilExit()
      try? FileManager.default.removeItem(at: folder)
    }
  }

  /// Loses answers, closes streams and greets as an app of another age, on request.
  private final class Cuts: Sendable {
    private let state = Mutex<(losses: Int, sockets: [any Socket], range: ProtocolRange?)>(
      (0, [], nil))
    private let names = Mutex<(brought: [String], noted: Int)>(([], 0))
    /// The process ends with this many parts up and noted, and no other on its way.
    private let killAfter: Int?

    init(killAfter: Int? = nil) { self.killAfter = killAfter }

    /// The names of the transfers that were asked for.
    var brought: [String] { names.withLock { $0.brought } }
    func bring(_ name: String) async throws {
      let count = names.withLock {
        $0.brought.append(name)
        return $0.brought.count
      }
      if let killAfter, count > killAfter { try await Task.sleep(for: .seconds(3600)) }
    }
    func note() {
      let count = names.withLock {
        $0.noted += 1
        return $0.noted
      }
      if count == killAfter { kill(getpid(), SIGKILL) }
    }

    var range: ProtocolRange? { state.withLock { $0.range } }
    func greet(as range: ProtocolRange?) { state.withLock { $0.range = range } }
    func loseAnswer() { state.withLock { $0.losses += 1 } }
    func closeAll() {
      let sockets = state.withLock { state in
        defer { state.sockets = [] }
        return state.sockets
      }
      for socket in sockets { socket.close() }
    }
    func add(_ socket: any Socket) { state.withLock { $0.sockets.append(socket) } }
    func isLost() -> Bool {
      state.withLock {
        guard $0.losses > 0 else { return false }
        $0.losses -= 1
        return true
      }
    }
  }

  private struct Cutting: Transport {
    let inner: any Transport
    let cuts: Cuts
    var path: PathState { inner.path }
    var pathChanges: AsyncStream<PathState> { inner.pathChanges }

    func send(_ request: WireRequest) async throws -> WireAnswer {
      var request = request
      if request.path.hasSuffix("/hello"), let range = cuts.range {
        let hello = try JSONDecoder().decode(HelloRequest.self, from: request.body.whole())
        request = WireRequest(
          method: request.method, path: request.path, headers: request.headers,
          body: try JSONEncoder().encode(HelloRequest(nonce: hello.nonce, protocol: range)))
      }
      let answer = try await inner.send(request)
      if request.method == "POST", !request.path.hasSuffix("/hello"), cuts.isLost() {
        throw TransportError.hostSilent
      }
      return answer
    }

    func upload(
      _ request: WireRequest, _ file: Store.OwnFile, name: String, nonce: String,
      share: @escaping @Sendable (Double) -> Void
    ) async throws -> (answer: WireAnswer, nonce: String) {
      try await cuts.bring(name)
      let answer = try await inner.upload(request, file, name: name, nonce: nonce, share: share)
      if cuts.isLost() { throw TransportError.hostSilent }
      return answer
    }
    func endUpload(_ name: String) async {
      await inner.endUpload(name)
      cuts.note()
    }
    func fetch(_ request: WireRequest, to file: BodyFile) async throws -> WireAnswer {
      try await inner.fetch(request, to: file)
    }

    func open(_ request: WireRequest) async throws -> any Socket {
      let socket = try await inner.open(request)
      cuts.add(socket)
      return socket
    }
  }
#endif

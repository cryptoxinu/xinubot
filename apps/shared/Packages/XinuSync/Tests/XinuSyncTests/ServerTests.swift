#if os(macOS)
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
      let data = Data((0..<3_000_000).map { UInt8(truncatingIfNeeded: $0 &* 31 &+ $0 >> 9) })
      let source = folder.appending(path: "film.mov")
      try data.write(to: source)
      let file = try await first.attach(
        contentsOf: source, name: "film.mov", mediaType: "video/quicktime")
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

  extension AgainstAServer {
    /// The choice of full access as the app makes it: its text is what gets signed, one signature turns it on, and one
    /// tap takes it back.
    @Test func fullAccessIsSignedAndTakenBack() async throws {
      let server = try Server()
      defer { server.stop() }
      let workspace = try await App(Cuts()).pair(.first, try await server.code())
      let list = try #require(try await workspace.rules().fullAccess?.manifest)
      let on = JSONValue.object(["choice": .string("on"), "manifest": .string(list)])
      func holds() async throws -> [String: JSONValue] {
        let items = try await workspace.rules().items.filter(\.counts)
        return Dictionary(items.map { ($0.key, $0.value) }) { $1 }
      }

      let asked = try await workspace.change(settings: [
        ("full_access", on), ("send.known", .string("send")),
      ])
      #expect(asked.inForce != true)
      let waiting = try #require(
        try await workspace.rules().pending.first { $0.pendingId == asked.pendingId })
      #expect(waiting.diff == asked.diff && sha256Hex(waiting.diff) == asked.diffDigest)
      #expect(waiting.policyVersion == asked.policyVersion)
      #expect(waiting.diff.contains("Full access for every bot"))
      #expect(try await holds()["full_access"] == nil)

      try await workspace.submit(
        .policy(
          OwnerPolicy(
            expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: asked.pendingId,
            diffDigest: asked.diffDigest, policyVersion: asked.policyVersion)),
        reason: "Turn on full access")
      #expect(try await holds()["full_access"] == on)
      #expect(try await holds()["send.known"] == .string("send"))

      let back = try await workspace.change(settings: [("full_access", .string("ask_first"))])
      #expect(back.inForce == true)
      #expect(try await holds()["full_access"] == .string("ask_first"))
      await workspace.close()
    }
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
    let client: Client

    init(_ cuts: Cuts, mirror: any MirrorVault = MemoryVault()) {
      client = Client(
        platform: Platform(
          keys: vault, mirror: mirror, notifier: TestNotifier(), links: TestLinks(),
          session: TestSession()),
        identities: MemoryIdentityStore(),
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

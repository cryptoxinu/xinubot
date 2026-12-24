#if os(macOS)
  import Foundation
  import Synchronization
  import Testing
  import XinuPlatform
  import XinuProtocol
  import XinuSecurity
  import XinuStore

  @testable import XinuSync

  /// The command that starts a server, such as `node daemon/test/support/scripted-server.ts`. It takes `--data` and
  /// `--port`, and prints a pairing code for each line `pair` on its input, as a development build of the daemon does.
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
        return try await workspace.texts(talk) == sent && waiting.isEmpty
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
      let data = Data("some notes".utf8)
      let file = try first.attach(data, name: "notes.txt", mediaType: "text/plain")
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
        transport: { host in URLSessionTransport(host: host).map { Cutting(inner: $0, cuts: cuts) }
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

    init() throws {
      let command = try #require(command)
      let output = Pipe()
      process.executableURL = URL(filePath: "/usr/bin/env")
      process.arguments =
        command + ["--data", folder.path, "--port", String(Int.random(in: 20_000..<60_000))]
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

  /// Loses answers and closes streams on request.
  private final class Cuts: Sendable {
    private let state = Mutex<(losses: Int, sockets: [any Socket])>((0, []))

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
      let answer = try await inner.send(request)
      if request.method == "POST", !request.path.hasSuffix("/hello"), cuts.isLost() {
        throw TransportError.hostSilent
      }
      return answer
    }

    func open(_ request: WireRequest) async throws -> any Socket {
      let socket = try await inner.open(request)
      cuts.add(socket)
      return socket
    }
  }
#endif

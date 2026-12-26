import Darwin
import Foundation
import HelperCore
import XinuProtocol

/// Starts and ends `xinu-house` when the daemon asks for it, and at no other time (R-462). After a fall the daemon asks
/// again, sooner or later, since it knows whether anybody still needs the program. There is one at a time: two would
/// write to the same files.
public actor HouseKeeper: NamespaceHandling {
  /// How long it has to tell its devices that it goes, and then after the last signal.
  static let orderly: Double = 6
  static let afterKill: Double = 2
  /// How often the program hears of the home while nothing changes, and how long one word holds (`home-news.ts`).
  static let sayHome: Double = 30
  static let homeHolds: Double = 45

  public struct Parts: Sendable {
    /// How it is started. Nil in a build that has no profile for it.
    var plan: @Sendable () -> LaunchPlan?
    /// Checked before each start.
    var isOurs: @Sendable () -> Bool
    var secrets: Secrets
    var run: RunFolder
    var table: any ProcessTable
    var clock: any HostClock
    /// The home as it is now. Nil when it is not known.
    var home: @Sendable () -> HomeFacts?
    /// Another one in tests only.
    var launcher: any HouseLaunching

    public init(
      plan: @escaping @Sendable () -> LaunchPlan?, isOurs: @escaping @Sendable () -> Bool,
      secrets: Secrets, run: RunFolder, table: any ProcessTable, clock: any HostClock,
      home: @escaping @Sendable () -> HomeFacts?, log: @escaping @Sendable (Data) -> Void
    ) {
      self.plan = plan
      self.isOurs = isOurs
      self.secrets = secrets
      self.run = run
      self.table = table
      self.clock = clock
      self.home = home
      launcher = HouseLauncher(log: log)
    }

    /// The daemon listens here while it waits for the program that it has asked for.
    var door: String { run.folder.appending(path: "house.sock").path(percentEncoded: false) }
  }

  private let parts: Parts
  private var process: (any RunningDaemon)?
  /// The routers of this network, or nil when they are not known. The program hears of them before anything else.
  private var waysOut: [String]?
  /// The start or the end that was asked for last. The next one waits for it.
  private var last: Task<Void, Never>?

  public init(_ parts: Parts) { self.parts = parts }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    switch method {
    case .houseStart:
      let word = try fromJSON(HouseStartParams.self, params).word
      try await inTurn { try await self.start(word) }
    case .houseStop:
      try await inTurn { try await self.end() }
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
    return .object(["ok": .bool(true)])
  }

  /// From now on these are the ways out of this network. Only the program hears of it: no log and no daemon.
  func leaves(by waysOut: [String]?) {
    let isNew = waysOut != self.waysOut
    self.waysOut = waysOut
    guard let process else { return }
    if isNew { sayWaysOut(process) }
    // This comes at each change of the network, and what may be reached is another one then.
    sayHome(process)
  }
  private func sayWaysOut(_ process: any RunningDaemon) {
    let all = waysOut.map { JSONValue.array($0.map { .string($0) }) } ?? .null
    guard let line = try? JSONEncoder().encode(JSONValue.object(["waysOut": all])) else { return }
    process.channel.send(line)
  }
  /// What the program may reach, for the next 45 seconds. It believes no older word, so one that hears nothing more reaches
  /// nothing.
  private func sayHome(_ process: any RunningDaemon) {
    func text(_ one: String?) -> JSONValue { one.map { .string($0) } ?? .null }
    let home = parts.home().map { home in
      JSONValue.object([
        "interface": .string(home.interface), "v4": text(home.v4), "v6": text(home.v6),
        "prefixes": .array(home.prefixes.map { .string($0) }),
        "routes": .array(
          home.routes.map {
            .object(["prefix": .string($0.prefix), "router": .string($0.router)])
          }),
        "until": .integer(Int64((parts.clock.now() + Self.homeHolds).millis)),
      ])
    }
    let line = JSONValue.object(["home": home ?? .null])
    guard let line = try? JSONEncoder().encode(line) else { return }
    process.channel.send(line)
  }
  private func keepsSayingHome(_ process: any RunningDaemon) async {
    while (try? await parts.clock.sleep(seconds: Self.sayHome)) != nil { sayHome(process) }
  }

  /// With the daemon, or because there is none any more.
  public func stop() async { try? await inTurn { try await self.end() } }

  private func inTurn(_ work: @escaping @Sendable () async throws -> Void) async throws {
    let before = last
    let task = Task {
      await before?.value
      try await work()
    }
    last = Task { _ = await task.result }
    try await task.value
  }

  private func start(_ word: String) async throws {
    guard let plan = parts.plan() else {
      throw HelperFailure(.unsupported, "this build cannot start the house")
    }
    guard !parts.run.isStopped else { throw HelperFailure(.conflict, "Xinu Bot was stopped") }
    guard parts.isOurs() else {
      throw HelperFailure(.toolFailed, "a part of Xinu Bot does not match its signature")
    }
    try await end()
    let daemon = try HouseDoor.open(parts.door, word: word)
    // The program has a copy of its own then.
    defer { close(daemon) }
    guard let process = try? parts.launcher.launch(plan, daemon: daemon) else {
      throw HelperFailure(.toolFailed, "the house could not be started")
    }
    let record = parts.run.add(.house, process, parts.table)
    // Without its record Stop would not find it.
    if record == nil { process.signal(SIGKILL) }
    self.process = process
    sayWaysOut(process)
    sayHome(process)
    Task { await self.serve(process, record) }
    if record == nil {
      throw HelperFailure(.toolFailed, "Xinu Host could not write down what it runs")
    }
  }

  /// Until it has ended: it reads and stores its keys, and nothing else is asked of this app.
  private func serve(_ process: any RunningDaemon, _ record: ProcessRecord?) async {
    let saying = Task { await self.keepsSayingHome(process) }
    for await line in process.channel.lines {
      if let answer = HouseSecrets.answer(line, parts.secrets) { process.channel.send(answer) }
    }
    _ = await process.ended()
    saying.cancel()
    if let record { parts.run.settle(record, parts.table) }
    if self.process?.pid == process.pid { self.process = nil }
  }

  /// Throws when it lives on. Nothing is started beside it then.
  private func end() async throws {
    guard let process else { return }
    process.signal(SIGTERM)
    guard await process.ends([(Self.orderly, SIGKILL), (Self.afterKill, nil)], parts.clock) else {
      throw HelperFailure(.conflict, "the house that ran before does not end")
    }
    if self.process?.pid == process.pid { self.process = nil }
  }
}

/// The way to the daemon for a program that is about to start.
enum HouseDoor {
  /// An open connection on which the word was said. Only the daemon that asked for the start knows the word.
  static func open(_ path: String, word: String) throws -> Int32 {
    let away = HelperFailure(.toolFailed, "the daemon does not wait for the house")
    let one = socket(AF_UNIX, SOCK_STREAM, 0)
    guard one >= 0 else { throw away }
    _ = fcntl(one, F_SETFD, FD_CLOEXEC)
    var on: Int32 = 1
    setsockopt(one, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    let line = Array("\(word)\n".utf8)
    guard connects(one, path), write(one, line, line.count) == line.count else {
      close(one)
      throw away
    }
    return one
  }

  private static func connects(_ one: Int32, _ path: String) -> Bool {
    var address = sockaddr_un()
    let bytes = Array(path.utf8)
    guard bytes.count < MemoryLayout.size(ofValue: address.sun_path) else { return false }
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }
    return withUnsafePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        connect(one, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) == 0
      }
    }
  }
}

/// The keys of the devices at home, by one line for each request (`daemon/src/house/local/secrets.ts`).
enum HouseSecrets {
  private struct Ask: Decodable {
    enum Op: String, Decodable { case read, store }
    let id: Int
    let op: Op
    let name: String
    let value: Data?
  }

  /// Nil for a line that asks nothing.
  static func answer(_ line: Data, _ secrets: Secrets) -> Data? {
    guard let ask = try? JSONDecoder().decode(Ask.self, from: line) else { return nil }
    var answer: JSONObject = ["id": .integer(Int64(ask.id))]
    do {
      switch ask.op {
      case .read:
        let value = try secrets.houseRead(ask.name)
        answer["value"] = value.map { .string($0.base64EncodedString()) } ?? .null
      case .store:
        guard let value = ask.value else { throw HelperFailure(.invalidArgument, "no value") }
        try secrets.houseStore(ask.name, value)
        answer["value"] = .null
      }
    } catch {
      // It knows then that nothing was read or kept, and why is of no use to it.
      answer["failed"] = .bool(true)
    }
    return try? JSONEncoder().encode(JSONValue.object(answer))
  }
}

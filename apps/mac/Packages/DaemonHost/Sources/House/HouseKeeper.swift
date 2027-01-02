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
    /// How it is started. Nil in a build that has no profile for it. It throws when the folder is not as it must be, so it is
    /// asked anew before each start.
    var plan: @Sendable () throws -> LaunchPlan?
    /// Checked before each start.
    var isOurs: @Sendable () -> Bool
    var secrets: Secrets
    var run: RunFolder
    var table: any ProcessTable
    var clock: any HostClock
    /// The network as it is now.
    var network: @Sendable () -> NetworkNow
    /// The keys with which the owner signs, as this app knows them.
    var approvals: @Sendable () -> HouseApprovals
    /// Another one in tests only.
    var launcher: any HouseLaunching
    var log: @Sendable (Data) -> Void
    /// By which its record is known, so that the house of this Mac's own bot and one for another bot never end each other.
    var child = HostChild.house
    /// An open way to the one that asked for the start. Nil is the door of the daemon.
    var way: (@Sendable () throws -> Int32)?

    public init(
      plan: @escaping @Sendable () throws -> LaunchPlan?, isOurs: @escaping @Sendable () -> Bool,
      secrets: Secrets, run: RunFolder, table: any ProcessTable, clock: any HostClock,
      network: @escaping @Sendable () -> NetworkNow,
      approvals: @escaping @Sendable () -> HouseApprovals,
      log: @escaping @Sendable (Data) -> Void
    ) {
      self.plan = plan
      self.isOurs = isOurs
      self.secrets = secrets
      self.run = run
      self.table = table
      self.clock = clock
      self.network = network
      self.approvals = approvals
      self.log = log
      launcher = HouseLauncher(log: log)
    }

    /// The daemon listens here while it waits for the program that it has asked for.
    var door: String { run.folder.appending(path: "house.sock").path(percentEncoded: false) }
  }

  private let parts: Parts
  private var process: (any RunningDaemon)?
  /// The mark of the home for which it was started, and whether it is on its way out because this is another one.
  private var homeMark = ""
  private var isLeaving = false
  /// The daemon that this app runs now. No other program is given the way in.
  private var daemon: Int32?
  /// The routers of this network, or nil when they are not known. The program hears of them before anything else.
  private var waysOut: [String]?
  /// The start or the end that was asked for last. The next one waits for it.
  private var last: Task<Void, Never>?
  /// How many networks did not fit into the last word. It is logged when it changes.
  private var leftOut = 0

  public init(_ parts: Parts) { self.parts = parts }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    switch method {
    case .houseStart:
      let asked = try fromJSON(HouseStartParams.self, params)
      try await starts(asked.word, in: asked.mark)
    case .houseStop: try await ends()
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
    return .object(["ok": .bool(true)])
  }

  func starts(_ word: String, in mark: String) async throws {
    try await inTurn { try await self.start(word, in: mark) }
  }
  func ends() async throws { try await inTurn { try await self.end() } }

  /// From now on these are the ways out of this network. Only the program hears of it: no log and no daemon.
  func leaves(by waysOut: [String]?) {
    let isNew = waysOut != self.waysOut
    self.waysOut = waysOut
    guard let process else { return }
    // This comes at each change of the network, and what may be reached is another one then. Of the home that it has left it
    // hears first that it is over.
    let isAway = parts.network().mark != homeMark
    if isAway { sayHome(process) }
    if isNew { sayWaysOut(process) }
    if !isAway { sayHome(process) }
  }
  private func sayWaysOut(_ process: any RunningDaemon) {
    let all = waysOut.map { JSONValue.array($0.map { .string($0) }) } ?? .null
    guard let line = try? JSONEncoder().encode(JSONValue.object(["waysOut": all])) else { return }
    process.channel.send(line)
  }
  /// Which signatures the program believes before it opens a way (R-477). The daemon does not say it, for whoever had the
  /// daemon would then have the door.
  private func sayApprovals(_ process: any RunningDaemon) {
    guard let line = try? JSONEncoder().encode(["approvals": parts.approvals()]) else { return }
    process.channel.send(line)
  }
  /// A key came or went. One that was taken away opens nothing from now on.
  public func approvalsChanged() {
    if let process { sayApprovals(process) }
  }
  /// What the program may reach, for the next 45 seconds. It believes no older word, so one that hears nothing more reaches
  /// nothing. The mark and the home are of one look: in any other network than the one the owner has confirmed there is
  /// nothing, and the program ends. While nobody can tell which one it is, it stays and reaches nothing.
  private func sayHome(_ process: any RunningDaemon) {
    func text(_ one: String?) -> JSONValue { one.map { .string($0) } ?? .null }
    func list(_ all: [String]) -> JSONValue { .array(all.map { .string($0) }) }
    let now = parts.network()
    let home = (now.mark == homeMark ? now.home : nil).map { home in
      JSONValue.object([
        "interface": .string(home.interface), "v4": text(home.v4), "v6": text(home.v6),
        "prefixes": list(home.prefixes),
        "routes": .array(
          home.routes.map {
            .object(["prefix": .string($0.prefix), "router": .string($0.router)])
          }), "own": list(home.own),
        "until": .integer(Int64((parts.clock.now() + Self.homeHolds).millis)),
      ])
    }
    let line = JSONValue.object(["home": home ?? .null])
    if let line = try? JSONEncoder().encode(line) { process.channel.send(line) }
    note(now.home?.leftOut ?? 0)
    guard let mark = now.mark, mark != homeMark, !isLeaving else { return }
    isLeaving = true
    Task { try? await self.inTurn { try await self.end(process.pid) } }
  }
  /// How many, and never which.
  private func note(_ leftOut: Int) {
    defer { self.leftOut = leftOut }
    guard leftOut != self.leftOut, leftOut > 0 else { return }
    parts.log(Data(#"{"event":"house.networks_left_out","count":\#(leftOut)}\#n"#.utf8))
  }
  private func keepsSayingHome(_ process: any RunningDaemon) async {
    while (try? await parts.clock.sleep(seconds: Self.sayHome)) != nil {
      sayApprovals(process)
      sayHome(process)
    }
  }

  /// This is the daemon that runs from now on.
  func serves(_ daemon: Int32) { self.daemon = daemon }
  /// With the daemon, or because there is none any more.
  public func stop() async {
    daemon = nil
    try? await inTurn { try await self.end() }
  }

  private func inTurn(_ work: @escaping @Sendable () async throws -> Void) async throws {
    let before = last
    let task = Task {
      await before?.value
      try await work()
    }
    last = Task { _ = await task.result }
    try await task.value
  }

  /// What has to be so when it starts, the network last. All of it can change while the one before ends.
  private func mayStart(in mark: String) throws -> (plan: LaunchPlan, daemon: Int32) {
    guard let plan = try parts.plan() else {
      throw HelperFailure(.unsupported, "this build cannot start the house")
    }
    guard parts.isOurs() else {
      throw HelperFailure(.toolFailed, "a part of Xinu Bot does not match its signature")
    }
    guard !parts.run.isStopped else { throw HelperFailure(.conflict, "Xinu Bot was stopped") }
    guard let daemon else { throw HelperFailure(.conflict, "Xinu Bot is about to end") }
    guard parts.network().mark == mark else {
      throw HelperFailure(.conflict, "this is not the network that was confirmed as home")
    }
    return (plan, daemon)
  }

  private func start(_ word: String, in mark: String) async throws {
    _ = try mayStart(in: mark)
    try await end()
    // One of an earlier Xinu Host, which this one has never held in its hands.
    guard await parts.run.endsEarlier(parts.child, parts.table, parts.clock) else {
      throw HelperFailure(.conflict, "a house that ran before does not end")
    }
    let (plan, by) = try mayStart(in: mark)
    let daemon = try parts.way?() ?? HouseDoor.open(parts.door, word: word, of: by)
    // The program has a copy of its own then.
    defer { close(daemon) }
    guard let process = try? parts.launcher.launch(plan, daemon: daemon) else {
      throw HelperFailure(.toolFailed, "the house could not be started")
    }
    let record = try? parts.run.add(parts.child, process, parts.table)
    // Without its record Stop would not find it.
    if record == nil { process.signal(SIGKILL) }
    self.process = process
    (homeMark, isLeaving) = (mark, false)
    sayWaysOut(process)
    sayApprovals(process)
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

  /// Throws when it lives on. Nothing is started beside it then. `pid`: this one alone, and no later one.
  private func end(_ pid: Int32? = nil) async throws {
    guard let process, pid == nil || pid == process.pid else { return }
    process.signal(SIGTERM)
    guard await process.ends([(Self.orderly, SIGKILL), (Self.afterKill, nil)], parts.clock) else {
      throw HelperFailure(.conflict, "the house that ran before does not end")
    }
    if self.process?.pid == process.pid { self.process = nil }
  }
}

/// The way to the daemon for a program that is about to start.
enum HouseDoor {
  /// An open connection on which the word was said. Only the daemon that asked for the start knows the word, and only the
  /// one that this app runs hears it: another program of this account could lay a socket in the same place.
  static func open(_ path: String, word: String, of daemon: Int32) throws -> Int32 {
    let away = HelperFailure(.toolFailed, "the daemon does not wait for the house")
    let one = socket(AF_UNIX, SOCK_STREAM, 0)
    guard one >= 0 else { throw away }
    _ = fcntl(one, F_SETFD, FD_CLOEXEC)
    var on: Int32 = 1
    setsockopt(one, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    let line = Array("\(word)\n".utf8)
    guard connects(one, path), listener(one) == daemon,
      write(one, line, line.count) == line.count
    else {
      close(one)
      throw away
    }
    return one
  }

  /// The process that listens at the other end, as the kernel knows it.
  private static func listener(_ one: Int32) -> Int32? {
    var pid: pid_t = 0
    var size = socklen_t(MemoryLayout<pid_t>.size)
    return getsockopt(one, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) == 0 ? pid : nil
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

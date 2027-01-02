import Darwin
import Foundation
import HelperCore
import Synchronization

public enum LaunchFault: Error, Equatable {
  case system(String, Int32)
  /// macOS no longer offers the call that keeps our permissions from the daemon.
  case cannotDisclaim
}

/// What is started, whole: nothing of the caller's environment, folder or descriptors is added.
public struct LaunchPlan: Sendable, Equatable {
  /// No signal opens the inspector. A release of the daemon refuses any start but those of `start-arguments.json`, which
  /// the tests of both sides read.
  public static let runtimeOptions = ["--disable-sigusr1"]

  public let program: String
  public let arguments: [String]
  public let environment: [String: String]
  /// The data folder. Every place that the environment names lies in it.
  let data: URL
  /// macOS lends it the permissions of this app.
  let keepsResponsibility: Bool
  /// A command in a lent folder writes ordinary output, even when a line looks like a daemon event.
  let readsStartFailures: Bool

  /// Without an address the daemon opens no port at all, and is reached over its socket alone (R-351). `rescues`: it fell
  /// too often, so it only says what is wrong and does nothing else (R-542).
  public init(files: DaemonFiles, data: URL, address: HostAddress?, rescues: Bool = false) {
    self.init(
      program: files.runtime,
      arguments: Self.runtimeOptions + [files.script]
        + (address.map { ["--port", String($0.port)] } ?? [])
        + (address?.name.map { ["--name", $0] } ?? []) + ["--data", Self.path(data)]
        + (rescues ? ["--rescue"] : []),
      data: data)
  }

  public static func helperHouse(files: DaemonFiles, data: URL) throws -> LaunchPlan? {
    let script = files.folder.appending(path: "xinu-house.mjs").path(percentEncoded: false)
    guard FileManager.default.fileExists(atPath: script), files.areIntact() else { return nil }
    let profile = try HouseSandbox.profile(program: files.runtime, script: script, data: data)
    return LaunchPlan(
      house: [files.runtime] + runtimeOptions + [
        script, "--dir", Self.path(data.appending(path: "house")),
      ], profile: profile, data: data)
  }

  /// `xinu-house`. macOS counts what it does as done by this app, with every permission that this app has, so there is no
  /// other way to start it than inside its profile (R-462, point 8).
  init(house program: [String], profile: String, data: URL) {
    self.init(
      program: "/usr/bin/sandbox-exec", arguments: ["-p", profile] + program, data: data,
      keepsResponsibility: HostChild.house.keepsResponsibility)
  }

  /// `xinu-near`, by the same rule. It is told nothing of this Mac, so not even where the data lies.
  init(near program: [String], profile: String, data: URL) {
    self.init(
      program: "/usr/bin/sandbox-exec", arguments: ["-p", profile] + program, data: data,
      keepsResponsibility: HostChild.near.keepsResponsibility, environment: ["NODE_CHANNEL_FD": "4"]
    )
  }

  /// A command of a bot in the folder that this Mac has lent it (R-730). The question whether it may go into Documents is
  /// asked in the name of this app, and the profile takes away all else that this app may.
  init(lent program: [String], profile: String, data: URL) {
    self.init(
      program: SandboxText.tool, arguments: ["-p", profile] + program, data: data,
      keepsResponsibility: true, readsStartFailures: false)
  }

  init(program: String, arguments: [String], data: URL) {
    self.init(program: program, arguments: arguments, data: data, keepsResponsibility: false)
  }

  /// The one place that makes a launch configuration, for the daemon and for any other program that is started for it.
  private init(
    program: String, arguments: [String], data: URL, keepsResponsibility: Bool,
    environment: [String: String]? = nil, readsStartFailures: Bool = true
  ) {
    self.program = program
    self.arguments = arguments
    self.data = data
    self.keepsResponsibility = keepsResponsibility
    self.readsStartFailures = readsStartFailures
    let place = { (parts: [String]) in Self.path(DataRoot.folder(parts, in: data)) }
    self.environment =
      environment ?? [
        "HOME": place(DataRoot.home), "TMPDIR": place(DataRoot.temporary) + "/",
        "XDG_CACHE_HOME": place(DataRoot.cache), "LANG": "en_US.UTF-8",
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
      ]
  }

  private static func path(_ url: URL) -> String {
    let path = url.path(percentEncoded: false)
    return path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
  }
}

public struct DaemonExit: Sendable, Equatable {
  /// What the daemon said when a start failed.
  public struct Failure: Sendable, Equatable {
    public let step: String
    public let message: String
    /// `port_taken` or `writer_taken` when another program holds something.
    public let reason: String?
    /// The code of the fault, as `disk_low`.
    public let error: String?
    public init(step: String, message: String, reason: String? = nil, error: String? = nil) {
      self.step = step
      self.message = message
      self.reason = reason
      self.error = error
    }
  }
  /// Nil when a signal ended it.
  public let code: Int32?
  public let failure: Failure?
  public init(code: Int32?, failure: Failure? = nil) {
    self.code = code
    self.failure = failure
  }
}

public protocol RunningDaemon: Sendable {
  var pid: Int32 { get }
  var channel: LineChannel { get }
  /// To the daemon and what it started.
  func signal(_ signal: Int32)
  func ended() async -> DaemonExit
}

public protocol DaemonLaunching: Sendable {
  func launch(rescues: Bool) throws -> any RunningDaemon
}
extension DaemonLaunching {
  public func launch() throws -> any RunningDaemon { try launch(rescues: false) }
}

public struct Launcher: DaemonLaunching {
  private let plan: @Sendable (_ rescues: Bool) -> LaunchPlan
  private let log: @Sendable (Data) -> Void

  /// `plan` is asked for at each start. `log` gets what the daemon writes. It is free of secrets by the daemon's own rules.
  public init(
    plan: @escaping @Sendable (_ rescues: Bool) -> LaunchPlan,
    log: @escaping @Sendable (Data) -> Void
  ) {
    self.plan = plan
    self.log = log
  }

  public func launch(rescues: Bool) throws -> any RunningDaemon {
    try Self.start(plan(rescues), log: log)
  }

  /// `given`: an open connection that the program finds as its descriptor 3. Its channel to this app is then the
  /// descriptor 4. It stays the caller's to close.
  static func start(
    _ plan: LaunchPlan, given: Int32? = nil, log: @escaping @Sendable (Data) -> Void
  ) throws -> any RunningDaemon {
    try DataRoot.prepare(plan.data)
    let pair = try ChannelPair()
    var output: [Int32] = [-1, -1]
    guard pipe(&output) == 0 else {
      close(pair.ours)
      close(pair.theirs)
      throw LaunchFault.system("pipe", errno)
    }
    for end in output { _ = fcntl(end, F_SETFD, FD_CLOEXEC) }
    defer {
      close(pair.theirs)
      close(output[1])
    }
    // Out of the way of the numbers that they get in the program.
    var high: [Int32] = []
    defer { for one in high { close(one) } }
    do {
      for one in [given, pair.theirs].compactMap(\.self) {
        let copy = fcntl(one, F_DUPFD_CLOEXEC, 10)
        guard copy >= 0 else { throw LaunchFault.system("fcntl", errno) }
        high.append(copy)
      }
      let pid = try spawn(plan, channels: high, output: output[1])
      return SpawnedDaemon(
        pid: pid, channel: LineChannel(descriptor: pair.ours), output: output[0],
        readsStartFailures: plan.readsStartFailures, log: log)
    } catch {
      close(pair.ours)
      close(output[0])
      throw error
    }
  }

  private static func spawn(_ plan: LaunchPlan, channels: [Int32], output: Int32) throws -> Int32 {
    var actions: posix_spawn_file_actions_t?
    var attributes: posix_spawnattr_t?
    posix_spawn_file_actions_init(&actions)
    posix_spawnattr_init(&attributes)
    defer {
      posix_spawn_file_actions_destroy(&actions)
      posix_spawnattr_destroy(&attributes)
    }
    // Only descriptors 0 to 2 and its channels, from 3 on, reach it; the flag below closes every other one.
    var results = [
      posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0),
      posix_spawn_file_actions_addopen(&actions, 1, "/dev/null", O_WRONLY, 0),
      posix_spawn_file_actions_adddup2(&actions, output, 2),
      posix_spawn_file_actions_addchdir(&actions, "/"),
    ]
    for (n, channel) in channels.enumerated() {
      results.append(posix_spawn_file_actions_adddup2(&actions, channel, Int32(3 + n)))
    }
    var all = sigset_t()
    var none = sigset_t()
    sigfillset(&all)
    sigemptyset(&none)
    results += [
      posix_spawnattr_setsigdefault(&attributes, &all),
      posix_spawnattr_setsigmask(&attributes, &none),
      posix_spawnattr_setpgroup(&attributes, 0),
      posix_spawnattr_setflags(
        &attributes,
        Int16(
          POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_SETSIGDEF
            | POSIX_SPAWN_SETSIGMASK)),
    ]
    if let fault = results.first(where: { $0 != 0 }) { throw LaunchFault.system("prepare", fault) }
    if !plan.keepsResponsibility { try disclaim(&attributes) }

    var pid: Int32 = 0
    let status = withStrings([plan.program] + plan.arguments) { arguments in
      withStrings(plan.environment.map { "\($0.key)=\($0.value)" }.sorted()) { environment in
        posix_spawn(&pid, plan.program, &actions, &attributes, arguments, environment)
      }
    }
    guard status == 0 else { throw LaunchFault.system("spawn", status) }
    return pid
  }

  /// macOS otherwise counts what the daemon does as done by this app, and lends it our permissions (rule 25).
  /// The call is not in the headers, so it is looked up; without it nothing is started.
  private static func disclaim(_ attributes: inout posix_spawnattr_t?) throws {
    typealias Call = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
    let anywhere = UnsafeMutableRawPointer(bitPattern: -2)
    guard let symbol = dlsym(anywhere, "responsibility_spawnattrs_setdisclaim") else {
      throw LaunchFault.cannotDisclaim
    }
    guard unsafeBitCast(symbol, to: Call.self)(&attributes, 1) == 0 else {
      throw LaunchFault.cannotDisclaim
    }
  }
}

/// Starts `xinu-house` and `xinu-near`.
protocol HouseLaunching: Sendable {
  /// `daemon`: the connection to the daemon, which the program gets as its own.
  func launch(_ plan: LaunchPlan, daemon: Int32) throws -> any RunningDaemon
}
struct HouseLauncher: HouseLaunching {
  /// Gets what the program writes. It names no device by the rules of the daemon's log.
  let log: @Sendable (Data) -> Void
  /// So many bytes of each program. Nil: all of it.
  var most: Int?
  func launch(_ plan: LaunchPlan, daemon: Int32) throws -> any RunningDaemon {
    try Launcher.start(plan, given: daemon, log: most.map(first) ?? log)
  }

  /// The log for one program, which takes this much and says once that there was more.
  func first(_ most: Int) -> @Sendable (Data) -> Void {
    let state = Mutex((left: most, isOver: false))
    let log = log
    return { data in
      let (part, isNews) = state.withLock { state in
        let part = data.prefix(state.left)
        let isNews = !state.isOver && part.count < data.count
        state = (state.left - part.count, state.isOver || isNews)
        return (part, isNews)
      }
      if !part.isEmpty { log(part) }
      if isNews { log(Data("\n{\"event\":\"log.too_much\"}\n".utf8)) }
    }
  }
}

private func withStrings<T>(
  _ strings: [String], _ body: ([UnsafeMutablePointer<CChar>?]) -> T
) -> T {
  let copies = strings.map { strdup($0) }
  defer { for copy in copies { free(copy) } }
  return body(copies + [nil])
}

final class SpawnedDaemon: RunningDaemon {
  private struct Now {
    var exit: DaemonExit?
    var failure: DaemonExit.Failure?
    var waiting: [CheckedContinuation<DaemonExit, Never>] = []
  }

  let pid: Int32
  let channel: LineChannel
  private let state = Mutex(Now())
  private let queue = DispatchQueue(label: "xinu.daemon")

  init(
    pid: Int32, channel: LineChannel, output: Int32, readsStartFailures: Bool,
    log: @escaping @Sendable (Data) -> Void
  ) {
    self.pid = pid
    self.channel = channel
    let lines: LineReader
    if readsStartFailures {
      lines = LineReader(output, log) { [weak self] line in self?.read(line) }
    } else {
      lines = LineReader(output, log, nil)
    }
    let process = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: queue)
    process.setEventHandler { [self] in
      // macOS may say so a moment before the process can be collected, and says it once. So this waits.
      var status: Int32 = 0
      var collected = waitpid(pid, &status, 0)
      while collected < 0 && errno == EINTR { collected = waitpid(pid, &status, 0) }
      process.cancel()
      // What it wrote last says why. A child that still holds the pipe does not keep us.
      lines.finish()
      channel.close(.exit)
      finish(collected == pid ? status : nil)
    }
    lines.start(on: queue)
    process.activate()
  }

  func signal(_ signal: Int32) {
    state.withLock { state in
      // Once it was waited for, the number may belong to another process.
      if state.exit == nil { kill(-pid, signal) }
    }
  }

  func ended() async -> DaemonExit {
    await withCheckedContinuation { one in
      let exit = state.withLock { state in
        if state.exit == nil { state.waiting.append(one) }
        return state.exit
      }
      if let exit { one.resume(returning: exit) }
    }
  }

  /// Nil when it ended and nobody can say how.
  private func finish(_ status: Int32?) {
    let code = status.flatMap { $0 & 0x7F == 0 ? ($0 >> 8) & 0xFF : nil }
    let (exit, waiting) = state.withLock { state in
      let exit = DaemonExit(code: code, failure: state.failure)
      state.exit = exit
      defer { state.waiting = [] }
      return (exit, state.waiting)
    }
    for one in waiting { one.resume(returning: exit) }
  }

  private struct FailedStart: Decodable {
    let event: String
    let step: String
    /// Only of a fault that the daemon knows. Of any other the log has the code alone.
    let message: String?
    let reason: String?
    let error: String?
  }

  private func read(_ line: Data) {
    guard let line = try? JSONDecoder().decode(FailedStart.self, from: line),
      line.event == "start.failed"
    else { return }
    state.withLock {
      $0.failure = .init(
        step: line.step,
        message: String((line.message ?? "It failed with \(line.error ?? "no word").").prefix(300)),
        reason: line.reason, error: line.error)
    }
  }
}

/// Reads a pipe on one queue. Only split the bytes into lines when the caller needs them.
private final class LineReader: @unchecked Sendable {
  private static let longest = 64 * 1024
  private let descriptor: Int32
  private let log: (Data) -> Void
  private let line: (@Sendable (Data) -> Void)?
  // Used on the queue only.
  private var rest = Data()
  private var source: (any DispatchSourceRead)?

  init(
    _ descriptor: Int32, _ log: @escaping @Sendable (Data) -> Void,
    _ line: (@Sendable (Data) -> Void)?
  ) {
    self.descriptor = descriptor
    self.log = log
    self.line = line
    _ = fcntl(descriptor, F_SETFL, O_NONBLOCK)
  }

  func start(on queue: DispatchQueue) {
    let source = DispatchSource.makeReadSource(fileDescriptor: descriptor, queue: queue)
    source.setEventHandler { [self] in if !drain() { finish() } }
    source.setCancelHandler { [descriptor] in close(descriptor) }
    self.source = source
    source.activate()
  }

  func finish() {
    guard let source else { return }
    _ = drain()
    self.source = nil
    source.cancel()
  }

  /// False at the end of the pipe.
  private func drain() -> Bool {
    var chunk = [UInt8](repeating: 0, count: 64 * 1024)
    while true {
      let count = read(descriptor, &chunk, chunk.count)
      if count < 0 && errno == EINTR { continue }
      if count < 0 { return errno == EAGAIN }
      if count == 0 { return false }
      let data = Data(chunk[..<count])
      log(data)
      guard let line else { continue }
      rest += data
      while let end = rest.firstIndex(of: 10) {
        line(rest[rest.startIndex..<end])
        rest = Data(rest[(end + 1)...])
      }
      if rest.count > Self.longest { rest = Data() }
    }
  }
}

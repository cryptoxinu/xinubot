import Darwin
import Foundation
import HelperCore
import LinkCore
import Synchronization
import XinuProtocol
import XinuSigning

/// Keeps `xinu-link` running beside the daemon (R-351). Its end costs the link and never the daemon, and it is started
/// again for as long as Xinu Bot runs, since the owner may have no other way to this Mac.
public actor LinkKeeper {
  /// So many starts within the window. After that the next one waits until the first of them is as old as the window.
  static let mostStarts = 5
  static let window: Double = 10 * 60
  /// Before the second start, the third and so on.
  static let pauses: [Double] = [0, 1, 2, 4]
  /// How long it has to end by itself, and then after each signal.
  static let orderly: Double = 2

  public struct Parts: Sendable {
    /// The program in the app.
    public var program: String
    public var data: URL
    /// Checked before each start.
    public var isOurs: @Sendable () -> Bool
    public var state: StateBox
    public var secrets: Secrets
    public var commands: any CommandRunner
    public var run: RunFolder
    public var table: any ProcessTable
    public var clock: any HostClock
    /// A port of this Mac that stands for the network, in tests only.
    var loopback: UInt16?
    /// Another launcher, in tests only.
    var launcher: (any DaemonLaunching)?

    public init(
      program: String, data: URL, isOurs: @escaping @Sendable () -> Bool, state: StateBox,
      secrets: Secrets, commands: any CommandRunner, run: RunFolder, table: any ProcessTable,
      clock: any HostClock
    ) {
      self.program = program
      self.data = data
      self.isOurs = isOurs
      self.state = state
      self.secrets = secrets
      self.commands = commands
      self.run = run
      self.table = table
      self.clock = clock
    }

    var gateway: String { run.folder.appending(path: "gateway.sock").path(percentEncoded: false) }
    var pairing: String { run.folder.appending(path: "pairing.sock").path(percentEncoded: false) }
  }

  private struct Seen {
    var isBuilt = false
    var health = LinkHealth.waiting
    var id: LinkKey?
  }

  private let parts: Parts
  private let launcher: any DaemonLaunching
  /// What others read without waiting.
  private let seen = Mutex(Seen())
  /// The daemon's last word on who may call. Before the first one nothing is started: it also says that the daemon serves.
  private var list: LinkAdmitParams?
  private var process: (any RunningDaemon)?
  private var loop: Task<Void, Never>?
  private var starts: [Date] = []
  /// The end that is under way, and of which process.
  private var ending: (pid: Int32, task: Task<Void, Never>)?

  public init(_ parts: Parts) {
    self.parts = parts
    let (program, data) = (parts.program, parts.data)
    let (sockets, loopback) = ([parts.gateway, parts.pairing], parts.loopback)
    launcher =
      parts.launcher
      ?? Launcher(
        plan: {
          LinkSandbox.plan(program: program, sockets: sockets, data: data, loopback: loopback)
        },
        // It writes nothing by itself. What the library says may name an address or a key (rule 12).
        log: { _ in })
    if parts.state.now.isolated == true { seen.withLock { $0.health = .isolated } }
  }

  /// Whether this build has the library. Until it does, the daemon is reached as before the link.
  public nonisolated var isBuilt: Bool { seen.withLock { $0.isBuilt } }
  /// Nil in a build without the library.
  public nonisolated var health: LinkHealth? { seen.withLock { $0.isBuilt ? $0.health : nil } }

  /// Asks the program once, before the daemon starts for the first time.
  public func look() async {
    let answer = await parts.commands.run(parts.program, [LinkExit.check])
    seen.withLock { $0.isBuilt = answer?.status == LinkExit.done }
  }

  /// What the code for a new phone says of the way to this Mac. Nil in a build without the library.
  public nonisolated func place() throws -> LinkPlace? {
    let (isBuilt, health, id) = seen.withLock { ($0.isBuilt, $0.health, $0.id) }
    guard isBuilt else { return nil }
    guard health == .on, let id, let relay = parts.state.now.freeRelay else {
      // On, and yet without its key or its relay: that lasts for a moment.
      throw HelperFailure(.conflict, (health == .on ? .starting : health).sentence)
    }
    return LinkPlace(id: id, relays: [LinkRelay(kind: .free, url: relay)])
  }

  /// `system.link_admit`: the whole list, as the daemon has it now.
  public func admit(_ list: LinkAdmitParams) {
    self.list = list
    send(LinkOrder(allow: list))
    start()
  }

  /// Ends the link and keeps it off, over restarts too (SEC-129). Access is cut also when that could not be written down.
  public func isolate() async throws {
    let kept = Result { try parts.state.change { $0.isolated = true } }
    show(.isolated)
    await end()
    try kept.get()
  }

  public func rejoin() throws {
    try parts.state.change { $0.isolated = nil }
    show(.waiting)
    starts = []
    start()
  }

  /// With the daemon, before Xinu Host ends or everything is stopped.
  public func stop() async {
    list = nil
    await end()
    if parts.state.now.isolated != true { show(.waiting) }
  }

  private var isWanted: Bool {
    list != nil && isBuilt && seen.withLock { $0.health != .isolated } && !parts.run.isStopped
  }

  private func start() {
    guard loop == nil, isWanted else { return }
    loop = Task {
      await self.keep()
      self.loop = nil
      // Wanted again while the last one ended.
      if !Task.isCancelled { self.start() }
    }
  }

  private func end() async {
    let running = loop
    running?.cancel()
    if let process { await quit(process) }
    await running?.value
  }

  private func keep() async {
    while isWanted && !Task.isCancelled {
      let now = parts.clock.now()
      starts.removeAll { now.timeIntervalSince($0) >= Self.window }
      if starts.count >= Self.mostStarts {
        show(.down)
        let rest = Self.window - now.timeIntervalSince(starts[0])
        guard (try? await parts.clock.sleep(seconds: rest)) != nil else { return }
        continue
      }
      starts.append(now)
      show(.starting)
      await runOnce()
      guard isWanted && !Task.isCancelled else { return }
      show(.starting)
      let pause = Self.pauses[min(starts.count, Self.pauses.count) - 1]
      if pause > 0 { guard (try? await parts.clock.sleep(seconds: pause)) != nil else { return } }
    }
  }

  private func runOnce() async {
    guard parts.isOurs(), let key = try? parts.secrets.linkKey(),
      let process = try? launcher.launch()
    else { return }
    self.process = process
    var record: ProcessRecord?
    if case .there(let facts) = parts.table.look(process.pid) {
      let new = ProcessRecord(
        pid: process.pid, facts, role: "link", group: true, boot: parts.table.boot())
      if (try? parts.run.add(new)) != nil { record = new }
    }
    // Without its record Stop would not find it.
    if record == nil { process.signal(SIGKILL) }
    let relay = parts.state.now.freeRelay
    send(
      LinkOrder(
        start: .init(key: base64url(key), gateway: parts.gateway, pairing: parts.pairing),
        allow: list, relays: relay.map { [LinkRelay(kind: .free, url: $0)] },
        choose: relay == nil ? true : nil))
    for await line in process.channel.lines {
      // A line that is no report says nothing.
      if let report = try? JSONDecoder().decode(LinkReport.self, from: line) { take(report) }
    }
    await quit(process)
    self.process = nil
    if let record { parts.run.settle(record, parts.table) }
  }

  private func take(_ report: LinkReport) {
    if let ready = report.ready { seen.withLock { $0.id = ready.id } }
    if let state = report.state { show(state.free == true || state.own == true ? .on : .noRelay) }
    if let chosen = report.chosen, chosen.kind == .free {
      // Not kept, it would be another one at the next start, and no phone would find this Mac there.
      guard (try? parts.state.change { $0.freeRelay = chosen.url }) != nil else { return }
      send(LinkOrder(relays: [chosen]))
    }
  }

  /// Isolated is the owner's word, and only the owner takes it back.
  private func show(_ health: LinkHealth) {
    let isIsolated = parts.state.now.isolated == true
    seen.withLock { seen in
      if !isIsolated || health == .isolated { seen.health = health }
    }
  }

  private func send(_ order: LinkOrder) {
    guard let process, let line = try? JSONEncoder().encode(order) else { return }
    process.channel.send(line)
  }

  /// Whoever asks second waits for the same end, so that no signal goes out twice.
  private func quit(_ process: any RunningDaemon) async {
    if let ending, ending.pid == process.pid { return await ending.task.value }
    let clock = parts.clock
    // Also when whoever asks for the end was cancelled: the end itself goes on.
    let task = Task { await Self.end(process, clock) }
    ending = (process.pid, task)
    await task.value
  }

  /// It ends by itself once its channel is closed.
  private static func end(_ process: any RunningDaemon, _ clock: any HostClock) async {
    process.channel.close(.exit)
    let ended = Task { await process.ended() }
    for signal in [SIGTERM, SIGKILL, nil] as [Int32?] {
      let isOver = Once<Bool>()
      let waiting = Task {
        _ = await ended.value
        isOver.set(true)
      }
      let timer = Task {
        if (try? await clock.sleep(seconds: orderly)) != nil { isOver.set(false) }
      }
      let result = await isOver.wait()
      timer.cancel()
      waiting.cancel()
      if result == true { return }
      if let signal { process.signal(signal) }
    }
  }
}

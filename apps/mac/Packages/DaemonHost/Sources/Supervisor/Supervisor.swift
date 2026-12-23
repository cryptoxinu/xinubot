import Darwin
import Foundation
import HelperCore

public enum HostCondition: Sendable, Equatable {
  /// The owner stopped it, or nothing was started yet.
  case stopped
  case starting
  case running
  /// Another program holds the port. The start is tried again.
  case portTaken(String)
  /// It fell too often. "Try again" starts it.
  case down(String)
  /// A file is not the one that was signed. Nothing starts it.
  case notOurs
}

/// Starts the daemon, starts it again when it falls, and gives up after the fifth time (rule 4).
public actor Supervisor {
  /// Contracts, section 11: the fifth start within ten minutes is the last.
  static let mostStarts = 5
  static let window: Double = 10 * 60
  static let portPause: Double = 10
  /// The way the daemon ends when its port is taken.
  static let portTaken: Int32 = 75
  /// The port belongs to the whole Mac, so another account may hold it too.
  static let portSentence =
    "Another program on this Mac uses the port of Xinu Bot, perhaps Xinu Bot of another account. "
    + "To take another port, quit Xinu Host, run this in Terminal and open it again: "
    + "defaults write \(Bundle.main.bundleIdentifier ?? "") Port -int \(HostAddress.usualPort + 1)"
  static let orderly: Double = 10
  static let afterTerminate: Double = 3

  public struct Parts: Sendable {
    /// Checks the signature of the app and the digests of the daemon's files. It runs before each start.
    public var isOurs: @Sendable () -> Bool
    public var launcher: any DaemonLaunching
    /// Serves the channel until it ends. It calls the closure once the daemon has greeted the helper.
    public var serve: @Sendable (LineChannel, @escaping @Sendable () -> Void) async -> Void
    /// Asks the daemon for an orderly end.
    public var askToEnd: @Sendable () async -> Void
    public var notify: @Sendable (_ code: String, _ text: String) async -> Void
    public var run: RunFolder
    public var table: any ProcessTable
    public var clock: any HostClock

    public init(
      isOurs: @escaping @Sendable () -> Bool, launcher: any DaemonLaunching,
      serve: @escaping @Sendable (LineChannel, @escaping @Sendable () -> Void) async -> Void,
      askToEnd: @escaping @Sendable () async -> Void,
      notify: @escaping @Sendable (String, String) async -> Void, run: RunFolder,
      table: any ProcessTable, clock: any HostClock
    ) {
      self.isOurs = isOurs
      self.launcher = launcher
      self.serve = serve
      self.askToEnd = askToEnd
      self.notify = notify
      self.run = run
      self.table = table
      self.clock = clock
    }
  }

  private let parts: Parts
  private var loop: Task<Void, Never>?
  private var daemon: (any RunningDaemon)?
  private var starts: [Date] = []
  private var isEnding = false
  public private(set) var condition = HostCondition.stopped {
    didSet { if condition != oldValue { for one in watchers.values { one.yield(condition) } } }
  }
  private var watchers: [UUID: AsyncStream<HostCondition>.Continuation] = [:]

  public init(_ parts: Parts) { self.parts = parts }

  /// The condition now and each time it changes.
  public func conditions() -> AsyncStream<HostCondition> {
    let id = UUID()
    let (stream, sink) = AsyncStream.makeStream(of: HostCondition.self)
    watchers[id] = sink
    sink.yield(condition)
    sink.onTermination = { _ in Task { await self.forget(id) } }
    return stream
  }
  private func forget(_ id: UUID) { watchers[id] = nil }

  /// Starts it, also after it stayed down: "Try again" counts from the beginning.
  public func start() {
    guard loop == nil, !parts.run.isStopped else { return }
    starts = []
    isEnding = false
    loop = Task {
      await self.supervise()
      self.loop = nil
    }
  }

  /// An orderly end, before an update or a Stop from the menu.
  public func stop() async {
    isEnding = true
    guard let loop else { return }
    if let daemon {
      let parts = parts
      let asked = Task { await parts.askToEnd() }
      await end(daemon, patience: Self.orderly)
      asked.cancel()
    } else {
      loop.cancel()
    }
    await loop.value
    condition = .stopped
  }

  private func supervise() async {
    while !isEnding && !Task.isCancelled && !parts.run.isStopped {
      condition = .starting
      guard parts.isOurs() else {
        condition = .notOurs
        await parts.notify(
          "security", "A part of Xinu Bot does not match its signature. It was not started.")
        return
      }
      let now = parts.clock.now()
      starts = starts.filter { now.timeIntervalSince($0) < Self.window } + [now]
      let exit = await runOnce()
      if isEnding { return }
      if exit?.code == Self.portTaken {
        // Not a fall: nothing is wrong with the daemon.
        starts.removeLast()
        condition = .portTaken(Self.portSentence)
        guard (try? await parts.clock.sleep(seconds: Self.portPause)) != nil else { return }
        continue
      }
      let end = parts.clock.now()
      starts.removeAll { end.timeIntervalSince($0) >= Self.window }
      if starts.count >= Self.mostStarts {
        let why = Self.reason(exit)
        condition = .down(why)
        await parts.notify("daemon_down", why)
        return
      }
      let pause = Double(1 << max(0, starts.count - 1))
      guard (try? await parts.clock.sleep(seconds: pause)) != nil else { return }
    }
  }

  /// Nil when it could not even be started.
  private func runOnce() async -> DaemonExit? {
    guard let daemon = try? parts.launcher.launch() else { return nil }
    self.daemon = daemon
    let run = parts.run
    let startedAt = parts.table.startTime(daemon.pid)
    if let startedAt {
      // Without the record Stop would not find it, so then it does not run.
      let record = ProcessRecord(
        pid: daemon.pid, startedAt: startedAt, role: "daemon", group: true)
      do { try run.add(record) } catch { daemon.signal(SIGKILL) }
    }
    let serve = parts.serve
    let served = Task {
      await serve(daemon.channel) { Task { await self.greeted(daemon.pid) } }
      // Without its channel it must end by itself. If it hangs, it is ended.
      await self.end(daemon, patience: Self.orderly)
    }
    let exit = await daemon.ended()
    self.daemon = nil
    await served.value
    run.remove(pid: daemon.pid)
    return exit
  }

  private func greeted(_ pid: Int32) {
    if daemon?.pid == pid && condition == .starting { condition = .running }
  }

  private func end(_ daemon: any RunningDaemon, patience: Double) async {
    let clock = parts.clock
    for (signal, seconds) in [(SIGTERM, patience), (SIGKILL, Self.afterTerminate)] {
      let ended =
        (try? await within(seconds: seconds, clock) { await Self.exit(of: daemon) }) != nil
      if ended { return }
      daemon.signal(signal)
    }
    _ = await daemon.ended()
  }

  /// `ended()` that can be cancelled.
  private static func exit(of daemon: any RunningDaemon) async -> DaemonExit? {
    let stream = AsyncStream<DaemonExit> { sink in
      Task {
        sink.yield(await daemon.ended())
        sink.finish()
      }
    }
    for await exit in stream { return exit }
    return nil
  }

  static func reason(_ exit: DaemonExit?) -> String {
    guard let exit else { return "Xinu Bot could not be started." }
    if let failure = exit.failure {
      return "Xinu Bot stopped at the step \(failure.step). \(failure.message)"
    }
    if let code = exit.code { return "Xinu Bot ended five times, last with the code \(code)." }
    return "Xinu Bot was ended five times by a signal."
  }
}

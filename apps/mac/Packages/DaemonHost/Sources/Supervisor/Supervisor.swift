import Darwin
import Foundation
import HelperCore

/// What another program has, and what the owner does about it.
public enum HeldBy: Sendable, Equatable {
  case port, data
  case other(String)

  init(_ failure: DaemonExit.Failure?) {
    switch failure?.reason {
    case "port_taken": self = .port
    case "writer_taken": self = .data
    default: self = .other(failure?.message ?? "Another program holds what Xinu Bot needs.")
    }
  }

  public var sentence: String {
    switch self {
    // The port belongs to the whole Mac, so another account may hold it too.
    case .port:
      "Another program on this Mac uses the port of Xinu Bot, perhaps Xinu Bot of another account. "
        + "To take another port, quit Xinu Host, run this in Terminal and open it again: "
        + "defaults write \(Bundle.main.bundleIdentifier ?? "") Port -int \(HostAddress.usualPort + 1)"
    case .data: "Another Xinu Bot is using this data folder."
    case .other(let why): why
    }
  }
  /// For the menu, which has room for one line.
  public var short: String {
    self == .port ? "Another program uses its port. Health says what to do." : sentence
  }
}

public enum HostCondition: Sendable, Equatable {
  /// The owner stopped it, or nothing was started yet.
  case stopped
  case starting
  /// It speaks the version of this helper and can be asked. Whether it serves, only its own answer says.
  case greeted
  /// It ended, and the next start waits a little.
  case retrying
  /// Another program holds what it needs. The start is tried again.
  case busy(HeldBy)
  /// It fell too often. "Try again" starts it.
  case down(String)
  /// A restore stands still until its owner has said how it goes on. Nothing is wrong with this version.
  case waitsForOwner(String)
  /// A file is not the one that was signed. Nothing starts it.
  case notOurs
}

/// Starts the daemon, and starts it again when it falls. After the fifth time it is started only to say what is wrong, for
/// a while that grows, and then as usual again (rule 4 and R-542): what made it fall may be over, and nobody sits at this
/// Mac to press "Try again".
public actor Supervisor {
  /// Contracts, section 11: the fifth start within ten minutes is the last one for a while.
  static let mostStarts = 5
  static let window: Double = 10 * 60
  static let busyPause: Double = 10
  /// How long it only says what is wrong: this, then twice that, up to the longest.
  static let rescueLasts: Double = 10 * 60
  static let longestRescue: Double = 60 * 60
  /// Before one that fell while it said so is started again.
  static let rescuePause: Double = 15
  /// The way the daemon ends when another program holds its port or its data folder.
  static let busy: Int32 = 75
  static let orderly: Double = 10
  static let afterTerminate: Double = 3

  public struct Parts: Sendable {
    /// Checks the signature of the app and the digests of the daemon's files. It runs before each start.
    public var isOurs: @Sendable () -> Bool
    public var launcher: any DaemonLaunching
    /// Serves the channel until it ends. It calls the closure once the daemon has greeted the helper.
    public var serve: @Sendable (any RunningDaemon, @escaping @Sendable () -> Void) async -> Void
    /// Asks the daemon for an orderly end.
    public var askToEnd: @Sendable () async -> Void
    public var notify: @Sendable (_ code: String, _ text: String) async -> Void
    /// Writes Xinu Host itself down for Stop. Why that failed, or nil; nothing is started without it.
    public var unrecorded: @Sendable () -> Unrecorded?
    /// Why the daemon is not started again after an end, when only the owner can go on from there.
    public var staysDown: @Sendable () -> String?
    /// Ends what was cut in the middle of the data folder. Why nothing may start, when that did not work.
    public var beforeStart: @Sendable () -> String?
    public var run: RunFolder
    public var table: any ProcessTable
    public var clock: any HostClock

    public init(
      isOurs: @escaping @Sendable () -> Bool, launcher: any DaemonLaunching,
      serve: @escaping @Sendable (any RunningDaemon, @escaping @Sendable () -> Void) async -> Void,
      askToEnd: @escaping @Sendable () async -> Void,
      notify: @escaping @Sendable (String, String) async -> Void,
      unrecorded: @escaping @Sendable () -> Unrecorded?,
      staysDown: @escaping @Sendable () -> String? = { nil },
      beforeStart: @escaping @Sendable () -> String? = { nil }, run: RunFolder,
      table: any ProcessTable, clock: any HostClock
    ) {
      self.isOurs = isOurs
      self.launcher = launcher
      self.serve = serve
      self.askToEnd = askToEnd
      self.notify = notify
      self.unrecorded = unrecorded
      self.staysDown = staysDown
      self.beforeStart = beforeStart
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
  /// While its builds change, nothing starts it.
  private(set) var isHeld = false
  /// How often in a row it fell too often.
  private(set) var rescues = 0
  /// While it only says what is wrong.
  private var rescue: Rescue?
  private struct Rescue {
    var isOver = false
    var pause: Task<Void, Never>?
  }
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

  /// Also one that would not end.
  public var isRunning: Bool { daemon != nil }

  /// Starts it, also after it stayed down: "Try again" counts from the beginning.
  public func start() {
    guard !isHeld, !parts.run.isStopped else { return }
    if rescue != nil, !isEnding {
      rescues = 0
      Task { await self.endRescue() }
    }
    guard loop == nil else { return }
    (starts, rescues) = ([], 0)
    isEnding = false
    loop = Task {
      await self.supervise()
      self.loop = nil
    }
  }

  /// An orderly end, before an update or a Stop from the menu. It returns also when the daemon will not end; its record
  /// then stays, and nothing starts beside it.
  public func stop() async {
    isEnding = true
    guard let loop else { return }
    rescue?.pause?.cancel()
    if let daemon {
      guard await endInOrder(daemon) else {
        condition = .down("Xinu Bot could not be ended.")
        return
      }
    } else {
      loop.cancel()
    }
    await loop.value
    condition = .stopped
  }

  /// The process of the daemon that runs now.
  public var pid: Int32? { daemon?.pid }

  /// Ends a daemon that runs and does not work, in the order of a Stop. What starts the next one is what starts it after a
  /// fall. Nothing happens when another one runs by now.
  public func replace(_ pid: Int32) async {
    guard let daemon, daemon.pid == pid, !isEnding else { return }
    _ = await endInOrder(daemon)
  }

  private func endInOrder(_ daemon: any RunningDaemon) async -> Bool {
    let parts = parts
    let asked = Task { await parts.askToEnd() }
    defer { asked.cancel() }
    return await end(daemon, patience: Self.orderly)
  }

  private var mayRun: Bool { !isEnding && !Task.isCancelled && !parts.run.isStopped }
  private func isOurs() async -> Bool {
    if parts.isOurs() { return true }
    condition = .notOurs
    await parts.notify(
      "security", "A part of Xinu Bot does not match its signature. It was not started.")
    return false
  }

  /// Ends the daemon and does this while nothing can start it: both run on this actor, and `work` does not wait. False
  /// when the daemon lives on. Then nothing was done, and nothing either when one that is not ours has the data folder.
  public func whileStopped(_ work: @Sendable () throws -> Void) async throws -> Bool {
    guard !isHeld else { return false }
    await stop()
    guard !isHeld, loop == nil, daemon == nil else { return false }
    let lock: WriterLock
    do { lock = try WriterLock(parts.run) } catch { throw error.failure }
    defer { lock.release() }
    try work()
    return true
  }

  /// The same for work that waits for another program, as a change of builds does. Until it is over nothing starts the
  /// daemon, and no restore begins.
  public func whileHeld(_ work: @Sendable () async throws -> Void) async throws -> Bool {
    guard !isHeld else { return false }
    isHeld = true
    defer { isHeld = false }
    await stop()
    guard loop == nil, daemon == nil else { return false }
    try await work()
    return true
  }

  private func supervise() async {
    while mayRun {
      condition = .starting
      guard await isOurs() else { return }
      let why: String?
      do { why = try settled() } catch {
        guard await waits(for: error.by) else { return }
        continue
      }
      if let why { return await wait(why) }
      let now = parts.clock.now()
      starts = starts.filter { now.timeIntervalSince($0) < Self.window } + [now]
      let ended = await runOnce()
      if isEnding { return }
      if let why = parts.staysDown() { return await wait(why) }
      if case .ended(let exit) = ended, exit.code == Self.busy {
        // Not a fall: nothing is wrong with the daemon.
        starts.removeLast()
        guard await waits(for: HeldBy(exit.failure)) else { return }
        continue
      }
      let end = parts.clock.now()
      if end.timeIntervalSince(now) >= Self.window { rescues = 0 }
      starts.removeAll { end.timeIntervalSince($0) >= Self.window }
      if starts.count >= Self.mostStarts {
        let why = Self.reason(ended)
        let isFull = Self.isFull(ended)
        condition = .down(why)
        // It is said once, not each time that it was tried again.
        if rescues == 0 { await parts.notify("daemon_down", why) }
        rescues += 1
        guard await sayWhatIsWrong(isFull: isFull) else { return }
        starts = []
        continue
      }
      condition = .retrying
      let pause = Double(1 << max(0, starts.count - 1))
      guard (try? await parts.clock.sleep(seconds: pause)) != nil else { return }
    }
  }

  /// Not beside a daemon that still writes to the data folder. The lock is free again before ours starts, which takes it.
  private func settled() throws(WriterLock.Fault) -> String? {
    let lock = try WriterLock(parts.run)
    defer { lock.release() }
    return parts.beforeStart()
  }

  /// False when it was ended meanwhile.
  private func waits(for other: HeldBy) async -> Bool {
    condition = .busy(other)
    return (try? await parts.clock.sleep(seconds: Self.busyPause)) != nil
  }

  /// It answers the devices of the owner, and does nothing else. False when nothing may be started after it.
  private func sayWhatIsWrong(isFull: Bool) async -> Bool {
    if isEnding { return false }
    let clock = parts.clock
    // A full disk is over as soon as somebody makes room, and nothing else has to be put right.
    let times = isFull ? 0 : min(rescues - 1, 10)
    let lasts = min(Self.rescueLasts * Double(1 << times), Self.longestRescue)
    rescue = Rescue()
    let time = Task {
      guard (try? await clock.sleep(seconds: lasts)) != nil else { return }
      await self.endRescue()
    }
    defer {
      time.cancel()
      rescue = nil
    }
    while mayRun, rescue?.isOver == false {
      guard await isOurs() else { return false }
      _ = await runOnce(rescues: true)
      guard mayRun, rescue?.isOver == false else { break }
      // Also this one may fall, on a disk that is full for example.
      let pause = Task { _ = try? await clock.sleep(seconds: Self.rescuePause) }
      rescue?.pause = pause
      await pause.value
    }
    return mayRun
  }
  private func endRescue() async {
    guard rescue != nil else { return }
    rescue?.isOver = true
    rescue?.pause?.cancel()
    if let daemon { _ = await endInOrder(daemon) }
  }

  private func wait(_ why: String) async {
    condition = .waitsForOwner(why)
    await parts.notify("daemon_down", why)
  }

  private enum Run {
    /// Why nothing was started, or was not left running.
    case refused(String)
    case unrecorded(Unrecorded)
    case ended(DaemonExit)
  }

  private func runOnce(rescues: Bool = false) async -> Run {
    // Without its record Stop would not find a process, so then it does not run.
    if let why = parts.unrecorded() { return .unrecorded(why) }
    guard let daemon = try? parts.launcher.launch(rescues: rescues) else {
      return .refused("Xinu Bot could not be started.")
    }
    self.daemon = daemon
    let record: Result<ProcessRecord, Unrecorded>
    do throws(Unrecorded) {
      record = .success(try parts.run.add(.daemon, daemon, parts.table))
    } catch {
      record = .failure(error)
      daemon.signal(SIGKILL)
    }
    let serve = parts.serve
    let served = Task {
      await serve(daemon) { Task { await self.greeted(daemon.pid) } }
      // Without its channel it must end by itself. If it hangs, it is ended.
      await self.end(daemon, patience: Self.orderly)
    }
    let exit = await daemon.ended()
    self.daemon = nil
    await served.value
    let written: ProcessRecord
    switch record {
    case .success(let one): written = one
    case .failure(let why):
      // It can end before it was looked at. Then how it ended counts, if nothing of it is left.
      let isOver = parts.table.look(daemon.pid) == .gone
      return isOver && parts.table.members(of: daemon.pid)?.isEmpty == true
        ? .ended(exit) : .unrecorded(why)
    }
    // A child of it may live on, and Stop finds it only through this record.
    parts.run.settle(written, parts.table)
    return .ended(exit)
  }

  private func greeted(_ pid: Int32) {
    if daemon?.pid == pid && condition == .starting { condition = .greeted }
  }

  /// False when it lives on after a KILL, as one can that waits inside the kernel.
  @discardableResult
  private func end(_ daemon: any RunningDaemon, patience: Double) async -> Bool {
    let clock = parts.clock
    let steps = [(patience, SIGTERM), (Self.afterTerminate, SIGKILL), (Self.afterTerminate, nil)]
    for (seconds, signal) in steps {
      let exit = try? await within(seconds: seconds, clock) { await Self.exit(of: daemon) }
      if exit != nil { return true }
      if let signal { daemon.signal(signal) }
    }
    return false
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

  static let fullDisk =
    "The disk of this Mac is full, so Xinu Bot cannot start. Make some room: "
    + "it tries again by itself every ten minutes."

  private static func isFull(_ run: Run) -> Bool {
    switch run {
    case .refused: false
    case .unrecorded(let why): why.isFull
    case .ended(let how): how.failure?.error == "disk_low"
    }
  }

  private static func reason(_ run: Run) -> String {
    let exit: DaemonExit
    switch run {
    case .refused(let why): return why
    case .unrecorded(let why): return why.isFull ? fullDisk : why.sentence
    case .ended(let how): exit = how
    }
    if isFull(run) { return fullDisk }
    if let failure = exit.failure {
      return "Xinu Bot stopped at the step \(failure.step). \(failure.message)"
    }
    if let code = exit.code { return "Xinu Bot ended five times, last with the code \(code)." }
    return "Xinu Bot was ended five times by a signal."
  }
}

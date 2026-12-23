import Foundation
import HelperCore
import Synchronization
import XinuProtocol

public enum PauseAnswer: Sendable, Equatable {
  case paused
  /// The daemon did not answer in time. The menu then offers "Stop".
  case noAnswer
  case refused(String)
}

/// How Xinu Bot is, as far as this Mac can say. "Serving" rests on an answer that was just given.
public enum HostState: Sendable, Equatable {
  case stopping
  case stopped
  /// A Stop was asked for, and something may still run.
  case stopIncomplete
  case starting
  case serving
  /// It runs, and does not answer.
  case silent
  case retrying
  case busy(HeldBy)
  case down(String)
  case notOurs
}

/// One look: everything in it is of the same moment and the same daemon.
public struct HostView: Sendable {
  public var state: HostState
  /// The answer of the daemon that runs now. Nil when it gave none.
  public var status: DaemonStatus?
  public var inputs: HealthInputs
  public var rows: [HealthRow] { healthRows(inputs) }
}

/// Everything behind the menu: the helper, the daemon it keeps running, and what the owner can do at the Mac.
public final class HostCore: Sendable {
  /// How long "Pause" waits before the menu offers "Stop".
  static let pausePatience: Double = 2

  public struct Parts: Sendable {
    public var service: HelperService
    public var monitor: HealthMonitor
    public var state: StateBox
    public var clock: any HostClock
    public var run: RunFolder
    public var table: any ProcessTable
    public var launchd: any Launchd
    public var launcher: any DaemonLaunching
    public var isOurs: @Sendable () -> Bool
    public var notices: any Notifying
    /// The jobs of launchd that a Stop turned off.
    public var labels: [String]

    public init(
      service: HelperService, monitor: HealthMonitor, state: StateBox, clock: any HostClock,
      run: RunFolder, table: any ProcessTable, launchd: any Launchd,
      launcher: any DaemonLaunching, isOurs: @escaping @Sendable () -> Bool,
      notices: any Notifying, labels: [String]
    ) {
      self.service = service
      self.monitor = monitor
      self.state = state
      self.clock = clock
      self.run = run
      self.table = table
      self.launchd = launchd
      self.launcher = launcher
      self.isOurs = isOurs
      self.notices = notices
      self.labels = labels
    }
  }

  /// How long a status may take, and how long a daemon that never answered yet counts as starting.
  static let statusPatience: Double = 5
  static let startPatience: Double = 60

  private struct Greeting {
    let peer: RpcPeer
    let at: Date
    var hasAnswered = false
  }
  private final class Line: Sendable {
    let now = Mutex<Greeting?>(nil)
    let isStopping = Mutex(false)
    /// Also when the mark itself could not be written.
    let stopFailed = Mutex(false)
    var peer: RpcPeer? { now.withLock { $0?.peer } }
  }

  private let parts: Parts
  private let line = Line()
  public let supervisor: Supervisor
  public var service: HelperService { parts.service }
  public var monitor: HealthMonitor { parts.monitor }

  public init(_ parts: Parts) {
    self.parts = parts
    let (line, service, notices, clock) = (line, parts.service, parts.notices, parts.clock)
    supervisor = Supervisor(
      .init(
        isOurs: parts.isOurs, launcher: parts.launcher,
        serve: { channel, greeted in
          _ = await service.serve(channel) { peer in
            line.now.withLock { $0 = Greeting(peer: peer, at: clock.now()) }
            greeted()
          }
          line.now.withLock { $0 = nil }
        },
        askToEnd: {
          guard let peer = line.peer else { return }
          let _: Done? = try? await peer.call(.daemonShutdown, Nothing())
        },
        notify: { code, text in _ = await notices.show(title: noticeTitle(code), text: text) },
        isRecorded: { Self.writeDown(parts) }, run: parts.run, table: parts.table,
        clock: parts.clock))
  }

  /// This process, so that Stop finds it.
  private static func writeDown(_ parts: Parts) -> Bool {
    let pid = getpid()
    guard case .there(let facts) = parts.table.look(pid) else { return false }
    let record = ProcessRecord(
      pid: pid, facts, role: "host", group: false, boot: parts.table.boot())
    return (try? parts.run.add(record)) != nil
  }

  /// Writes itself down for Stop, looks at the Mac once, and starts the daemon unless the owner stopped it.
  public func begin() async {
    // What an earlier run left behind and has ended since.
    for record in parts.run.records().all { parts.run.settle(record, parts.table) }
    _ = Self.writeDown(parts)
    // Before the daemon can ask for a credential, every protection was looked at.
    await parts.monitor.check()
    await supervisor.start()
  }

  /// The orderly end of the app: the daemon ends first.
  public func end() async {
    await supervisor.stop()
    parts.run.remove(pid: getpid())
  }

  public var stopMark: StopMark {
    line.stopFailed.withLock { $0 } ? .incomplete : parts.run.mark
  }
  public var isStopped: Bool { stopMark != .none }

  /// The Stop of the menu. The tool learns the records before the daemon is asked to end, and ends what is left, this app
  /// too. Returns only when it could not: then something still runs, or nobody knows.
  public func stopEverything(_ start: @Sendable () throws -> any StopTool) async {
    line.isStopping.withLock { $0 = true }
    defer { line.isStopping.withLock { $0 = false } }
    guard let tool = try? start() else {
      line.stopFailed.withLock { $0 = true }
      try? parts.run.markStopped(.incomplete)
      return await supervisor.stop()
    }
    await tool.noted()
    let ending = Task {
      await supervisor.stop()
      tool.goOn()
    }
    let isDone = await tool.verdict()
    ending.cancel()
    guard !isDone else { return }
    line.stopFailed.withLock { $0 = true }
    if parts.run.mark == .none { try? parts.run.markStopped(.incomplete) }
  }

  /// After a Stop: with local authentication only, and the daemon comes back paused.
  public func startAgain() async throws -> Bool {
    guard try await service.confirm(.start) else { return false }
    for label in parts.labels where await !parts.launchd.enable(label) {
      throw HelperFailure(.toolFailed, "macOS did not turn the start at login on again")
    }
    try parts.run.clearStopped()
    line.stopFailed.withLock { $0 = false }
    await supervisor.start()
    return true
  }

  /// The daemon, while it can be asked.
  public func daemon() throws -> any DaemonCalling {
    guard let peer = line.peer else {
      throw HelperFailure(.toolFailed, "Xinu Bot is not running")
    }
    return peer
  }

  /// One question to the daemon that runs now, within a few seconds. An answer of one that ended meanwhile is none.
  private func ask() async -> (condition: HostCondition, status: DaemonStatus?) {
    guard let peer = line.peer else { return (await supervisor.condition, nil) }
    let status: DaemonStatus? = try? await within(seconds: Self.statusPatience, parts.clock) {
      try await peer.call(.daemonStatus, Nothing())
    }
    let condition = await supervisor.condition
    let isSame = line.now.withLock { now in
      guard now?.peer === peer else { return false }
      if status != nil { now?.hasAnswered = true }
      return true
    }
    return (condition, isSame ? status : nil)
  }

  private func state(_ condition: HostCondition, _ status: DaemonStatus?) -> HostState {
    if line.isStopping.withLock({ $0 }) { return .stopping }
    switch stopMark {
    case .incomplete: return .stopIncomplete
    case .stopped: return .stopped
    case .none: break
    }
    switch condition {
    case .stopped: return .stopped
    case .starting: return .starting
    case .retrying: return .retrying
    case .busy(let why): return .busy(why)
    case .down(let why): return .down(why)
    case .notOurs: return .notOurs
    case .greeted:
      if let status { return status.serving ? .serving : .starting }
      let isNew = line.now.withLock { now in
        guard let now else { return true }
        return !now.hasAnswered
          && parts.clock.now().timeIntervalSince(now.at) < Self.startPatience
      }
      return isNew ? .starting : .silent
    }
  }

  public func look() async -> HostView {
    let (condition, status) = await ask()
    let state = state(condition, status)
    var inputs = monitor.inputs()
    inputs.daemonEpoch = status?.epoch
    inputs.reported = status?.components ?? []
    inputs.daemon =
      switch state {
      case .stopping: .stopping
      case .stopped: .stopped
      case .stopIncomplete: .stopIncomplete
      case .starting: .starting
      case .serving: .running
      case .silent: .silent
      case .retrying: .retrying
      case .busy(let what): .down(what.sentence)
      case .down(let why): .down(why)
      case .notOurs: .down("Xinu Bot was not started.")
      }
    inputs.signatureFault = state == .notOurs
    return HostView(state: state, status: status, inputs: inputs)
  }

  /// Says "paused" only on the daemon's word.
  public func pause() async -> PauseAnswer {
    guard let daemon = try? daemon() else { return .noAnswer }
    do {
      let done: Done = try await within(seconds: Self.pausePatience, parts.clock) {
        try await daemon.call(.daemonPause, Nothing())
      }
      return done.ok ? .paused : .refused("Xinu Bot did not pause.")
    } catch let failure as HelperFailure where failure.code != .timeout {
      return .refused(failure.message)
    } catch {
      return .noAnswer
    }
  }

  public func resume() async throws -> Bool {
    let daemon = try daemon()
    guard try await service.confirm(.resume) else { return false }
    let done: Done = try await daemon.call(.daemonResume, Nothing())
    return done.ok
  }

  /// Here at once, and at the daemon when it answers. It learns of it at its next start otherwise.
  public func revoke(_ deviceId: String) async throws {
    try service.enrolment.deviceRevoked(deviceId, keyIds: [])
    let _: Done = try await daemon().call(.daemonDeviceRevoke, DeviceParams(deviceId: deviceId))
  }

  public func devices() async throws -> [DeviceRecord] {
    let list: DevicesAnswer = try await daemon().call(.daemonDeviceList, Nothing())
    return list.devices
  }
}

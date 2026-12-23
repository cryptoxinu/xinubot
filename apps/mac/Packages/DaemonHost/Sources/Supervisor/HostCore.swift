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

  private final class Line: Sendable {
    let peer = Mutex<RpcPeer?>(nil)
  }

  private let parts: Parts
  private let line = Line()
  public let supervisor: Supervisor
  public var service: HelperService { parts.service }
  public var monitor: HealthMonitor { parts.monitor }

  public init(_ parts: Parts) {
    self.parts = parts
    let (line, service, notices) = (line, parts.service, parts.notices)
    supervisor = Supervisor(
      .init(
        isOurs: parts.isOurs, launcher: parts.launcher,
        serve: { channel, greeted in
          _ = await service.serve(channel) { peer in
            line.peer.withLock { $0 = peer }
            greeted()
          }
          line.peer.withLock { $0 = nil }
        },
        askToEnd: {
          guard let peer = line.peer.withLock({ $0 }) else { return }
          let _: Done? = try? await peer.call(.daemonShutdown, Nothing())
        },
        notify: { code, text in _ = await notices.show(title: noticeTitle(code), text: text) },
        run: parts.run, table: parts.table, clock: parts.clock))
  }

  /// Writes itself down for Stop, looks at the Mac once, and starts the daemon unless the owner stopped it.
  public func begin() async {
    let pid = getpid()
    if let startedAt = parts.table.startTime(pid) {
      let record = ProcessRecord(pid: pid, startedAt: startedAt, role: "host", group: false)
      try? parts.run.add(record)
    }
    // Before the daemon can ask for a credential, every protection was looked at.
    await parts.monitor.check()
    await supervisor.start()
  }

  /// The orderly end of the app: the daemon ends first.
  public func end() async {
    await supervisor.stop()
    parts.run.remove(pid: getpid())
  }

  public var isStopped: Bool { parts.run.isStopped }

  /// After a Stop: with local authentication only, and the daemon comes back paused.
  public func startAgain() async throws -> Bool {
    guard try await service.confirm(.start) else { return false }
    for label in parts.labels { parts.launchd.enable(label) }
    try parts.run.clearStopped()
    await supervisor.start()
    return true
  }

  /// The daemon, while it can be asked.
  public func daemon() throws -> any DaemonCalling {
    guard let peer = line.peer.withLock({ $0 }) else {
      throw HelperFailure(.toolFailed, "Xinu Bot is not running")
    }
    return peer
  }

  public func status() async -> DaemonStatus? {
    try? await daemon().call(.daemonStatus, Nothing())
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

  public func rows() async -> [HealthRow] {
    var inputs = monitor.inputs()
    let status = await status()
    inputs.daemonEpoch = status?.epoch
    inputs.reported = status?.components ?? []
    switch await supervisor.condition {
    case .stopped: inputs.daemon = .stopped
    case .starting: inputs.daemon = .starting
    case .running: inputs.daemon = .running
    case .portTaken(let why), .down(let why): inputs.daemon = .down(why)
    case .notOurs:
      inputs.daemon = .down("Xinu Bot was not started.")
      inputs.signatureFault = true
    }
    return healthRows(inputs)
  }
}

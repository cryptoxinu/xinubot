import Foundation
import Synchronization
import XinuProtocol

/// Reads the state of the Mac at start, on wake and every 15 minutes, and keeps the last answer.
public final class HealthMonitor: Sendable {
  public static let interval: Double = 15 * 60

  private let state: StateBox
  private let posture: Posture
  private let commands: any CommandRunner
  private let permissions: any Permissions
  private let mac: any MacFacts
  private let clock: any HostClock
  private let version: String
  private let port: Int
  private let enteredName: @Sendable () -> String?
  private let profile: @Sendable () -> Data?
  private let installation: ThisInstallation
  private let last = Mutex(HealthInputs())
  private let checks = OneAtATime()

  public init(
    state: StateBox, posture: Posture, commands: any CommandRunner, permissions: any Permissions,
    mac: any MacFacts, clock: any HostClock, version: String,
    port: Int = HostAddress.usualPort, enteredName: @escaping @Sendable () -> String? = { nil },
    profile: @escaping @Sendable () -> Data?, installation: ThisInstallation = ThisInstallation()
  ) {
    self.state = state
    self.posture = posture
    self.commands = commands
    self.permissions = permissions
    self.mac = mac
    self.clock = clock
    self.version = version
    self.port = port
    self.enteredName = enteredName
    self.profile = profile
    self.installation = installation
    // The start of the Mac is compared once, for as long as the app runs.
    let boot = mac.bootTime()
    let before = state.now.bootTime
    // macOS moves this value a little when it sets the clock.
    let moved = before.map { abs($0 - boot) > 60_000 } ?? false
    last.withLock { $0.restarted = moved }
    if before == nil || moved { try? state.change { $0.bootTime = boot } }
  }

  /// Checks that are asked for at the same time are one.
  public func check() async { await checks.run { await self.readAll() } }

  private func readAll() async {
    let reading = await posture.read()
    let network = await commands.run(Posture.network, ["status", "--json"])
    let served = await commands.run(Posture.network, ["serve", "status", "--json"])
    let now = state.now
    let dates = HostDates.read(
      profile: profile(), network: network, membershipEnds: now.membershipEnds)
    let good = Switches.namespaces.filter { permissions.status($0) == .ok }
    // A record that cannot be written is written at the next check.
    try? state.change { state in for name in good { state.lastGood[name] = version } }
    try? AuthorityVerifier(state: state).prune(now: clock.now())
    try? PolicyRules(state: state).prune(now: clock.now())
    last.withLock { last in
      last.isChecked = true
      last.posture = reading.findings
      last.administrators = reading.administrators
      last.dates = dates
      last.address = HostAddress.read(served, port: port, entered: enteredName())
    }
  }

  /// Every 15 minutes. The first check is made by the start of the app, which waits for it.
  public func run() async {
    while (try? await clock.sleep(seconds: Self.interval)) != nil { await check() }
  }

  /// What a start of the daemon is told. It keeps this address until its next start.
  public func addressForStart() -> HostAddress {
    last.withLock { last in
      last.startedWith = last.address
      return last.address
    }
  }

  /// What the daemon and the link hold open for others now. Nil when nobody knows.
  public func saw(openPorts: [String]?) { last.withLock { $0.openPorts = openPorts ?? [] } }

  /// For `system.health`. The app makes the first check before it starts the daemon.
  public func postureRows() -> [PostureCheck] { last.withLock { $0.posture.map(\.row) } }
  public func dateRows() -> [DateRow] { last.withLock { $0.dates.rows } }

  /// The rows of the window. What changes often is read now; the rest is of the last check.
  public func inputs() -> HealthInputs {
    var inputs = last.withLock { $0 }
    let now = state.now
    let session = mac.session()
    inputs.locked = session.locked
    inputs.atScreen = session.onConsole
    inputs.epoch = now.epoch
    inputs.lastGood = now.lastGood
    inputs.version = version
    inputs.now = clock.now()
    inputs.memory = mac.memory()
    inputs.volume = mac.volume()
    inputs.textsLeave = now.textsLeave(on: mac.macosBuild())
    inputs.operatorName = installation.record?.operatorName
    inputs.host = installation.host(now: clock.millis())
    inputs.permissions = Switches.namespaces.map { name in
      HelperNamespace(
        name: name, switchOn: now.switches.contains(name),
        permission: .init(rawValue: permissions.status(name).rawValue))
    }
    return inputs
  }
}

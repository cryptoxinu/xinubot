import Backup
import DaemonHost
import Foundation
import HelperCore
import Observation
import ServiceManagement
import XinuProtocol

/// What the menu and the windows show.
@MainActor @Observable
final class HostModel {
  private(set) var state = HostState.starting
  private(set) var isPaused = false
  /// "Pause" had no answer, so the menu offers "Stop" first.
  private(set) var pauseFailed = false
  private(set) var waiting = 0
  /// What the last look at the Mac and the daemon gave.
  private(set) var inputs = HealthInputs()
  private(set) var rows: [HealthRow] = []
  /// Revoked here, and the daemon has not said that it knows.
  private(set) var pendingRevocations: Set<String> = []
  private(set) var needsLoginApproval = false
  /// Nil until the Mac was looked at once.
  private(set) var setup: [SetupStep]?
  var stepsLeft: Int? { setup.map { $0.count { $0.state == .open } } }
  var isStopped: Bool { state == .stopped || state == .stopIncomplete }
  /// This Mac serves a bot on another one only while nobody has stopped it here.
  private var mayHelp: Bool { !isStopped && state != .stopping }
  /// A relay that the owner chose is being tried.
  private(set) var isConnecting = false
  /// One sentence when something the owner asked for did not work. The app shows it, whether a window is open or not.
  var fault: String? { didSet { if let fault { tell(fault) } } }

  @ObservationIgnored let core: HostCore
  @ObservationIgnored private let watch: DaemonWatch
  /// The backups, and a restore.
  @ObservationIgnored let backup: BackupModel
  /// The copy that the owner of a hosted installation has sent back (R-725).
  @ObservationIgnored private let ownersCopy: OwnersCopy
  /// An export of the owner that is opened here. It needs nothing of the daemon.
  @ObservationIgnored let exports: ExportFlow
  /// The bot's own Mac.
  @ObservationIgnored let mac: OwnMacModel
  /// This Mac in the service of a bot on another one. Nil while that is off.
  @ObservationIgnored let helper: HelperDesk?
  @ObservationIgnored private let login: LoginStart
  /// It belongs to another person than this computer.
  var isHosted: Bool { core.service.installation.isHosted }
  @ObservationIgnored var tell: (String) -> Void = { _ in }
  /// Ends the app and has it started anew. Set by the part that knows how the app ends.
  @ObservationIgnored var leaveForNewStart: @MainActor () async -> Void = {}
  @ObservationIgnored private let looks = OneAtATime()

  init(
    core: HostCore, watch: DaemonWatch, backup: BackupModel, ownersCopy: OwnersCopy,
    exports: ExportFlow, mac: OwnMacModel, login: LoginStart, helper: HelperDesk? = nil
  ) {
    self.core = core
    self.watch = watch
    self.backup = backup
    self.ownersCopy = ownersCopy
    self.exports = exports
    self.mac = mac
    self.login = login
    self.helper = helper
    state =
      core.stopMark == .none ? .starting : core.stopMark == .stopped ? .stopped : .stopIncomplete
  }

  /// Follows the daemon until the app ends.
  func run() async {
    async let _: Void = core.monitor.run()
    async let _: Void = poll()
    async let _: Void = watch.run()
    await core.begin()
    for await _ in await core.supervisor.conditions() { await refresh() }
  }

  private func poll() async {
    while !Task.isCancelled {
      // It says by itself that it was greeted, and nobody says when it begins to serve.
      try? await Task.sleep(for: .seconds(state == .starting ? 2 : 15))
      await refresh()
    }
  }

  func refresh() async {
    await looks.run { [self] in
      let view = await core.look()
      let login = await Task.detached { [login] in await login.status() }.value
      await show(view, login)
      await core.followHost(view.state)
      await helper?.runs(mayHelp)
      await followBackup()
    }
  }

  /// A restore has changed things that the owner reads before Xinu Bot goes on, or before a signature counts again.
  private func followBackup() async {
    if !isStopped { await ownersCopy.look(isDown: isDown) }
    guard state == .serving else { return }
    await backup.follow(isPaused: isPaused)
  }

  /// The daemon does not run and will not by itself.
  private var isDown: Bool {
    switch state {
    case .down, .waitsForOwner: true
    default: false
    }
  }

  private func warnBeforeExpiry() {
    let defaults = UserDefaults.standard
    let expiry = defaults.double(forKey: "privateUpdatesExpire")
    let today = Calendar.current.startOfDay(for: .now).timeIntervalSince1970
    guard expiry > 0, defaults.double(forKey: "privateUpdatesWarned") < today,
      let warning = UpdateReader.warning(until: Date(timeIntervalSince1970: expiry))
    else { return }
    defaults.set(today, forKey: "privateUpdatesWarned")
    tell(warning)
  }

  private func show(_ view: HostView, _ login: SMAppService.Status) {
    if view.state == .serving { warnBeforeExpiry() }
    state = view.state
    // Only a fresh answer counts; the last one says nothing about now.
    isPaused = view.state == .serving && view.status?.paused == true
    waiting = (view.status?.counts.values ?? [:].values).reduce(0) { sum, value in
      if case .integer(let count) = value { sum + Int(count) } else { sum }
    }
    if view.state != .serving && view.state != .silent { pauseFailed = false }
    inputs = view.inputs
    if rows != view.rows { rows = view.rows }
    if pendingRevocations != view.pendingRevocations {
      pendingRevocations = view.pendingRevocations
    }
    needsLoginApproval = login == .requiresApproval
    let steps =
      view.inputs.isChecked ? setupSteps(view.inputs, startsAtLogin: login == .enabled) : nil
    if setup != steps { setup = steps }
  }

  /// What was open to another Mac may have died while this one slept.
  func woke() async {
    helper?.mac.woke()
    await look()
  }

  /// Looks at the Mac again and shows what it found.
  func look() async {
    await core.monitor.check()
    await refresh()
  }

  var headline: String {
    switch state {
    case .stopping: "Stopping"
    case .stopped: "Stopped"
    case .stopIncomplete: "Stop incomplete"
    case .starting: "Starting"
    case .restoring: "Coming back from a backup"
    case .serving: isPaused ? "Paused" : "Running"
    case .silent: "Not answering"
    case .retrying: "Ended, starts again soon"
    case .busy(.port): "Waiting for its port"
    case .busy: "Waiting"
    case .down: "Not running"
    case .waitsForOwner: "The restore has stopped"
    case .notOurs: "Not started: a part does not match its signature"
    }
  }

  var reason: String? {
    switch state {
    case .busy(let what): what.short
    case .down(let why), .waitsForOwner(let why): why
    case .stopped: "What may have taken effect is listed after a start."
    case .stopIncomplete: "Something may still run. Health says what to do."
    case .silent: "Stop it if it must not go on."
    case .serving: diskLine(rows)
    default: nil
    }
  }

  var symbol: String {
    if rows.contains(where: { $0.weight == .critical }) { return "exclamationmark.triangle.fill" }
    return switch state {
    case .notOurs, .stopIncomplete, .silent, .waitsForOwner: "exclamationmark.triangle.fill"
    case .stopped: "stop.circle"
    case .serving: isPaused ? "pause.circle" : "server.rack"
    default: "circle.dotted"
    }
  }

  func pause() async {
    let answer = await core.pause()
    pauseFailed = answer != .paused
    if case .refused(let why) = answer { fault = why }
    await refresh()
  }

  func resume() async {
    await attempt { _ = try await self.core.resume() }
    await refresh()
  }

  func startAgain() async {
    await attempt { _ = try await self.core.startAgain() }
    await refresh()
  }

  /// Comes back only when something may still run, as the app ends with everything else.
  func stopEverything(_ tool: @escaping @Sendable () throws -> any StopTool) async {
    state = .stopping
    await core.stopEverything(tool)
    await refresh()
    if state == .stopIncomplete {
      fault = "Stop is incomplete. Something of Xinu Bot may still run. Health says what to do."
    }
  }

  /// Ends the app so that launchd starts it anew. Comes back when a Stop was first, or when the daemon did not end.
  func startAnew(_ hold: @MainActor () async -> Void, _ leave: () -> Void) async {
    let isOver = await core.endForNewStart()
    // The question before a Stop may be open. Its answer goes first.
    await hold()
    if isOver && core.mayStartAnew && state != .stopping { leave() }
    if core.mayStartAnew && state != .stopping { await core.supervisor.start() }
    await refresh()
  }

  /// Off, and for the backups the daemon looks at once, so that each device says it (R-546). False when it stayed on.
  func turnOff(_ name: String) async throws -> Bool {
    guard try await core.service.switches.turnOff(name) else { return false }
    if name == "backup" {
      let _: Done? = try? await core.daemon().call(.daemonBackupLook, Nothing())
    }
    return true
  }

  func isolate() async {
    await attempt { try await self.core.isolate() }
    await refresh()
  }

  func rejoin() async {
    await attempt { try await self.core.rejoin() }
    await refresh()
  }

  func connect(by choice: LinkChoice) async {
    guard !isConnecting else { return }
    isConnecting = true
    await attempt { try await self.core.connect(by: choice) }
    isConnecting = false
    await refresh()
  }

  func tryAgain() async { await core.supervisor.start() }

  /// Runs what a button asks for and keeps the reason when it did not work.
  func attempt(_ work: () async throws -> Void) async {
    do {
      try await work()
    } catch let failure as HelperFailure {
      fault = failure.message.prefix(1).uppercased() + failure.message.dropFirst() + "."
    } catch is CancellationError {
    } catch {
      fault = "That did not work."
    }
  }
}

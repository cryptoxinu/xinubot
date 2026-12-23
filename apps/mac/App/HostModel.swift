import DaemonHost
import Foundation
import HelperCore
import Observation
import ServiceManagement
import XinuProtocol

/// What the menu and the windows show.
@MainActor @Observable
final class HostModel {
  private(set) var condition = HostCondition.starting
  private(set) var isStopped = false
  private(set) var isPaused = false
  /// "Pause" had no answer, so the menu offers "Stop" first.
  private(set) var pauseFailed = false
  private(set) var waiting = 0
  private(set) var rows: [HealthRow] = []
  private(set) var needsLoginApproval = false
  private(set) var setup: [SetupStep] = []
  var stepsLeft: Int { setup.count { !$0.isDone } }
  var fault: String?

  @ObservationIgnored let core: HostCore
  /// The namespaces that this build can do something with.
  @ObservationIgnored let available: Set<String>

  init(core: HostCore, available: Set<String> = []) {
    self.core = core
    self.available = available
    isStopped = core.isStopped
  }

  /// Follows the daemon until the app ends.
  func run() async {
    async let _: Void = core.monitor.run()
    async let _: Void = poll()
    await core.begin()
    for await now in await core.supervisor.conditions() {
      condition = now
      await refresh()
    }
  }

  private func poll() async {
    while !Task.isCancelled {
      try? await Task.sleep(for: .seconds(15))
      await refresh()
    }
  }

  func refresh() async {
    let status = await core.status()
    let rows = await core.rows()
    if let status {
      isPaused = status.paused
      waiting = status.counts.values.reduce(0) { sum, value in
        if case .integer(let count) = value { sum + Int(count) } else { sum }
      }
    }
    if self.rows != rows { self.rows = rows }
    isStopped = core.isStopped
    let login = SMAppService.agent(plistName: HostConfig.agentFile).status
    needsLoginApproval = login == .requiresApproval
    let steps = setupSteps(core.monitor.inputs(), startsAtLogin: login == .enabled)
    if setup != steps { setup = steps }
  }

  /// Looks at the Mac again and shows what it found.
  func look() async {
    await core.monitor.check()
    await refresh()
  }

  var headline: String {
    if isStopped { return "Stopped" }
    return switch condition {
    case .starting: "Starting"
    case .running: isPaused ? "Paused" : "Running"
    case .portTaken: "Waiting for its port"
    case .down: "Not running"
    case .notOurs: "Not started: a part does not match its signature"
    case .stopped: "Not running"
    }
  }

  var reason: String? {
    switch condition {
    case .portTaken: "Another program uses its port. Health says what to do."
    case .down(let why): why
    default: isStopped ? "What may have taken effect is listed after a start." : nil
    }
  }

  var symbol: String {
    if rows.contains(where: { $0.weight == .critical }) || condition == .notOurs {
      return "exclamationmark.triangle.fill"
    }
    if isStopped { return "stop.circle" }
    return isPaused ? "pause.circle" : condition == .running ? "server.rack" : "circle.dotted"
  }

  func pause() async {
    let answer = await core.pause()
    isPaused = answer == .paused
    pauseFailed = answer != .paused
    if case .refused(let why) = answer { fault = why }
  }

  func resume() async {
    await attempt {
      if try await self.core.resume() {
        self.isPaused = false
        self.pauseFailed = false
      }
    }
  }

  func startAgain() async {
    await attempt { _ = try await self.core.startAgain() }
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

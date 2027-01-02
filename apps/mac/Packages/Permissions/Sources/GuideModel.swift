import Foundation
import HelperCore
import Observation

/// What the guide keeps between two starts of the app, so that nothing is asked twice.
public struct GuideMemory: Codable, Sendable, Equatable {
  /// Rows whose question was raised and that were not seen to be there since.
  var asked: Set<String> = []
  /// Namespaces whose button was pressed. Their switch goes on as soon as macOS gave what they need, and only as long as
  /// that press is what the owner is at: see `forgetOldWishes`.
  var wanted: Set<String> = []
  /// Of the last press on a row with a switch.
  var wantedAt: Date?
  /// Rows that count only after a new start of the app, asked for since the last one.
  var forRestart: Set<String> = []
  var restarts = 0
  var restartedAt: Date?
  public init() {}

  /// Whether the app that starts now was ended by the guide a moment ago.
  public func isBack(_ now: Date) -> Bool {
    restartedAt.map { (0..<Self.longest).contains(now.timeIntervalSince($0)) } ?? false
  }
  /// Whether what was pressed still counts when the window opens. Weeks later the same permission may have been given for
  /// another reason.
  func stillWants(_ now: Date) -> Bool {
    isBack(now)
      || wantedAt.map { (0..<Self.longest).contains(now.timeIntervalSince($0)) } ?? false
  }
  static let longest: Double = 5 * 60
}

/// What the guide needs of the app around it.
public struct GuideParts: Sendable {
  public var load: @Sendable () -> GuideMemory
  public var save: @Sendable (GuideMemory) -> Void
  /// The switches of L08. `turnOn` may ask for a finger or the password, and is false when it stayed off.
  public var isOn: @Sendable (String) -> Bool
  public var turnOn: @Sendable (String) async throws -> Bool
  /// May ask first, and is false when it stayed on.
  public var turnOff: @Sendable (String) async throws -> Bool
  public var clock: any HostClock
  /// Whether launchd brings the app back. If not, the owner opens it again himself.
  public var comesBack: @Sendable () -> Bool
  /// Ends the daemon in good order and then the app. It comes back only when a Stop was first or the end failed.
  public var restart: @MainActor @Sendable () async -> Void

  public init(
    load: @escaping @Sendable () -> GuideMemory, save: @escaping @Sendable (GuideMemory) -> Void,
    isOn: @escaping @Sendable (String) -> Bool,
    turnOn: @escaping @Sendable (String) async throws -> Bool,
    turnOff: @escaping @Sendable (String) async throws -> Bool, clock: any HostClock,
    comesBack: @escaping @Sendable () -> Bool,
    restart: @escaping @MainActor @Sendable () async -> Void
  ) {
    self.load = load
    self.save = save
    self.isOn = isOn
    self.turnOn = turnOn
    self.turnOff = turnOff
    self.clock = clock
    self.comesBack = comesBack
    self.restart = restart
  }
}

/// One row as it stands now, with the one thing its button does.
public struct GuideLine: Sendable, Equatable, Identifiable {
  public enum Act: Sendable, Equatable {
    case none
    /// Raises the question of macOS.
    case ask
    /// Opens System Settings, as macOS has no question or was asked before.
    case settings
    /// macOS allows it and our own switch is off.
    case turnOn
    /// The question or System Settings is open, and the row looks by itself.
    case wait
  }
  public let row: PermissionRow
  public let state: PermissionState
  public let act: Act
  /// Our own switch, which takes it back at once. Nil where the row has none.
  public let isOn: Bool?
  public var id: String { row.id }
  public var isDone: Bool { act == .none }
}

public enum GuideRestart: Sendable, Equatable {
  case none
  case offered
  /// It was asked for and the app is still the old one, so it is needed as before.
  case failed
  /// Nobody would start the app again, so the owner does.
  case byHand
  case going
  case took(times: Int, seconds: Int)
}

/// The window "Permissions". It asks macOS only when a button was pressed, reads a state only while the window is open,
/// and never asks a second time for what was refused.
@MainActor @Observable
public final class GuideModel {
  static let looks = 60
  public private(set) var lines: [GuideLine] = []
  public private(set) var restart = GuideRestart.none
  /// One sentence when a switch did not go on.
  public var fault: String?
  public var allowed: Int { lines.count { $0.isDone } }
  /// The first that is left. It has the one black button.
  public var next: String? {
    restart == .offered || restart == .failed ? nil : lines.first { !$0.isDone }?.id
  }

  @ObservationIgnored private let entries: [PermissionRegistry.Entry]
  @ObservationIgnored private let parts: GuideParts
  @ObservationIgnored private var memory: GuideMemory
  @ObservationIgnored private var states: [String: PermissionState] = [:]
  @ObservationIgnored private var waiting: String?
  @ObservationIgnored private var watch: Task<Void, Never>?
  @ObservationIgnored private var isOpen = false
  @ObservationIgnored private var didNotStart = false

  public init(_ registry: PermissionRegistry, installed: Set<String>, _ parts: GuideParts) {
    entries = registry.shown(installed)
    self.parts = parts
    memory = parts.load()
    // The app is a new one, so whatever needed a new start has had it.
    memory.forRestart = []
  }

  /// The window opened.
  public func open() async {
    isOpen = true
    if !memory.wanted.isEmpty, !memory.stillWants(parts.clock.now()) { change { $0.wanted = [] } }
    if let at = memory.restartedAt {
      let now = parts.clock.now()
      if memory.isBack(now) {
        restart = .took(
          times: memory.restarts, seconds: max(1, Int(now.timeIntervalSince(at).rounded())))
      }
      change { $0.restartedAt = nil }
    }
    await look()
  }

  public func close() {
    isOpen = false
    stopWatching()
  }

  /// Once for each row: when the window opens and when it comes to the front.
  public func look() async {
    guard isOpen else { return }
    for entry in entries { states[entry.row.id] = await entry.probe.read() }
    await settle()
  }

  /// The one button of a row.
  public func press(_ id: String) async {
    guard let entry = entries.first(where: { $0.row.id == id }), waiting != id,
      let line = lines.first(where: { $0.id == id })
    else { return }
    fault = nil
    stopWatching()
    switch line.act {
    case .none, .wait: return
    case .turnOn:
      if let namespace = entry.row.namespace { await turnOn(namespace) }
      show()
    case .ask, .settings:
      change {
        $0.asked.insert(id)
        if let namespace = entry.row.namespace {
          $0.wanted.insert(namespace)
          $0.wantedAt = parts.clock.now()
        }
        if entry.row.needsRestart { $0.forRestart.insert(id) }
      }
      waiting = id
      show()
      // The minute begins with the press: macOS may never come back from its question.
      watch = Task { [weak self] in await self?.watch(entry) }
      guard line.act == .ask else { return await entry.request.openSettings() }
      await entry.request.ask()
      // The owner may have closed the window or pressed another button while macOS asked.
      guard isOpen, waiting == id else { return }
      let state = await entry.probe.read()
      guard isOpen, waiting == id, state == .granted || state == .denied else { return }
      states[id] = state
      stopWatching()
      await settle()
    }
  }

  /// Once a second for a minute, until macOS has an answer.
  private func watch(_ entry: PermissionRegistry.Entry) async {
    let id = entry.row.id
    for count in 1...Self.looks {
      let state = await entry.probe.read()
      guard !Task.isCancelled else { return }
      states[id] = state
      if state == .granted || state == .denied || count == Self.looks { break }
      guard (try? await parts.clock.sleep(seconds: 1)) != nil else { return }
    }
    waiting = nil
    await settle()
  }

  private func stopWatching() {
    watch?.cancel()
    watch = nil
    waiting = nil
  }

  /// Our own switch, at once and without a question, but for the backups (R-546). macOS keeps what it was given.
  public func turnOff(_ id: String) async {
    guard let namespace = entries.first(where: { $0.row.id == id })?.row.namespace else { return }
    change { $0.wanted.remove(namespace) }
    do { _ = try await parts.turnOff(namespace) } catch {
      fault = "This could not be switched off."
    }
    show()
  }

  public func startAgain() async {
    guard restart == .offered || restart == .failed else { return }
    stopWatching()
    change {
      $0.restarts += 1
      $0.restartedAt = parts.clock.now()
    }
    restart = .going
    show()
    await parts.restart()
    // Still here: a Stop was first, or the daemon did not end. What needs the new start still does.
    change {
      $0.restarts -= 1
      $0.restartedAt = nil
    }
    didNotStart = true
    restart = .none
    show()
  }

  /// Keeps what macOS now gives, and switches on what the owner pressed for.
  private func settle() async {
    let given = Set(states.filter { $0.value == .granted }.keys)
    if !memory.asked.isDisjoint(with: given) || !memory.forRestart.isDisjoint(with: given) {
      change {
        $0.asked.subtract(given)
        $0.forRestart.subtract(given)
      }
    }
    for namespace in memory.wanted.sorted() where isGiven(namespace) { await turnOn(namespace) }
    forgetOldWishes()
    show()
  }

  /// A press counts while its row looks, and until the new start where one is needed. A refusal ends it at once.
  private func forgetOldWishes() {
    let stays = Set(
      entries.map(\.row).filter {
        $0.id == waiting || (memory.forRestart.contains($0.id) && states[$0.id] != .denied)
      }.compactMap(\.namespace))
    if !memory.wanted.isSubset(of: stays) { change { $0.wanted.formIntersection(stays) } }
  }

  private func isGiven(_ namespace: String) -> Bool {
    let own = entries.filter { $0.row.namespace == namespace }
    return !own.isEmpty && own.allSatisfy { states[$0.row.id] == .granted }
  }

  private func turnOn(_ namespace: String) async {
    do {
      if !parts.isOn(namespace), try await !parts.turnOn(namespace) { return }
      change { $0.wanted.remove(namespace) }
    } catch let problem as TextProof.Problem {
      fault = problem.words
    } catch {
      fault = "This could not be switched on."
    }
  }

  private func change(_ work: (inout GuideMemory) -> Void) {
    work(&memory)
    parts.save(memory)
  }

  private func show() {
    lines = entries.map { line($0.row) }
    switch restart {
    case .going: return
    case .took where memory.forRestart.isEmpty: return
    default: break
    }
    let needed = lines.filter(\.row.needsRestart)
    let isReady = needed.allSatisfy { $0.state == .granted || memory.forRestart.contains($0.id) }
    restart =
      memory.forRestart.isEmpty || !isReady || waiting != nil
      ? .none : !parts.comesBack() ? .byHand : didNotStart ? .failed : .offered
  }

  private func line(_ row: PermissionRow) -> GuideLine {
    let state = states[row.id] ?? .unknown
    let isOn = row.namespace.map(parts.isOn)
    return GuideLine(row: row, state: state, act: act(row, state, isOn), isOn: isOn)
  }

  private func act(_ row: PermissionRow, _ state: PermissionState, _ isOn: Bool?) -> GuideLine.Act {
    if waiting == row.id { return .wait }
    switch state {
    case .granted:
      guard let namespace = row.namespace, isOn == false, isGiven(namespace) else { return .none }
      // One button for the switch, at the last of its rows.
      let last = entries.last { $0.row.namespace == namespace }
      return last?.row.id == row.id ? .turnOn : .none
    case .denied: return .settings
    case .notAsked: return row.manual ? .settings : .ask
    case .missing, .unknown: return row.manual || memory.asked.contains(row.id) ? .settings : .ask
    }
  }
}

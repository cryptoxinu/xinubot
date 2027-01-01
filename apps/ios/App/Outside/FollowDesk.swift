import ActivityKit
import Foundation
import Observation
import WidgetKit
import XinuFeatures
import XinuPlatform
import XinuProtocol
import XinuShared
import XinuStore
import XinuSync

@MainActor protocol ActivityConnection: AnyObject, Sendable {
  var deviceId: DeviceId { get }
  var onLive: FollowDesk.Change? { get set }
}

extension Workspace: ActivityConnection {}

/// Shows a run on the lock screen after the owner tapped "Follow", and gives the Mac the address of that activity. The run
/// itself knows nothing of it.
@MainActor @Observable
final class FollowDesk {
  private(set) var followed: Set<RunId> = []

  typealias Shown = FollowedAddresses.Live
  typealias Change = @MainActor @Sendable () async -> Void
  struct Screen: Sendable {
    let shown: @MainActor @Sendable () -> [Shown]
    let watch:
      @MainActor @Sendable (String, @escaping Change, @escaping Change) -> Task<Void, Never>
    let remove: @MainActor @Sendable (Set<String>) async -> Void

    static let system = Screen(
      shown: {
        Activity<TaskActivityAttributes>.activities.compactMap { activity in
          guard activity.activityState != .ended && activity.activityState != .dismissed else {
            return nil
          }
          return Shown(
            id: activity.id, run: activity.attributes.runId,
            token: activity.pushToken.map { $0.map { String(format: "%02x", $0) }.joined() })
        }
      },
      watch: { id, token, ended in
        Task {
          let addresses = Task { await FollowDesk.newAddresses(of: id, each: token) }
          await FollowDesk.end(of: id)
          addresses.cancel()
          await ended()
        }
      },
      remove: { await FollowDesk.takeAway($0) })
  }

  @MainActor struct Open {
    let workspace: any ActivityConnection
    var device: DeviceId { workspace.deviceId }
    let isTryOut: Bool
    let mac: FollowedAddresses.Mac
    /// Which of these runs are over, as far as this phone knows.
    var over: @MainActor (Set<RunId>) async -> Set<RunId> = { _ in [] }
  }

  struct Connection: Equatable {
    let device: DeviceId
    let workspace: ObjectIdentifier
  }

  private let screen: Screen
  private let open: @MainActor () -> Open?
  private typealias Pairing = FollowedAddresses.Pairing
  private var owner: Pairing?
  @ObservationIgnored private var watches: [String: (run: RunId, task: Task<Void, Never>)] = [:]
  @ObservationIgnored private let addresses: FollowedAddresses

  init(
    defaults: UserDefaults, screen: Screen,
    open: @escaping @MainActor () -> Open?
  ) {
    self.screen = screen
    self.open = open
    addresses = FollowedAddresses(defaults: defaults)
  }

  convenience init(client: Client, defaults: UserDefaults = .standard, screen: Screen = .system) {
    self.init(defaults: defaults, screen: screen) {
      guard case .open(let workspace) = client.phase, let app = Bundle.main.bundleIdentifier else {
        return nil
      }
      let environment = BuildPaper.of(.main)?.pushEnvironment ?? "production"
      let mac = FollowedAddresses.Mac(
        follow: {
          try await workspace.follow(
            $0, token: $1, environment: environment, topic: "\(app).push-type.liveactivity")
        },
        unfollow: { try await workspace.unfollow(token: $0) })
      return Open(
        workspace: workspace, isTryOut: client.tryOut != nil, mac: mac,
        over: { (try? await workspace.store.overRuns(among: $0)) ?? [] })
    }
  }

  /// Whether this build has the part that draws it, and the owner lets the app do it.
  static var isPossible: Bool {
    Bundle.main.object(forInfoDictionaryKey: "NSSupportsLiveActivities") as? Bool == true
      && ActivityAuthorizationInfo().areActivitiesEnabled
  }

  /// A visit to the copy changes which buttons can act, not which activities the system still shows.
  private var controlDevice: DeviceId? {
    guard let current = open(), !current.isTryOut else { return nil }
    return current.device
  }

  var connection: Connection? {
    open().map { Connection(device: $0.device, workspace: ObjectIdentifier($0.workspace)) }
  }

  var follower: RunFollower? {
    guard let device = controlDevice, Self.isPossible else { return nil }
    return RunFollower(
      isFollowing: { [weak self] run in
        guard let self, self.controlDevice == device, self.owner?.device == device else {
          return false
        }
        return self.followed.contains(run)
      },
      follow: { [weak self] one in
        self?.follow(one.run, on: device) { Self.request(one) }
      },
      stop: { [weak self] in await self?.stop($0, on: device) })
  }

  /// The delegate outlives a pairing. Even a tap can reach it before the first look at a new workspace.
  private func begin(_ device: DeviceId) -> Pairing {
    let pairing = addresses.pairing(for: device)
    if owner != pairing {
      for watch in watches.values { watch.task.cancel() }
      watches.removeAll()
      followed.removeAll()
      owner = pairing
    }
    return pairing
  }

  /// The app may have ended before the system dismissed an earlier pairing's activities. Only resume our own taps.
  @discardableResult
  func look() -> Task<Void, Never> {
    guard let workspace = open()?.workspace else { return Task {} }
    let pairing = begin(workspace.deviceId)
    // An address that the Mac did not take is told again with each connection, by the workspace that is open then.
    workspace.onLive = { [weak self, weak workspace] in
      guard let self, let workspace, self.open()?.workspace === workspace else { return }
      await self.send(pairing)
      await self.endFinished(pairing)
    }
    let shown = screen.shown()
    let ids = Set(shown.map(\.id))
    let ours = addresses.activities(for: pairing).intersection(ids)
    addresses.keep(ours, for: pairing)
    for id in watches.keys where !ours.contains(id) {
      watches.removeValue(forKey: id)?.task.cancel()
    }
    followed = Set(watches.values.map { $0.run })
    for activity in shown where ours.contains(activity.id) && watches[activity.id] == nil {
      watch(activity.id, activity.run, pairing)
    }
    let stale = ids.subtracting(ours)
    return Task {
      async let sending: Void = send(pairing)
      if !stale.isEmpty { await screen.remove(stale) }
      await endFinished(pairing)
      await sending
    }
  }

  func follow(_ run: RunId, on device: DeviceId, start: () -> String?) {
    guard controlDevice == device else { return }
    let pairing = begin(device)
    guard !followed.contains(run), let id = start() else { return }
    let ids = addresses.activities(for: pairing).union([id])
    guard addresses.keep(ids, for: pairing) else {
      Task { await screen.remove([id]) }
      return
    }
    watch(id, run, pairing)
  }

  private static func request(_ one: FollowedRun) -> String? {
    let state = TaskActivityAttributes.ContentState(
      state: one.state.rawValue, stepsDone: 0, asOf: Date())
    // The system refuses it when too many are there. Then the button stays as it was.
    let activity = try? Activity.request(
      attributes: TaskActivityAttributes(
        runId: one.run, threadId: one.thread, callId: one.call?.id, who: one.call?.who),
      content: ActivityContent(
        state: state, staleDate: Date(timeIntervalSinceNow: TaskActivityAttributes.stale)),
      pushType: .token)
    return activity?.id
  }

  /// Its address comes from Apple, and can become another one.
  private func watch(_ id: String, _ run: RunId, _ pairing: Pairing) {
    followed.insert(run)
    let task = screen.watch(
      id, { [weak self] in await self?.send(pairing) },
      { [weak self] in await self?.ended(id, pairing) })
    watches[id] = (run, task)
  }

  // An activity of the system belongs to no actor and must not go from one to another, so each of these looks for its own.

  @concurrent private nonisolated static func newAddresses(
    of id: String, each: @MainActor @Sendable () async -> Void
  ) async {
    guard let activity = Activity<TaskActivityAttributes>.activities.first(where: { $0.id == id })
    else { return }
    for await _ in activity.pushTokenUpdates { await each() }
  }

  /// Returns when the activity is over.
  @concurrent private nonisolated static func end(of id: String) async {
    guard let activity = Activity<TaskActivityAttributes>.activities.first(where: { $0.id == id })
    else { return }
    for await state in activity.activityStateUpdates where state == .ended || state == .dismissed {
      return
    }
  }

  @concurrent private nonisolated static func takeAway(_ ids: Set<String>) async {
    for activity in Activity<TaskActivityAttributes>.activities where ids.contains(activity.id) {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
  }

  private func ended(_ id: String, _ pairing: Pairing) async {
    guard addresses.isCurrent(pairing), watches.removeValue(forKey: id) != nil else { return }
    followed = Set(watches.values.map { $0.run })
    addresses.keep(addresses.activities(for: pairing).subtracting([id]), for: pairing)
    await send(pairing)
  }

  /// Which activities are ours is read when the turn of this comes: a token can change while a dismissal still goes on.
  private func send(_ pairing: Pairing) async {
    await addresses.settle(
      { [addresses, screen] in
        let ours = addresses.activities(for: pairing)
        return screen.shown().filter { ours.contains($0.id) }
      }, with: self.mac(of: pairing), for: pairing)
  }

  private func mac(of pairing: Pairing) -> FollowedAddresses.Mac? {
    guard let current = open(), current.device == pairing.device else { return nil }
    return current.mac
  }

  /// "Stop following". A later tap can start another activity for the same run before the system has answered.
  func stop(_ run: RunId, on device: DeviceId) async {
    guard controlDevice == device else { return }
    let pairing = begin(device)
    await remove(Set(watches.filter { $0.value.run == run }.keys), pairing)
  }

  /// The last word of the Mac can get lost. Then the lock screen would go on to say that a run is at work which is over.
  private func endFinished(_ pairing: Pairing) async {
    guard let current = open(), current.device == pairing.device, !watches.isEmpty else { return }
    let over = await current.over(Set(watches.values.map { $0.run }))
    guard owner == pairing, addresses.isCurrent(pairing) else { return }
    let ids = Set(watches.filter { over.contains($0.value.run) }.keys)
    if !ids.isEmpty { await remove(ids, pairing) }
  }

  private func remove(_ ids: Set<String>, _ pairing: Pairing) async {
    for id in ids { watches.removeValue(forKey: id)?.task.cancel() }
    followed = Set(watches.values.map { $0.run })
    addresses.keep(addresses.activities(for: pairing).subtracting(ids), for: pairing)
    async let sending: Void = send(pairing)
    await screen.remove(ids)
    await sending
  }
}

/// What the system shows of the app after its files are gone.
enum OutsideApp {
  static func clear() {
    // Include activities from earlier builds that did not save their ids. Never enumerate new ones in the removal task.
    let visible = Set(Activity<TaskActivityAttributes>.activities.map(\.id))
    clear(defaults: .standard, screen: .system, visible: visible)
    WidgetCenter.shared.reloadAllTimelines()
    ControlCenter.shared.reloadAllControls()
  }

  @discardableResult
  static func clear(
    defaults: UserDefaults, screen: FollowDesk.Screen, visible: Set<String> = []
  ) -> Task<Void, Never> {
    let ids = FollowedAddresses.forget(defaults).union(visible)
    return Task { await screen.remove(ids) }
  }
}

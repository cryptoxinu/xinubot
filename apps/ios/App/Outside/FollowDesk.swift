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

/// Shows a run on the lock screen after the owner tapped "Follow", and gives the Mac the address of that activity. The run
/// itself knows nothing of it.
@MainActor @Observable
final class FollowDesk {
  private(set) var followed: Set<RunId> = []

  struct Shown {
    let id: String
    let run: RunId
    let token: String?
  }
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

  private let screen: Screen
  private let open: @MainActor () -> (DeviceId, FollowedAddresses.Mac)?
  @ObservationIgnored private var watches: [String: Task<Void, Never>] = [:]
  @ObservationIgnored private let addresses: FollowedAddresses

  init(
    defaults: UserDefaults, screen: Screen,
    open: @escaping @MainActor () -> (DeviceId, FollowedAddresses.Mac)?
  ) {
    self.screen = screen
    self.open = open
    addresses = FollowedAddresses(defaults: defaults)
  }

  convenience init(client: Client) {
    self.init(defaults: .standard, screen: .system) {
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
      return (workspace.deviceId, mac)
    }
  }

  /// Whether this build has the part that draws it, and the owner lets the app do it.
  static var isPossible: Bool {
    Bundle.main.object(forInfoDictionaryKey: "NSSupportsLiveActivities") as? Bool == true
      && ActivityAuthorizationInfo().areActivitiesEnabled
  }

  var follower: RunFollower? {
    guard Self.isPossible, let (device, _) = open() else { return nil }
    return RunFollower(
      isFollowing: { [weak self] in self?.followed.contains($0) == true },
      follow: { [weak self] one in
        self?.follow(one.run, on: device) { Self.request(one) }
      },
      stop: { [weak self] in await self?.stop($0, on: device) })
  }

  /// The app has begun: goes on with those that are still on the lock screen, and takes back what is not.
  @discardableResult
  func look() -> Task<Void, Never> {
    for activity in screen.shown() where watches[activity.id] == nil {
      watch(activity.id, activity.run)
    }
    return Task { await send() }
  }

  func follow(_ run: RunId, on device: DeviceId, start: () -> String?) {
    guard !followed.contains(run), let id = start() else { return }
    watch(id, run)
  }

  private static func request(_ one: FollowedRun) -> String? {
    let state = TaskActivityAttributes.ContentState(
      state: one.state.rawValue, stepsDone: 0, asOf: Date())
    // The system refuses it when too many are there. Then the button stays as it was.
    let activity = try? Activity.request(
      attributes: TaskActivityAttributes(runId: one.run, threadId: one.thread),
      content: ActivityContent(
        state: state, staleDate: Date(timeIntervalSinceNow: TaskActivityAttributes.stale)),
      pushType: .token)
    return activity?.id
  }

  /// Its address comes from Apple, and can become another one.
  private func watch(_ id: String, _ run: RunId) {
    followed.insert(run)
    watches[id] = screen.watch(
      id, { [weak self] in await self?.send() },
      { [weak self] in await self?.ended(id, run) })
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

  private func ended(_ id: String, _ run: RunId) async {
    watches[id] = nil
    followed.remove(run)
    await send()
  }

  /// Without a connection a new address waits for the next time the app is open. One that is taken back goes by itself as
  /// soon as there is a connection.
  private func send() async {
    guard let (_, mac) = open() else { return }
    await addresses.settle(
      { [screen] in
        screen.shown().map { FollowedAddresses.Live(run: $0.run, token: $0.token) }
      }, with: mac)
  }

  /// "Stop following". The Mac is told here and at once, whatever Apple does with it.
  private func stop(_ run: RunId, on device: DeviceId) async {
    followed.remove(run)
    await screen.remove(Set(screen.shown().filter { $0.run == run }.map(\.id)))
    await send()
  }
}

/// What the system shows of the app after its files are gone.
enum OutsideApp {
  static func clear() {
    clear(defaults: .standard, screen: .system)
    WidgetCenter.shared.reloadAllTimelines()
  }

  @discardableResult
  static func clear(defaults: UserDefaults, screen: FollowDesk.Screen) -> Task<Void, Never> {
    FollowedAddresses.forget(defaults)
    return Task { @MainActor in
      await screen.remove(Set(screen.shown().map(\.id)))
    }
  }
}

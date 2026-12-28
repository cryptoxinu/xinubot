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

  private let client: Client
  @ObservationIgnored private var watches: [String: Task<Void, Never>] = [:]
  @ObservationIgnored private let addresses = FollowedAddresses()

  init(client: Client) { self.client = client }

  /// Whether this build has the part that draws it, and the owner lets the app do it.
  static var isPossible: Bool {
    Bundle.main.object(forInfoDictionaryKey: "NSSupportsLiveActivities") as? Bool == true
      && ActivityAuthorizationInfo().areActivitiesEnabled
  }

  var follower: RunFollower? {
    guard Self.isPossible else { return nil }
    return RunFollower(
      isFollowing: { [weak self] in self?.followed.contains($0) == true },
      follow: { [weak self] in self?.follow($0) },
      stop: { [weak self] in await self?.stop($0) })
  }

  private static var onTheLockScreen: [Activity<TaskActivityAttributes>] {
    Activity<TaskActivityAttributes>.activities.filter {
      $0.activityState != .ended && $0.activityState != .dismissed
    }
  }

  /// The app has begun: goes on with those that are still on the lock screen, and takes back what is not.
  func look() {
    for activity in Self.onTheLockScreen where watches[activity.id] == nil {
      watch(activity.id, activity.attributes.runId)
    }
    Task { await send() }
  }

  private func follow(_ one: FollowedRun) {
    guard !followed.contains(one.run) else { return }
    let state = TaskActivityAttributes.ContentState(
      state: one.state.rawValue, stepsDone: 0, asOf: Date())
    // The system refuses it when too many are there. Then the button stays as it was.
    let activity = try? Activity.request(
      attributes: TaskActivityAttributes(runId: one.run, threadId: one.thread),
      content: ActivityContent(
        state: state, staleDate: Date(timeIntervalSinceNow: TaskActivityAttributes.stale)),
      pushType: .token)
    if let activity { watch(activity.id, one.run) }
  }

  /// Its address comes from Apple, and can become another one.
  private func watch(_ id: String, _ run: RunId) {
    followed.insert(run)
    watches[id] = Task { [weak self] in
      let addresses = Task { [weak self] in
        await Self.newAddresses(of: id) { [weak self] in await self?.send() }
      }
      await Self.end(of: id)
      addresses.cancel()
      await self?.ended(id, run)
    }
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

  /// Takes every activity of this run from the lock screen. Nil: of any run.
  @concurrent nonisolated static func takeAway(_ run: RunId?) async {
    for activity in Activity<TaskActivityAttributes>.activities
    where run == nil || activity.attributes.runId == run {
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
    guard case .open(let workspace) = client.phase, let app = Bundle.main.bundleIdentifier else {
      return
    }
    let environment = BuildPaper.of(.main)?.pushEnvironment ?? "production"
    await addresses.settle(
      {
        Self.onTheLockScreen.map { activity in
          FollowedAddresses.Live(
            run: activity.attributes.runId,
            token: activity.pushToken.map { $0.map { String(format: "%02x", $0) }.joined() })
        }
      },
      with: FollowedAddresses.Mac(
        follow: {
          try await workspace.follow(
            $0, token: $1, environment: environment, topic: "\(app).push-type.liveactivity")
        },
        unfollow: { try await workspace.unfollow(token: $0) }))
  }

  /// "Stop following". The Mac is told here and at once, whatever Apple does with it.
  private func stop(_ run: RunId) async {
    followed.remove(run)
    await Self.takeAway(run)
    await send()
  }
}

/// What the system shows of the app after its files are gone.
enum OutsideApp {
  static func clear() {
    FollowedAddresses.forget()
    WidgetCenter.shared.reloadAllTimelines()
    Task { await FollowDesk.takeAway(nil) }
  }
}

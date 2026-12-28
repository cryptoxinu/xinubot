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
  /// Addresses that the Mac does not have yet, each with its run.
  @ObservationIgnored private var unsent: [String: RunId] = [:]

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

  /// The app has begun: goes on with those that are still on the lock screen.
  func look() {
    for activity in Activity<TaskActivityAttributes>.activities where watches[activity.id] == nil {
      watch(activity)
    }
    Task { await send() }
  }

  private func follow(_ one: FollowedRun) {
    guard !followed.contains(one.run) else { return }
    let state = TaskActivityAttributes.ContentState(
      state: one.state.rawValue, stepsDone: 0, asOf: Date())
    // The system refuses it when too many are there. Then the button stays as it was.
    let activity = try? Activity.request(
      attributes: TaskActivityAttributes(runId: one.run, threadId: one.thread, title: one.title),
      content: ActivityContent(
        state: state, staleDate: Date(timeIntervalSinceNow: TaskActivityAttributes.stale)),
      pushType: .token)
    if let activity { watch(activity) }
  }

  /// Its address comes from Apple, and can become another one.
  private func watch(_ activity: Activity<TaskActivityAttributes>) {
    let run = activity.attributes.runId
    followed.insert(run)
    watches[activity.id] = Task { [weak self] in
      let addresses = Task { [weak self] in
        for await token in activity.pushTokenUpdates {
          self?.unsent[token.map { String(format: "%02x", $0) }.joined()] = run
          await self?.send()
        }
      }
      for await state in activity.activityStateUpdates where state == .ended || state == .dismissed
      {
        break
      }
      addresses.cancel()
      self?.ended(activity.id, run)
    }
  }

  private func ended(_ id: String, _ run: RunId) {
    watches[id] = nil
    followed.remove(run)
    unsent = unsent.filter { $0.value != run }
  }

  /// Without a connection an address waits for the next time the app is open.
  private func send() async {
    guard case .open(let workspace) = client.phase, let app = Bundle.main.bundleIdentifier else {
      return
    }
    let environment = BuildPaper.of(.main)?.pushEnvironment ?? "production"
    for (token, run) in unsent {
      let isThere: Void? = try? await workspace.follow(
        run, token: token, environment: environment, topic: "\(app).push-type.liveactivity")
      if isThere != nil { unsent[token] = nil }
    }
  }

  /// "Stop following". Apple tells the Mac at its next push that nobody is there any more.
  private func stop(_ run: RunId) async {
    for activity in Activity<TaskActivityAttributes>.activities
    where activity.attributes.runId == run {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
  }
}

/// What the system shows of the app after its files are gone.
enum OutsideApp {
  static func clear() {
    WidgetCenter.shared.reloadAllTimelines()
    ControlCenter.shared.reloadAllControls()
    Task {
      for activity in Activity<TaskActivityAttributes>.activities {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
    }
  }
}

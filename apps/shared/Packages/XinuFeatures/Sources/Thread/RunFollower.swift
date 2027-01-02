import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore

/// A run that the owner wants to see outside the app.
public struct FollowedRun: Sendable {
  public let run: RunId
  public let thread: ThreadId
  public let state: RunState
  /// It is a call: whom with, and where a tap leads.
  public var call: FollowedCall?
}

public struct FollowedCall: Sendable, Hashable {
  public let id: ActionId
  public let who: String

  public init(id: ActionId, who: String) { (self.id, self.who) = (id, who) }
}

/// Shows a run on the lock screen, where the app can do that. Without one there is no button for it.
public struct RunFollower: Sendable {
  let isFollowing: @MainActor @Sendable (RunId) -> Bool
  let follow: @MainActor @Sendable (FollowedRun) async -> Void
  let stop: @MainActor @Sendable (RunId) async -> Void

  public init(
    isFollowing: @escaping @MainActor @Sendable (RunId) -> Bool,
    follow: @escaping @MainActor @Sendable (FollowedRun) async -> Void,
    stop: @escaping @MainActor @Sendable (RunId) async -> Void
  ) {
    self.isFollowing = isFollowing
    self.follow = follow
    self.stop = stop
  }
}

extension EnvironmentValues {
  @Entry public var runFollower: RunFollower?
}

/// "Follow" under work that takes a while. A short answer is there before anybody would tap it.
struct FollowLine: View {
  let run: RunStatus
  let thread: ThreadRecord?
  /// So many seconds of work are a while.
  var long: TimeInterval = 20
  @Environment(\.runFollower) private var follower
  @State private var isLong = false

  var body: some View {
    if let follower, let thread {
      // Not a `Group`: with nothing in it yet there would be no view to hold the task that lets the button come.
      VStack(alignment: .leading, spacing: 0) {
        Group {
          if follower.isFollowing(run.id) {
            FootButton("Stop following", id: "run.unfollow") {
              Task { await follower.stop(run.id) }
            }
          } else if isLong {
            FootButton("Follow on the Lock Screen", id: "run.follow") {
              let one = FollowedRun(run: run.id, thread: thread.id, state: run.state)
              Task { await follower.follow(one) }
            }
          }
        }
        .padding(.top, Space.s)
      }
      .task(id: run.id) {
        let left = long - Date().timeIntervalSince(Date(millis: run.startedAt))
        isLong = left <= 0
        guard !isLong, (try? await Task.sleep(for: .seconds(left))) != nil else { return }
        isLong = true
      }
    }
  }
}

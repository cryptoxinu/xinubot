import Foundation
import Testing
import XinuProtocol
import XinuStore

@testable import XinuSync

/// Rule 30 of L35: the app never polls, and while nobody touches it no timer is under 30 seconds.
@MainActor @Suite struct IdleTests {
  @Test func anAppThatNobodyTouchesWakesSeldom() async throws {
    let daemon = FakeDaemon()
    let clock = NotingClock()
    let device = try await Device(daemon, id: "dev_1", clock: clock, notices: .line)
    let workspace = try await device.open()
    try await eventually("both lines are open") {
      await daemon.tell(NoticeBadge(badge: 3))
      return device.notifier.state.withLock { $0.badge } == 3
    }
    await workspace.left()
    let before = clock.all.count
    try await eventually("each line was looked at again") { clock.all.count >= before + 6 }
    let waits = clock.all.dropFirst(before)
    #expect(waits.allSatisfy { $0 >= SyncEngine.idleLimit }, "\(waits)")
    #expect(workspace.link.isLive)
    await device.client.quit()
  }

  /// A window that is put away is as good as left, and whoever takes it out again is there.
  @Test func aHiddenWindowAsksForNothing() async throws {
    let device = try await Device(FakeDaemon(), id: "dev_1", clock: StoppedClock())
    let workspace = try await device.open()
    await device.client.take(.active)
    #expect(workspace.isAttended && workspace.isInSight)
    await device.client.take(.hidden)
    #expect(!workspace.isAttended && !workspace.isInSight)
    await device.client.take(.active)
    await device.client.take(.input)
    #expect(!workspace.isAttended, "the window is still hidden")
    await device.client.take(.seen)
    #expect(workspace.isAttended && workspace.isInSight)
    await device.client.take(.behind)
    await device.client.take(.hidden)
    await device.client.take(.seen)
    #expect(!workspace.isAttended && workspace.isInSight, "they are with another app")
    await workspace.close()
  }

  /// The daemon sends a ping every 15 seconds. As long as they come, nobody is told anything and nothing is closed.
  @Test(arguments: [0, 1, 14, 15]) func aLineThatLivesIsLeftAlone(seconds: Int) {
    let quiet = Duration.seconds(seconds)
    #expect(quiet + SyncEngine.nextLook(after: quiet, isWatched: true) == SyncEngine.lateLimit)
    #expect(quiet + SyncEngine.nextLook(after: quiet, isWatched: false) == SyncEngine.quietLimit)
  }

  @Test func aLateLineIsLookedAtWhenItCountsAsDead() {
    for seconds in [16, 30, 44] {
      let quiet = Duration.seconds(seconds)
      #expect(quiet + SyncEngine.nextLook(after: quiet, isWatched: true) == SyncEngine.quietLimit)
      #expect(SyncEngine.nextLook(after: quiet, isWatched: false) == SyncEngine.idleLimit)
    }
  }
}

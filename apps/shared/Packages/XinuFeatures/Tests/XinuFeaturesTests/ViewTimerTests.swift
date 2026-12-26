import Foundation
import Testing
import XinuDemo
import XinuPlatform

@testable import XinuCards
@testable import XinuFeatures
@testable import XinuKit
@testable import XinuSync

/// A timer of a view rings by a notice of the device itself, with as many words as the owner lets a notice say.
@MainActor @Suite struct ViewTimerTests {
  private let session = TestSession()
  private let key = KitTimers.Key(view: "vw_01JZ0000000000000000000007", block: "fold")

  private func opened(_ permission: NoticePermission) async throws -> (Demo, Workspace, Stage) {
    let demo = try await Demo(.talks, session: session, pace: .milliseconds(1))
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    demo.notifier.state.withLock { $0.permission = permission }
    await workspace.lookAtPermission()
    return (demo, workspace, Stage(host: workspace, catalog: Catalog(registrations)))
  }

  private func set(_ demo: Demo) -> [Notice] {
    demo.notifier.state.withLock { state in
      state.scheduled.map(\.notice).filter { $0.id.hasPrefix(Notice.timers) }
    }
  }

  @Test func theNoticeSaysNoMoreThanTheOwnerLets() async throws {
    #expect(KitTimers.prefix == Notice.timers, "the phone rings over the app by this name")
    let (demo, workspace, stage) = try await opened(.allowed)
    let timers = stage.timers
    timers.start(key, seconds: 60, of: 60, title: "Bake 7", body: "Third fold", now: .now)
    await timers.settled()
    let plain = try #require(set(demo).first)
    #expect(plain.title == Notice.plainTitle && plain.body == Notice.plainBody)
    #expect(plain.rings && plain.comesOverApp && plain.level == .timeSensitive)
    try workspace.show(previews: true)
    timers.start(key, seconds: 90, of: 90, title: "Bake 7", body: "Third fold", now: .now)
    await timers.settled()
    #expect(set(demo).map(\.title) == ["Bake 7"], "one timer has one notice")
    #expect(set(demo).map(\.body) == ["Third fold"])
    timers.stop(key)
    await timers.settled()
    #expect(set(demo).isEmpty)
  }

  /// All screens share the timers, also when none of them is open, and a new start of the app finds what still runs.
  @Test func itOutlivesItsScreen() async throws {
    let (demo, workspace, stage) = try await opened(.allowed)
    stage.timers.start(key, seconds: 600, of: 600, title: "Bake 7", body: "Fold", now: .now)
    await stage.timers.settled()
    #expect(stage.timers.stands[key] != nil)
    #expect(set(demo).count == 1)
    let again = Stage(host: workspace, catalog: Catalog(registrations)).timers
    try await eventually("it is found again") { again.stands[key] != nil }
  }

  @Test func theFirstOneAsksAndARefusalIsSaid() async throws {
    let (demo, _, stage) = try await opened(.notAsked)
    demo.notifier.state.withLock { $0.allows = false }
    let asked = demo.notifier.state.withLock { $0.questions }
    _ = stage.timers
    #expect(demo.notifier.state.withLock { $0.questions } == asked, "nothing is asked before a tap")
    stage.timers.start(key, seconds: 60, of: 60, title: "Bake 7", body: "Fold", now: .now)
    await stage.timers.settled()
    #expect(demo.notifier.state.withLock { $0.questions } == asked + 1)
    #expect(stage.timers.silent == [key] && set(demo).isEmpty)
  }
}

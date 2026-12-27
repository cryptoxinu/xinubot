import Foundation
import Testing
import XinuPlatform
import XinuSecurity

@testable import XinuCards
@testable import XinuDemo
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

  @Test func turningWordsOffReplacesPendingNoticesWithoutMovingTheTimer() async throws {
    let (demo, workspace, stage) = try await opened(.allowed)
    try workspace.show(previews: true)
    let deadline = Date(timeIntervalSince1970: 4_102_444_800.75)
    let id = KitTimers.id(key, deadline, 90)
    stage.timers.run(key, until: deadline, of: 90, title: "Bake 7", body: "Third fold")
    await stage.timers.settled()
    #expect(set(demo).first?.title == "Bake 7")
    let reminder = FiringNotice.id(of: "rem:atlas/r-water:one")
    let other = Notice(id: "other", title: "Other", body: "Unchanged")
    demo.notifier.schedule(Notice(id: reminder, title: "Atlas", body: "Water"), .at(deadline))
    demo.notifier.schedule(other, .at(deadline))

    try workspace.show(previews: false)
    #expect(await workspace.ringing() == [id])
    let pending = demo.notifier.state.withLock { $0.scheduled }
    let timer = try #require(pending.first { $0.notice.id == id })
    #expect(timer.time == .at(deadline))
    #expect(
      timer.notice
        == Notice(
          id: id, title: Notice.plainTitle, body: Notice.plainBody, level: .timeSensitive,
          rings: true, comesOverApp: true))
    let held = try #require(pending.first { $0.notice.id == reminder })
    #expect(held.notice.title == Notice.plainTitle && held.notice.body == Notice.plainBody)
    #expect(pending.contains { $0.notice == other })
    demo.notifier.ring(id)
    #expect(demo.notifier.state.withLock { $0.rung.contains(timer.notice) })
  }

  @Test func aQuickChangeBackDoesNotRestoreWordsOrRestartAStoppedTimer() async throws {
    let (demo, workspace, _) = try await opened(.allowed)
    try workspace.show(previews: true)
    let deadline = Date(timeIntervalSince1970: 4_102_444_800)
    let id = KitTimers.id(key, deadline, 60)
    #expect(await workspace.ring(id, title: "Bake 7", body: "Fold", at: deadline))
    try workspace.show(previews: false)
    try workspace.show(previews: true)
    #expect(await workspace.ringing() == [id])
    #expect(set(demo).first?.body == Notice.plainBody)

    #expect(await workspace.ring(id, title: "Bake 8", body: "Rest", at: deadline))
    #expect(set(demo).first?.title == "Bake 8")
    try workspace.show(previews: false)
    await workspace.silence([id])
    #expect(await workspace.ringing().isEmpty)
  }

  @Test func aTimerLeftByAnEarlierRunAndANewStartUseTheSavedChoice() async throws {
    let demo = try await Demo(.talks, session: session, pace: .milliseconds(1))
    let deadline = Date(timeIntervalSince1970: 4_102_444_800)
    let id = KitTimers.id(key, deadline, 60)
    demo.notifier.schedule(Notice(id: id, title: "Bake 7", body: "Fold"), .at(deadline))
    demo.notifier.state.withLock { $0.permission = .allowed }
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    #expect(await workspace.ringing() == [id])
    #expect(set(demo).first?.body == Notice.plainBody)

    try workspace.show(previews: true)
    var identity = try #require(try demo.identities.identity())
    identity.previews = false
    demo.identities.save(.paired(identity))
    #expect(await workspace.ring(id, title: "Bake 8", body: "Rest", at: deadline))
    #expect(set(demo).first?.title == Notice.plainTitle)
    #expect(set(demo).first?.body == Notice.plainBody)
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

import Foundation
import Synchronization
import Testing
import XinuDemo
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards

// A category and three pieces of work that only this test knows (entry 318).
private struct SampleNotices: NoticeKind {
  static let category = NoticeCategory(
    id: "sample",
    actions: [
      .init(id: "no", title: "Not now", needsUnlock: false),
      .init(id: "say", title: "Answer", needsUnlock: true, takesText: true),
    ])

  static func mutation(_ reply: NoticeReply) -> Mutation? {
    Mutation(
      kind: .other, route: "POST /sample/\(reply.notice)/\(reply.action)",
      body: reply.text.map { ["text": .string($0)] } ?? [:])
  }
}

/// What the first answer does on the phone itself takes longer than the second one needs for all of its way.
private struct SlowAtFirst: NoticeKind {
  static let category = NoticeCategory(
    id: "slow", actions: [.init(id: "no", title: "Not now", needsUnlock: false)])
  static let second = Mutex<CheckedContinuation<Void, Never>?>(nil)

  static func mutation(_ reply: NoticeReply) -> Mutation? {
    Mutation(kind: .other, route: "POST /slow/\(reply.notice)")
  }

  static func atOnce(_ reply: NoticeReply, _ notifier: any Notifier, now: Date) async -> [String]? {
    if reply.notice == "first" {
      await withCheckedContinuation { waiting in second.withLock { $0 = waiting } }
      for _ in 0..<50 { await Task.yield() }
    } else {
      second.withLock {
        $0?.resume()
        $0 = nil
      }
    }
    return nil
  }
}

private struct Quick: WakeWork {
  static let id = "quick"
  static func run(_ workspace: Workspace) async throws { _ = try await workspace.store.outbox() }
}

private struct Broken: WakeWork {
  static let id = "broken"
  static func run(_ workspace: Workspace) async throws { throw CancellationError() }
}

/// Never ends, and does not listen when it is asked to.
private struct Deaf: WakeWork {
  static let id = "deaf"
  static func run(_ workspace: Workspace) async throws {
    await withCheckedContinuation { waiting in kept.withLock { $0 = waiting } }
  }
  static let kept = Mutex<CheckedContinuation<Void, Never>?>(nil)
}

@MainActor @Suite struct BackgroundTests {
  @Test func aRowOfTheTableIsAllThatACategoryNeeds() async throws {
    let (demo, workspace) = try await open()
    let catalog = Catalog([.notices(SampleNotices.self), .notices(SampleNotices.self)])
    #expect(catalog.problems == [.twoCategories("sample")])
    // One desk takes the answers, and this one knows the category.
    demo.desk.close()
    let desk = NoticeDesk(client: demo.client, catalog: catalog)
    // Taken before anybody listened, as when the app was locked, and without a connection.
    demo.notifier.answers.add(NoticeReply(notice: "crd_1", category: "sample", action: "no"))
    await demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("no connection") { !workspace.link.isLive }
    desk.open()
    defer { desk.close() }
    demo.notifier.answers.add(
      NoticeReply(notice: "crd_2", category: "sample", action: "say", text: "at noon"))
    demo.notifier.answers.add(NoticeReply(notice: "crd_3", category: "sample", action: "other"))
    demo.notifier.answers.add(NoticeReply(notice: "crd_4", category: "strange", action: "no"))
    try await eventually("both wait in the outbox") {
      try await workspace.store.outbox().count == 2
    }
    let items = try await workspace.store.outbox()
    #expect(items.map(\.mutation.route) == ["POST /sample/crd_1/no", "POST /sample/crd_2/say"])
    #expect(items[1].mutation.body["text"] == .string("at noon"))
    #expect(items.allSatisfy { $0.state == .queued })
    #expect(demo.notifier.state.withLock { $0.categories } == [SampleNotices.category])
  }

  /// "Snooze" and then "Done" is not the same as the other way round.
  @Test func answersGoOutInTheOrderInWhichTheyWereGiven() async throws {
    let (demo, workspace) = try await open()
    demo.desk.close()
    await demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("no connection") { !workspace.link.isLive }
    let desk = NoticeDesk(client: demo.client, catalog: Catalog([.notices(SlowAtFirst.self)]))
    desk.open()
    defer { desk.close() }
    demo.notifier.answers.add(NoticeReply(notice: "first", category: "slow", action: "no"))
    try await eventually("the first one is at work") {
      SlowAtFirst.second.withLock { $0 != nil }
    }
    demo.notifier.answers.add(NoticeReply(notice: "second", category: "slow", action: "no"))
    try await eventually("both wait in the outbox") {
      try await workspace.store.outbox().count == 2
    }
    let items = try await workspace.store.outbox()
    #expect(items.map(\.mutation.route) == ["POST /slow/first", "POST /slow/second"])
  }

  @Test func oneIdIsOneNotice() async throws {
    let notifier = TestNotifier()
    let first = Notice(id: "crd_1", title: "One", body: "", level: .passive)
    let later = Notice(id: "crd_1", title: "Two", body: "", category: "sample")
    notifier.schedule(first, .at(Date(timeIntervalSinceNow: 60)))
    let place = NoticeTime.region(latitude: 1, longitude: 2, radius: 100, entering: true)
    notifier.schedule(later, place)
    #expect(notifier.pending() == ["crd_1"])
    #expect(notifier.state.withLock { $0.scheduled.map(\.notice) } == [later])
    notifier.show(later)
    #expect(notifier.pending().isEmpty && notifier.delivered() == ["crd_1"])
    notifier.withdraw(["crd_1"])
    #expect(notifier.delivered().isEmpty)
  }

  @Test func noWorkHoldsUpAWake() async throws {
    let (_, workspace) = try await open(.empty)
    let catalog = Catalog([
      .wake(Quick.self), .wake(Broken.self), .wake(Deaf.self), .wake(Quick.self),
    ])
    #expect(catalog.problems == [.twoWakes("quick")])
    #expect(Catalog.longestWake == .seconds(5))
    var results: [String: WakeResult] = [:]
    Task { results = await catalog.wake(workspace, limit: .seconds(1)) }
    try await eventually("the wake is over") { !results.isEmpty }
    #expect(results["broken"] == .failed && results["deaf"] == .outOfTime)
    #expect(results["quick"] == .done)
    Deaf.kept.withLock {
      $0?.resume()
      $0 = nil
    }
  }
}

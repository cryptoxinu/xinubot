import Foundation
import HelperCore
import Testing
import XinuProtocol

@testable import Placer

/// R-542: whatever goes wrong once, one build runs in the end.
@Suite(.timeLimit(.minutes(5))) struct WayBackTests {
  private func at(_ state: Placement.State, _ site: Site, _ placer: Placer) async throws {
    try await site.pass { try await placer.placement().state == state }
  }
  /// Time goes on, whether something waits for it or not.
  private func wait(_ site: Site, minutes: Int) async {
    for _ in 0..<minutes {
      site.clock.advance(60)
      try? await Task.sleep(for: .milliseconds(2))
    }
  }

  // MARK: It is tried until it is done (UP-4)

  /// Once it is written down that it goes back, that is not written again.
  @Test(arguments: [("before_returning", 3), ("returning", 1), ("swapped_back", 3)])
  func aWayBackThatFailsIsTriedAgainUntilItIsDone(step: String, times: Int) async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.update(placer)
    try await site.pass { site.starter.count == 1 }
    site.breaks.withLock { $0 = [step: times] }
    try await at(.returned, site, placer)
    #expect(site.breaks.withLock { $0[step] } == 0)
    #expect(program(site.app) == "1.0.0")
    // The one that lies there is started, also when what failed came after the change.
    try await site.pass { site.starter.count == 2 }
    #expect(site.starter.starts.withLock { $0 } == [true, true])
  }

  @Test func aFullDiskGivesUpTheSpareBytesForTheWayBack() async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.update(placer)
    let spare = site.work.appending(path: "spare")
    #expect(exists(spare))
    site.isFullUntilSpared.withLock { $0 = true }
    try await placer.failed("1.1.0", .notGood)
    #expect(program(site.app) == "1.0.0")
    #expect(!exists(spare))
  }

  @Test func aDiskThatIsFullForAWhileOnlyPutsTheWayBackOff() async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.update(placer)
    site.isFull.withLock { $0 = true }
    #expect(await fault { try await placer.failed("1.1.0", .notGood) } == .diskLow)
    await wait(site, minutes: 60)
    #expect(program(site.app) == "1.1.0")
    site.isFull.withLock { $0 = false }
    try await at(.returned, site, placer)
    #expect(program(site.app) == "1.0.0")
  }

  @Test func whenNeitherRunsTheOneBeforeIsTriedAgainLaterAndLater() async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.update(placer)
    try await placer.failed("1.1.0", .notGood)
    var waits: [Double] = []
    for _ in 0..<3 {
      // Nobody calls the one before good either, so the new one gets the word.
      try await at(.rescue, site, placer)
      #expect(program(site.app) == "1.1.0")
      #expect(try await placer.placement().awaits == "1.1.0")
      let began = site.clock.now()
      try await at(.returned, site, placer)
      waits.append((site.clock.now().timeIntervalSince(began) / 60).rounded())
      #expect(program(site.app) == "1.0.0")
    }
    #expect(waits == [10, 20, 40])
    // At last one of them runs, and only now is the other one gone.
    try await placer.good("1.0.0")
    #expect(try await placer.placement().state == .back)
    #expect(try site.kept().isEmpty)
  }

  @Test func theNewBuildThatRunsAfterAllStaysAndHasItsWayBack() async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.update(placer)
    try await placer.failed("1.1.0", .notGood)
    try await placer.failed("1.0.0", .notGood)
    #expect(try await placer.placement().state == .rescue)
    // It is there because nothing else runs, so falling again changes nothing.
    #expect(await fault { try await placer.failed("1.1.0", .notGood) } == .running)
    try await placer.good("1.1.0")
    #expect(
      try await placer.placement()
        == .init(.good, from: "1.0.0", to: "1.1.0", previous: "1.0.0", updater: "7"))
  }

  @Test func aMacThatStartsWhileNeitherRunsTriesTheOneBeforeAtOnce() async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.update(placer)
    try await placer.failed("1.1.0", .notGood)
    try await placer.failed("1.0.0", .notGood)
    let next = site.placer()
    try await next.begin()
    #expect(try await next.placement().state == .returned)
    #expect(program(site.app) == "1.0.0")
  }

  @Test func aSignOfLifeStartsTheTimeAgain() async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.update(placer)
    try await site.pass { site.starter.count == 1 }
    let until = site.clock.now().addingTimeInterval(11 * 60)
    try await site.pass {
      try await placer.alive("1.1.0")
      return site.clock.now() >= until
    }
    #expect(try await placer.placement().state == .watching)
    try await at(.returned, site, placer)
  }

  @Test(arguments: [false, true])
  func aBuildThatFallsAfterItWasGoodIsLeftForTheOneBefore(nextIsReady: Bool) async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.update(placer)
    try await placer.good("1.1.0")
    if nextIsReady {
      try site.next("1.2.0", build: 3)
      try await site.stage(placer) { $0.version = "1.2.0" }
    }
    try await placer.failed("1.1.0", .notGood)
    #expect(program(site.app) == "1.0.0")
    try await placer.good("1.0.0")
    // Nothing is left to go back to, and it says so.
    #expect(await fault { try await placer.failed("1.0.0", .notGood) } == .noPrevious)
    #expect(program(site.app) == "1.0.0")
  }

  // MARK: What an administrator puts there stays (UP-5)

  @Test(
    arguments: [("watching", "1.3.0", 1), ("returned", "1.0.0", 2), ("rescue", "1.1.0", 3)],
    [true, false])
  func aBuildThatAnAdministratorPutThereIsNeverReplaced(
    given: (step: String, version: String, starts: Int), isAnew: Bool
  ) async throws {
    let site = try Site()
    var placer = site.placer()
    try await site.update(placer)
    if given.step != "watching" { try await placer.failed("1.1.0", .notGood) }
    if given.step == "rescue" { try await placer.failed("1.0.0", .notGood) }
    try await site.pass { site.starter.starts.withLock { $0.last } == true }
    // Also one of the same version.
    try site.byHand(given.version)
    let its = mark(of: site.app)
    if isAnew {
      placer = site.placer()
      try await placer.begin()
    }
    try await at(.none, site, placer)
    try await site.pass { site.starter.starts.withLock { $0.last } == false }
    await wait(site, minutes: 40)
    #expect(mark(of: site.app) == its)
    #expect(program(site.app) == given.version)
    #expect(try await placer.placement().reason == .byHand)
    #expect(try site.kept().isEmpty)
  }

  @Test func aStuckWayBackDoesNotTouchTheBuildOfAnAdministrator() async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.update(placer)
    site.breaks.withLock { $0 = ["returning": 1] }
    await #expect(throws: POSIXError.self) { try await placer.failed("1.1.0", .notGood) }
    try site.byHand("1.3.0")
    try await at(.none, site, placer)
    #expect(program(site.app) == "1.3.0")
  }

  @Test func aBuildOfAnAdministratorBeforeTheChangeEndsTheUpdate() async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.stage(placer)
    try site.byHand("1.3.0")
    #expect(await fault { try await placer.place(site.release.sha256) } == .byHand)
    #expect(program(site.app) == "1.3.0")
    #expect(try await placer.placement().state == .none)
    #expect(try site.kept().isEmpty)
  }

  // MARK: The way back of the first update (UP-7)

  @Test func anUpdateThatIsReadyAndNotInstalledKeepsTheWayBackOfTheFirst() async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.update(placer)
    try await placer.good("1.1.0")
    try site.next("1.2.0", build: 3)
    // Twice, as after a backup that failed.
    for _ in 0..<2 {
      try await site.stage(placer) { $0.version = "1.2.0" }
      #expect(try await placer.placement().previous == "1.0.0")
    }
    let next = site.placer()
    try await next.begin()
    #expect(try await next.placement().state == .staged)
    #expect(try await next.placement().previous == "1.0.0")
    try await next.back(to: "1.0.0")
    #expect(program(site.app) == "1.0.0")
    try await next.good("1.0.0")
    #expect(try site.kept().isEmpty)
  }

  @Test func anUpdateThatCouldNotBePutInPlaceKeepsTheWayBackOfTheFirst() async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.update(placer)
    try await placer.good("1.1.0")
    try site.next("1.2.0", build: 3)
    try await site.stage(placer) { $0.version = "1.2.0" }
    site.breaks.withLock { $0 = ["placing": 1] }
    #expect(await fault { try await placer.place(site.release.sha256) } == .notPlaced)
    #expect(program(site.app) == "1.1.0")
    let now = try await placer.placement()
    #expect(now.state == .good && now.previous == "1.0.0")
    #expect(now.to == "1.2.0" && now.reason == .notPlaced)
    try await placer.back(to: "1.0.0")
    #expect(program(site.app) == "1.0.0")
  }
}

import Foundation
import HelperCore
import Synchronization
import Testing
import XinuProtocol

@testable import Placer

@Suite(.timeLimit(.minutes(5))) struct PlacerTests {
  @Test func aGoodBuildStaysAndTheOneBeforeIsKeptForAWhile() async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.stage(placer)
    #expect(
      try await placer.placement()
        == .init(.staged, from: "1.0.0", to: "1.1.0", updater: "7"))
    #expect(program(site.app) == "1.0.0")
    try await placer.place(site.release.sha256)
    #expect(program(site.app) == "1.1.0")
    #expect(try await placer.placement().state == .watching)
    try await site.pass { site.starter.count == 1 }
    #expect(site.starter.starts.withLock { $0 } == [true])
    try await placer.good("1.1.0")
    try await placer.good("1.1.0")
    let now = try await placer.placement()
    #expect(
      now == .init(.good, from: "1.0.0", to: "1.1.0", previous: "1.0.0", updater: "7"))
    #expect(try site.kept() == ["other.app"])
    // Without a word from Xinu Host nothing goes back after that.
    site.clock.advance(10 * 60)
    #expect(program(site.app) == "1.1.0")
    site.clock.advance(8 * 24 * 60 * 60)
    #expect(try await placer.placement() == .init(.none, updater: "7"))
    #expect(try site.kept().isEmpty)
  }

  @Test func aBuildThatNobodyCallsGoodIsLeftAfterTwoMinutesOfALogin() async throws {
    let site = try Site()
    let placer = site.placer()
    site.starter.isLoggedIn.withLock { $0 = false }
    try await site.update(placer)
    // Nobody is logged in, so it had no chance yet.
    for _ in 0..<100 {
      site.clock.advance(5)
      try? await Task.sleep(for: .milliseconds(1))
    }
    #expect(site.starter.count == 0)
    #expect(program(site.app) == "1.1.0")
    site.starter.isLoggedIn.withLock { $0 = true }
    let began = site.clock.now()
    try await site.pass { try await placer.placement().state == .returned }
    #expect(site.clock.now().timeIntervalSince(began) <= 5 * 60)
    #expect(program(site.app) == "1.0.0")
    #expect(try await placer.placement().awaits == "1.0.0")
    // The one that was left stays until the one before is known to run.
    #expect(try site.kept() == ["other.app"])
    try await site.pass { site.starter.count == 2 }
    try await placer.good("1.0.0")
    #expect(
      try await placer.placement()
        == .init(.back, from: "1.0.0", to: "1.1.0", reason: .notGood, updater: "7"))
    #expect(try site.kept().isEmpty)
    // The same build may be signed for again.
    try await site.update(placer)
    #expect(program(site.app) == "1.1.0")
  }

  @Test func aBuildThatSaysItFailedIsLeftAtOnceAndASignedWayBackLeavesAGoodOne() async throws {
    let site = try Site()
    let placer = site.placer()
    try await site.update(placer)
    #expect(await fault { try await placer.failed("1.0.0", .notGood) } == .running)
    try await placer.failed("1.1.0", .notGood)
    #expect(program(site.app) == "1.0.0")
    #expect(await fault { try await site.stage(placer) } == .running)
    try await placer.good("1.0.0")
    try await site.update(placer)
    try await placer.good("1.1.0")
    #expect(await fault { try await placer.back(to: "0.9.0") } == .noPrevious)
    try await placer.back(to: "1.0.0")
    #expect(program(site.app) == "1.0.0")
    #expect(try await placer.placement().awaits == "1.0.0")
    try await placer.good("1.0.0")
    #expect(
      try await placer.placement() == .init(.none, from: "1.0.0", to: "1.1.0", updater: "7"))
    #expect(await fault { try await placer.back(to: "1.0.0") } == .noPrevious)
    #expect(try site.kept().isEmpty)
  }

  @Test func whatIsNotRightChangesNothing() async throws {
    let site = try Site()
    let placer = site.placer()
    let same = { (why: PlaceFault?) async throws -> Bool in
      let beside = try site.kept()
      let work = try FileManager.default.contentsOfDirectory(atPath: path(site.work))
      return why != nil && program(site.app) == "1.0.0" && beside.isEmpty
        && !work.contains("image.dmg")
    }
    var why = await fault { try await site.stage(placer) { $0.version = "1.0.0" } }
    #expect(why == .notNewer)
    #expect(try await same(why))
    why = await fault { try await site.stage(placer) { $0.version = "0.9.9" } }
    #expect(why == .notNewer)
    why = await fault {
      try await site.stage(placer) { $0.sha256 = String(repeating: "a", count: 64) }
    }
    #expect(why == .wrongDigest)
    #expect(try await same(why))
    why = await fault { try await site.stage(placer) { $0.size -= 1 } }
    #expect(why == .wrongDigest)
    #expect(try await same(why))
    for bad in [PlaceFault.badSignature, .notNewer, .wrongDigest] {
      site.check.app.withLock { $0 = bad }
      why = await fault { try await site.stage(placer) }
      #expect(why == bad)
      #expect(try await same(why))
    }
    site.check.app.withLock { $0 = nil }
    site.check.image.withLock { $0 = .badSignature }
    why = await fault { try await site.stage(placer) }
    #expect(why == .badSignature)
    #expect(try await same(why))
    site.check.image.withLock { $0 = nil }
    // Only what was staged is placed.
    #expect(await fault { try await placer.place(site.release.sha256) } == .notSigned)
    try await site.stage(placer)
    #expect(await fault { try await placer.place("another") } == .notSigned)
    #expect(program(site.app) == "1.0.0")
  }

  @Test func aFullDiskChangesNothing() async throws {
    let site = try Site()
    let placer = site.placer()
    site.free.withLock { $0 = 10_000_000 }
    #expect(await fault { try await site.stage(placer) } == .diskLow)
    // It fills up in the middle.
    site.free.withLock { $0 = 100_000_000_000 }
    site.commands.fails.withLock { $0 = ["/usr/bin/ditto"] }
    #expect(await fault { try await site.stage(placer) } == .notPlaced)
    #expect(program(site.app) == "1.0.0")
    #expect(try site.kept().isEmpty)
    #expect(try await placer.placement() == .init(.none, updater: "7"))
  }

  @Test func oneUpdateAtATime() async throws {
    let site = try Site()
    let placer = site.placer()
    async let first = fault { try await site.stage(placer) }
    async let second = fault { try await site.stage(placer) }
    let both = await [first, second]
    #expect(both.filter { $0 == nil }.count == 1 && both.contains(.running))
    try await placer.place(site.release.sha256)
    #expect(await fault { try await site.stage(placer) } == .running)
    #expect(await fault { try await placer.place(site.release.sha256) } == .running)
  }

  /// `update.power`: the folder as it lay there at each step is what a Mac finds that went off then.
  @Test func aMacThatGoesOffAtAnyStepHasOneWholeBuildAndGoesOn() async throws {
    let site = try Site()
    let placer = site.placer(takesShots: true)
    try await site.update(placer)
    try await placer.failed("1.1.0", .notGood)
    let steps = site.shots.withLock { $0 }
    #expect(
      steps == [
        "copied", "unpacked", "before_placing", "placing", "swapped", "cleared", "moved",
        "watching", "before_returning", "returning", "swapped_back",
      ])
    for step in steps {
      let folder = site.shot(step)
      let app = folder.appending(path: "Applications/Xinu Host.app")
      let lies = try #require(program(app), "\(step): no app")
      #expect(text("CFBundleShortVersionString", of: app) == lies, "\(step)")
      let next = site.placer(at: folder)
      try await next.begin()
      let now = try await next.placement()
      let isNew = ["swapped", "cleared", "moved", "watching", "before_returning"].contains(step)
      #expect(program(app) == (isNew ? "1.1.0" : "1.0.0"), "\(step)")
      if isNew {
        #expect(now.state == .watching, "\(step)")
        try await site.pass { try await next.placement().state == .returned }
        #expect(program(app) == "1.0.0", "\(step)")
        try await next.good("1.0.0")
      } else if step == "placing" {
        #expect(now == .init(.none, from: "1.0.0", to: "1.1.0", reason: .power, updater: "7"))
      } else if ["returning", "swapped_back"].contains(step) {
        #expect(now.state == .returned, "\(step)")
        try await next.good("1.0.0")
      } else {
        #expect([.none, .staged].contains(now.state), "\(step)")
      }
      // A second start changes nothing more, and the next update goes through.
      try await site.placer(at: folder).begin()
      let last = site.placer(at: folder)
      try await site.update(last)
      try await last.good("1.1.0")
      #expect(program(app) == "1.1.0", "\(step)")
      #expect(try site.kept(folder) == ["other.app"], "\(step)")
    }
  }

  @Test func aSecondUpdateThatFailsKeepsTheWayBackOfTheFirst() async throws {
    let scratch = try Scratch()
    let site = try Site(in: scratch)
    try await site.update(site.placer())
    let placer = site.placer()
    try await placer.begin()
    try await placer.good("1.1.0")
    site.check.app.withLock { $0 = .badSignature }
    #expect(await fault { try await site.stage(placer) { $0.version = "1.2.0" } } == .badSignature)
    #expect(try await placer.placement().previous == "1.0.0")
    try await placer.back(to: "1.0.0")
    #expect(program(site.app) == "1.0.0")
  }

  @Test func twoInstallationsUpdateApart() async throws {
    let scratch = try Scratch()
    let (owner, friend) = (try Site("owner", in: scratch), try Site("friend", in: scratch))
    let (a, b) = (owner.placer(), friend.placer())
    async let one: Void = owner.update(a)
    async let two: Void = friend.update(b)
    _ = try await (one, two)
    try await a.good("1.1.0")
    try await b.failed("1.1.0", .notGood)
    #expect(program(owner.app) == "1.1.0")
    #expect(program(friend.app) == "1.0.0")
    #expect(try await a.placement().state == .good)
    #expect(try await b.placement().state == .returned)
  }

  @Test func aJournalThatCannotBeReadStopsEverything() async throws {
    let site = try Site()
    try Data("{".utf8).write(to: site.work.appending(path: "journal.json"))
    let placer = site.placer()
    #expect(await fault { try await placer.begin() } == .notPlaced)
    #expect(await fault { try await site.stage(placer) } == .notPlaced)
    #expect(program(site.app) == "1.0.0")
  }

  @Test func aRealImageIsOpenedAndAnAppOfNobodyIsRefused() async throws {
    let site = try Site(in: Scratch(owners: true))
    let commands = SystemCommands(patience: 120)
    let from = site.commands.inside.deletingLastPathComponent()
    let image = site.work.appending(path: "image.dmg")
    let made = await commands.run(
      "/usr/bin/hdiutil",
      ["create", "-quiet", "-fs", "APFS", "-volname", "x", "-srcfolder", path(from), path(image)])
    try #require(made?.status == 0)
    let files = BuildFiles(app: site.app, work: site.work, owner: getuid(), commands: commands)
    try await files.unpack()
    #expect(program(files.url(.staged)) == "1.1.0")
    #expect(
      try FileManager.default.contentsOfDirectory(atPath: path(site.work)).sorted()
        == ["image.dmg", "staged.app"])
    // It is not signed, and neither is the image.
    let check = try #require(
      SystemBuildCheck(team: "EXAMPLE123", bundleId: "org.example.host", commands: commands))
    #expect(await fault { try await check.image(image) } == .badSignature)
    let app = files.url(.staged)
    #expect(await fault { try await check.app(app, site.release, over: site.app) } == .badSignature)
    #expect(SystemBuildCheck(team: "A\" or true", bundleId: "x", commands: commands) == nil)
  }

  private func reach(_ service: PlaceService) -> PlacerClient? {
    PlacerClient(clock: SystemClock()) { PlacerClient.Line(endpoint: service.endpoint) }
  }

  /// The program of root was not there for a moment: Xinu Host finds it again without a new start (GA-9).
  @Test func aLineThatFoundNobodyIsReplaced() async throws {
    let site = try Site()
    let service = PlaceService(
      service: nil, caller: .init(requirement: "", account: getuid(), app: ""),
      placer: site.placer()
    ) { _ in true }
    let isThere = Mutex(false)
    let client = try #require(
      PlacerClient(clock: SystemClock()) {
        isThere.withLock { $0 }
          ? PlacerClient.Line(endpoint: service.endpoint)
          : PlacerClient.Line(service: "org.example.place.none", requirement: "anchor apple")
      })
    for _ in 0..<2 {
      #expect(await fault { _ = try await client.placement() } == .updaterMissing)
    }
    isThere.withLock { $0 = true }
    // This question still goes to the dead one.
    await #expect(throws: PlaceFault.updaterMissing) { try await client.placement() }
    #expect(try await client.placement() == .init(.none, updater: "7"))
  }

  @Test func whatXinuHostAsksForArrivesAndNobodyElseIsHeard() async throws {
    let site = try Site()
    let placer = site.placer()
    let caller = PlaceService.Caller(requirement: "", account: getuid(), app: "")
    let service = PlaceService(service: nil, caller: caller, placer: placer) { _ in true }
    let client = try #require(reach(service))
    #expect(try await client.placement() == .init(.none, updater: "7"))
    #expect(await fault { try await client.place(site.release.sha256) } == .notSigned)
    try await client.stage(site.release, image: FileHandle(forReadingFrom: site.image))
    try await client.place(site.release.sha256)
    #expect(try await client.placement().state == .watching)
    try await client.alive("1.1.0")
    #expect(await fault { try await client.alive("1.0.0") } == .running)
    try await client.rests("1.1.0")
    try await client.failed("1.1.0", .notGood)
    #expect(try await client.placement().reason == .notGood)
    try await client.again("1.1.0")
    #expect(try await client.placement().state == .rescue)

    // Another place, and another account.
    let elsewhere = PlaceService(service: nil, caller: caller, placer: placer)
    let other = PlaceService(
      service: nil, caller: .init(requirement: "", account: getuid() + 1, app: ""), placer: placer
    ) { _ in true }
    for service in [elsewhere, other] {
      let client = try #require(reach(service))
      await #expect(throws: (any Error).self) { try await client.placement() }
    }
    // And a Mac on which no administrator has installed it.
    let nobody = try #require(
      PlacerClient(
        service: "org.example.place.none", requirement: "anchor apple", clock: SystemClock()))
    #expect(await fault { _ = try await nobody.placement() } == .updaterMissing)
  }
}

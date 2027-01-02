import Foundation
import Synchronization
import Testing
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// The page about updates, on a daemon that is played.
@MainActor @Suite struct UpdateTests {
  nonisolated private static let offer = UpdateOffer(
    version: "1.1.0", commit: String(repeating: "b", count: 40),
    digest: String(repeating: "c", count: 64), notes: "Faster")

  private func page(_ change: @escaping @Sendable (inout UpdateStatus) -> Void) async throws -> (
    demo: Demo, workspace: Workspace, stage: Stage, model: UpdateModel
  ) {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn { change(&$0.update) }
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    return (demo, workspace, stage, UpdateModel(stage: stage))
  }

  /// Reads to the end and signs what the stage asks for.
  private func sign(_ stage: Stage, _ workspace: Workspace) async throws {
    let item = try #require(stage.signing)
    let sheet = SigningModel(item, workspace: workspace, close: stage.endSigning)
    await sheet.load()
    #expect(!sheet.canSign, "nobody has read it yet")
    sheet.end(of: sheet.reading, isVisible: true)
    await sheet.sign()
    #expect(sheet.problem == nil && stage.signing == nil)
  }

  @Test func theOwnerSignsForTheVeryBuildThatIsShown() async throws {
    let (demo, workspace, stage, model) = try await page { $0.available = Self.offer }
    await stage.perform(.open(surface: UpdateSurface.id, [:]), card: nil)
    #expect(stage.surface?.surface == UpdateSurface.id)
    await model.read()
    #expect(model.look.step == .install(Self.offer) && model.look.notes == "Faster")
    #expect(await demo.daemon.updates.isEmpty)
    await model.take(.install(Self.offer))
    try await sign(stage, workspace)
    let signed = await demo.daemon.updates
    guard signed.count == 1, case .release(let body) = signed[0] else {
      Issue.record("not one release")
      return
    }
    #expect(body.version == Self.offer.version && body.commit == Self.offer.commit)
    #expect(body.digest == Self.offer.digest && !body.nonce.isEmpty)
    #expect(
      demo.vault.state.withLock { $0.prompts } == ["Install version 1.1.0 on your Mac"])
  }

  @Test func whatIsSignedForTonightWaitsAndCanBeTakenBack() async throws {
    let (demo, workspace, stage, model) = try await page { $0.available = Self.offer }
    await model.read()
    #expect(UpdateLook.waits(model.status) == "Version 1.1.0 is there")
    #expect(model.look.later == .tonight(Self.offer))
    await model.take(.tonight(Self.offer))
    let body = try #require(
      stage.signing.flatMap { item in
        if case .owner(let body) = item.request { body } else { nil }
      })
    #expect(OwnerWords.warning(body, now: Date())?.contains("between two and six") == true)
    try await sign(stage, workspace)
    guard case .release(let signed)? = await demo.daemon.updates.first else {
      Issue.record("nothing was signed")
      return
    }
    #expect(signed.tonight == true && signed.digest == Self.offer.digest)
    #expect(
      demo.vault.state.withLock { $0.prompts } == ["Install version 1.1.0 on your Mac tonight"])
    await model.read()
    #expect(model.look.title == "Version 1.1.0 comes tonight" && !model.look.isBusy)
    // Now is still possible, and nothing waits for the owner any more.
    #expect(model.look.step == .install(Self.offer) && model.look.later == .notTonight)
    #expect(UpdateLook.waits(model.status) == nil)
    await model.take(.notTonight)
    #expect(model.problem == nil && stage.signing == nil)
    #expect(model.look.later == .tonight(Self.offer))
  }

  @Test func theEntryOfThePageSaysOnlyWhatWaitsForTheOwner() {
    var status = UpdateStatus(current: UpdateCurrent(version: "1.0.0", commit: ""), ways: .ready)
    #expect(UpdateLook.waits(nil) == nil && UpdateLook.waits(status) == nil)
    status.available = Self.offer
    for state in [UpdateState.State.tonight, .checking, .verified, .installing, .trial] {
      status.state = UpdateState(state: state, at: 1, version: "1.1.0")
      #expect(UpdateLook.waits(status) == nil)
    }
    for state in [UpdateState.State.waitsForOwner, .rescue] {
      status.state = UpdateState(state: state, at: 1, version: "1.1.0")
      #expect(UpdateLook.waits(status) == "Xinu Bot needs you")
    }
    // The night had no quiet hour: the page says why, and the version waits as before.
    status.state = UpdateState(state: .refused, at: 1, version: "1.1.0", reason: "no_quiet")
    #expect(UpdateLook.waits(status) == "Version 1.1.0 is there")
    let look = UpdateLook.now(status, .live, releases: nil, isPhone: true)
    #expect(look.text?.contains("There was no quiet hour in the night.") == true)
    // A trial counts the work of the bots, and there is none in a pause.
    status.state = UpdateState(state: .trial, at: 1, version: "1.1.0")
    let paused = UpdateLook.now(status, .paused, releases: nil, isPhone: true).text ?? ""
    #expect(paused.contains("paused") && !paused.contains("at work"))
    let works = UpdateLook.now(status, .live, releases: nil, isPhone: true).text
    #expect(works?.contains("at work on it") == true)
    status.ways = .noUpdater
    #expect(UpdateLook.waits(status) == nil)
  }

  /// The build before runs on a copy and answers two questions. The app still gets the word through.
  @Test func theWayBackIsSignedWhileNothingElseIsTaken() async throws {
    let from = 1_700_000_000_000
    let (demo, workspace, stage, model) = try await page {
      $0.state = UpdateState(state: .waitsForOwner, at: 1, version: "1.1.0", reason: "not_good")
      $0.previous = UpdatePrevious(version: "1.0.0", until: 2, dataFrom: from)
    }
    await demo.daemon.turn {
      $0.waitsForUpdate = true
      $0.cut()
    }
    try await eventually("it waits") { workspace.link == .updateWaits }
    #expect(!workspace.link.isLive && !workspace.link.takesStop)
    try await eventually("it is told") {
      await model.read()
      return model.status != nil
    }
    let previous = UpdatePrevious(version: "1.0.0", until: 2, dataFrom: from)
    #expect(
      model.look.step == .back(previous) && model.look.title == "Version 1.1.0 did not come up")
    await #expect(throws: (any Error).self) {
      try await workspace.now(Mutation(kind: .other, route: "POST /update/start"))
    }
    await model.take(.back(previous))
    let body = try #require(
      stage.signing.flatMap { item in
        if case .owner(let body) = item.request { body } else { nil }
      })
    let warning = OwnerWords.warning(body, now: Date())
    // What cannot be brought over is said before the owner signs.
    for part in ["is put aside on your Mac", "“Never”", "until you sign it again", "to forget"] {
      #expect(warning?.contains(part) == true, "\(part)")
    }
    try await sign(stage, workspace)
    guard case .rollback(let signed)? = await demo.daemon.updates.first else {
      Issue.record("no way back")
      return
    }
    #expect(signed.version == "1.0.0" && signed.dataFrom == from)
    await demo.daemon.turn { $0.waitsForUpdate = false }
    try await eventually("live again") { workspace.link.isLive }
  }

  /// The way back costs the owner data, so the page offers first what costs nothing.
  @Test func theNewerVersionIsTriedAgainByOneTapWhileTheMacWaits() async throws {
    let previous = UpdatePrevious(version: "1.0.0", until: 2, dataFrom: 1_700_000_000_000)
    let (demo, workspace, stage, model) = try await page {
      $0.state = UpdateState(state: .waitsForOwner, at: 1, version: "2.0.0", reason: "not_good")
      $0.previous = previous
      $0.again = "2.0.0"
    }
    await demo.daemon.turn {
      $0.waitsForUpdate = true
      $0.cut()
    }
    try await eventually("it waits") { workspace.link == .updateWaits }
    try await eventually("it is told") {
      await model.read()
      return model.status != nil
    }
    #expect(model.look.step == .again("2.0.0") && model.look.other == previous)
    #expect(model.look.added != nil)
    #expect(model.look.text?.contains("nothing is lost") == true)
    await model.take(.again("2.0.0"))
    #expect(model.problem == nil && stage.signing == nil)
    #expect(await demo.daemon.update.state?.state == .installing)
    #expect(model.look.isBusy)
  }

  @Test func whatWasPutAsideIsCountedAndGoesOnlyByTheOwnersWord() async throws {
    let from = 1_700_000_000_000
    let (demo, _, _, model) = try await page {
      $0.state = UpdateState(state: .trial, at: 1, version: "2.0.0")
      $0.previous = UpdatePrevious(
        version: "1.0.0", until: 2, dataFrom: from,
        added: UpdateAdded(messages: 12, files: 1, vault: 0))
      $0.aside = [
        UpdateAside(
          id: "1700000000001", at: from + 1, from: "1.9.0", dataFrom: from,
          added: UpdateAdded(messages: 1, house: 2), size: 3_000_000, holdsPurged: true)
      ]
    }
    await model.read()
    // Before the owner signs they read how much it is. A kind of which there is none is not named.
    #expect(model.look.added?.contains(": 12 messages and 1 file.") == true)
    let aside = try #require(model.look.asides.first)
    for part in [
      "version 1.9.0", "3 MB", "1 message and 2 devices of your home", "deleted for good",
    ] {
      #expect(aside.text.contains(part), "\(part)")
    }
    await model.delete(aside)
    #expect(model.problem == nil && model.look.asides.isEmpty)
    #expect(await demo.daemon.update.aside == nil)
    // It is gone already: the page says that this did nothing.
    await model.delete(aside)
    #expect(model.problem != nil)
    // The one that waits can delete nothing, and nobody can count what it cannot open.
    var status = UpdateStatus(
      current: UpdateCurrent(version: "1.0.0", commit: ""),
      previous: UpdatePrevious(version: "1.0.0", until: 2, dataFrom: from, added: UpdateAdded()),
      state: UpdateState(state: .waitsForOwner, at: 1, version: "2.0.0"), ways: .ready)
    status.aside = [UpdateAside(id: "1", at: 1, added: UpdateAdded(), size: 0)]
    let waits = UpdateLook.now(status, .updateWaits, releases: nil, isPhone: true)
    #expect(waits.asides.isEmpty && waits.added?.contains("The version before cannot") == true)
    status.previous?.dataFrom = nil
    #expect(UpdateLook.now(status, .live, releases: nil, isPhone: true).added == nil)
  }

  @Test func eachSideThatIsTooOldHasItsPage() {
    let releases = URL(string: "https://github.com/example/xinubot/releases")
    let look = { (side: LinkState.TooOld, isPhone: Bool) in
      UpdateLook.now(nil, .tooOld(side), releases: releases, isPhone: isPhone)
    }
    #expect(look(.app, true).title == "Update this app" && look(.app, true).step == nil)
    #expect(look(.app, false).step == releases.map(UpdateLook.Step.release))
    #expect(look(.app, false).text?.contains("approved Mac app") == true)
    #expect(look(.daemon, true).title == "Update Xinu Bot on your Mac")
    #expect(look(.daemon, false).step == nil)
  }

  /// Without the proof nothing is sent to it, so neither page promises that.
  @Test(arguments: [LinkState.TooOld.app, .daemon], [true, false])
  func onlyAMacThatProvedWhoItIsTakesAStopWhileASideIsTooOld(side: LinkState.TooOld, isProven: Bool)
  {
    let link = LinkState.tooOld(side, isProven: isProven)
    for isPhone in [true, false] {
      let text = UpdateLook.now(nil, link, releases: nil, isPhone: isPhone).text ?? ""
      #expect(text.contains("you can read"))
      #expect(text.contains("stop and deny") == link.takesStop)
      #expect(text.contains("sent later") == isProven)
    }
  }

  @Test func whatIsShownFollowsTheMac() {
    let day: TimeInterval = 24 * 60 * 60
    var time = Date(timeIntervalSince1970: 1_700_000_000)
    var status = UpdateStatus(
      current: UpdateCurrent(version: "1.0.0", commit: ""), checkedAt: time.millis, ways: .ready)
    func look(_ link: LinkState = .live) -> UpdateLook {
      .now(status, link, releases: nil, isPhone: true, at: time)
    }
    #expect(look().tone == .good && look().step == nil)
    #expect(look().text == "This is the newest version.")
    #expect(look().foot?.hasPrefix("Last looked: ") == true)
    // Nobody says that all is well when it has not been looked for weeks, or never.
    time += 13 * day
    #expect(look().tone == .good)
    time += 2 * day
    #expect(look().tone == .warn && look().text?.contains("nobody knows") == true)
    status.checkedAt = nil
    #expect(look().tone == .quiet && look().foot == nil)
    #expect(look().text == "Your Mac has not looked for a newer version yet.")
    status.checkedAt = time.millis
    // The program of root is as old as the last visit of an administrator.
    status.updater = "1.0.0"
    #expect(look().foot?.contains("still") == false)
    status.updater = "0.9.0"
    #expect(look().foot?.contains("still 0.9.0") == true)
    #expect(look(.noInternet).title == "Cannot reach your Mac")
    #expect(UpdateLook.now(nil, .live, releases: nil, isPhone: true).isBusy)
    // Nobody is asked to sign for what this Mac cannot do.
    status.available = Self.offer
    for ways in [UpdateStatus.Ways.noUpdater, .noSource] {
      status.ways = ways
      #expect(look().step == nil && look().tone == .warn)
    }
    status.ways = .ready
    // While it is put in place the Mac is away, and that is no fault.
    for state in [UpdateState.State.checking, .verified, .installing] {
      status.state = UpdateState(state: state, at: 1, version: "1.1.0")
      #expect(look(.hostSilent(.distantPast)).isBusy && look(.paused).isBusy)
      #expect(look().step == nil)
    }
    // The bots work on the new one: nothing is busy, nothing is offered, and the way back is there.
    status.state = UpdateState(state: .trial, at: 1, version: "1.1.0")
    status.previous = UpdatePrevious(version: "1.0.0", until: 2)
    #expect(!look().isBusy && look().step == nil && look().other?.version == "1.0.0")
    #expect(look().title == "Version 1.1.0 is being tried")
    #expect(look().text?.contains("the version before returns by itself") == true)
    status.previous = nil
    // The vault got another key meanwhile, because a device was removed.
    status.noPrevious = .vaultKey
    #expect(look().other == nil && look().text?.contains("You can no longer go back") == true)
    status.noPrevious = nil
    // Neither of the two runs: the page says why, and asks for nothing.
    status.state = UpdateState(state: .rescue, at: 1, version: "1.1.0", reason: "disk_low")
    for link in [LinkState.live, .updateWaits] {
      #expect(look(link).title == "Xinu Bot does not come up" && look(link).step == nil)
      #expect(look(link).text?.hasPrefix("The disk of your Mac is full") == true)
      #expect(look(link).tone == .warn)
    }
    status.state = UpdateState(state: .wentBack, at: 1, version: "1.1.0", reason: "not_good")
    #expect(
      look().text?.contains("the one before runs again. It did not come up, or it fell") == true)
    #expect(look().step == .install(Self.offer))
    status.previous = UpdatePrevious(version: "0.9.0", until: 2)
    #expect(look().other?.version == "0.9.0")
    // The owner signed for this one, so it is no fault.
    status.state = UpdateState(state: .wentBack, at: 1, version: "1.1.0")
    status.available = nil
    #expect(look().text?.hasPrefix("You went back from version 1.1.0. ") == true)
    #expect(look().tone == .good)
  }

  // MARK: Rule 30 of L35, while nobody touches it

  /// Notes how long each wait would be, and lasts a thousandth of it.
  private final class ShortClock: Clock {
    private let noted = Mutex<[Duration]>([])
    var waits: [Duration] { noted.withLock { $0 } }
    let now = ContinuousClock.now
    let minimumResolution = Duration.zero
    func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
      let time = now.duration(to: deadline)
      noted.withLock { $0.append(time) }
      try await Task.sleep(for: time / 1000)
    }
  }

  @Test func aPageThatIsLeftOpenAsksSeldom() async throws {
    let (demo, _, stage, _) = try await page { $0.available = Self.offer }
    let clock = ShortClock()
    let model = UpdateModel(stage: stage, clock: clock)
    var following = Task { await model.follow() }
    try await eventually("it looks now and then") { clock.waits.count >= 4 }
    following.cancel()
    await following.value
    #expect(clock.waits.allSatisfy { $0 == .seconds(30) }, "\(clock.waits)")

    // While one is put in, the Mac cannot tell how far it is.
    await demo.daemon.turn {
      $0.update.state = UpdateState(state: .installing, at: 1, version: "1.1.0")
    }
    let before = clock.waits.count
    following = Task { await model.follow() }
    try await eventually("it is asked for as long as an update takes") {
      clock.waits.last == .seconds(30) && clock.waits.count > before + 190
    }
    following.cancel()
    await following.value
    #expect(clock.waits[before] == .seconds(3))
  }

  @Test func aPageThatNobodyCanSeeAsksForNothing() async throws {
    let session = TestSession()
    let demo = try await Demo(.empty, session: session, pace: .milliseconds(1))
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    try await eventually("the link is live") { workspace.link.isLive }
    let clock = ShortClock()
    let model = UpdateModel(
      stage: Stage(host: workspace, catalog: Catalog(registrations)), clock: clock)
    let before = model.moment
    session.send(.hidden)
    try await eventually("the window is put away") { !workspace.isInSight }
    #expect(model.moment != before, "so the page stops what it did")
    await model.follow()
    #expect(clock.waits.isEmpty && model.status == nil)
    session.send(.seen)
    try await eventually("it is there again") { model.moment == before }
  }

  /// What the Mac says and what the owner does is on the page at once, without a look in between.
  @Test func whatChangesIsReadAtOnce() async throws {
    let (demo, workspace, stage, model) = try await page { $0.available = Self.offer }
    let first = model.moment
    _ = await demo.daemon.append(
      .updateState(UpdateState(state: .checking, at: 1, version: "1.1.0")), in: nil)
    try await eventually("a step of an update") { model.moment.news == first.news + 1 }
    let notice = NoticeCard(code: "update_available", text: "Version 1.1.0", actions: [])
    await demo.daemon.add(card: Samples().card(.notice(notice), id: "crd_update"))
    try await eventually("a new version") { model.moment.news == first.news + 2 }

    let before = model.moment
    await model.take(.install(Self.offer))
    let tapped = model.moment
    try await sign(stage, workspace)
    #expect(tapped != before && model.moment != tapped)
  }
}

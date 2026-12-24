import Foundation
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
    #expect(OwnerWords.warning(body, now: Date())?.contains("is lost") == true)
    try await sign(stage, workspace)
    guard case .rollback(let signed)? = await demo.daemon.updates.first else {
      Issue.record("no way back")
      return
    }
    #expect(signed.version == "1.0.0" && signed.dataFrom == from)
    await demo.daemon.turn { $0.waitsForUpdate = false }
    try await eventually("live again") { workspace.link.isLive }
  }

  @Test func eachSideThatIsTooOldHasItsPage() {
    let releases = URL(string: "https://github.com/example/xinubot/releases/latest")
    let look = { (side: LinkState.TooOld, isPhone: Bool) in
      UpdateLook.now(nil, .tooOld(side), releases: releases, isPhone: isPhone)
    }
    #expect(look(.app, true).title == "Update this app" && look(.app, true).step == nil)
    #expect(look(.app, false).step == releases.map(UpdateLook.Step.release))
    #expect(look(.daemon, true).title == "Update Xinu Bot on your Mac")
    #expect(look(.daemon, false).step == nil)
  }

  @Test func whatIsShownFollowsTheMac() {
    var status = UpdateStatus(
      current: UpdateCurrent(version: "1.0.0", commit: ""), checkedAt: 1, ways: .ready)
    func look(_ link: LinkState = .live) -> UpdateLook {
      .now(status, link, releases: nil, isPhone: true)
    }
    #expect(look().tone == .good && look().step == nil)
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
    status.state = UpdateState(state: .wentBack, at: 1, version: "1.1.0", reason: "not_good")
    #expect(look().text?.contains("the one before runs again. It did not come up.") == true)
    #expect(look().step == .install(Self.offer))
    status.previous = UpdatePrevious(version: "0.9.0", until: 2)
    #expect(look().other?.version == "0.9.0")
    // The owner signed for this one, so it is no fault.
    status.state = UpdateState(state: .wentBack, at: 1, version: "1.1.0")
    status.available = nil
    #expect(look().text?.hasPrefix("You went back from version 1.1.0. ") == true)
    #expect(look().tone == .good)
  }
}

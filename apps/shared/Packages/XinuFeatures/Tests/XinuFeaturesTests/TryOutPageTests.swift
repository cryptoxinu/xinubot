import Foundation
import Look
import Testing
import XinuDemo
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuSync
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures

/// The card about the try-out, what it does, and which pages a try-out does not have (R-569).
@MainActor @Suite struct TryOutPageTests {
  private func page() async throws -> (demo: Demo, model: UpdateModel) {
    let (demo, workspace) = try await open(.empty)
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    return (demo, UpdateModel(stage: stage))
  }

  private func look(
    _ state: TryStatus.State, model: Bool? = nil, spent: Int? = nil, fault: TryFault? = nil,
    end: TryOutEnd? = nil
  ) throws -> TryOutLook {
    try #require(
      .now(
        TryStatus(
          state: state, id: state == .none ? nil : "copy1", limitMicro: 2_000_000,
          endsAt: 1_798_100_000_000, model: model,
          spentMicro: spent, fault: fault), end: end))
  }

  @Test func eachStateSaysWhatIsThereAndWhatCanBeDone() throws {
    let none = try look(.none)
    #expect(none.step == .make && !none.canDelete && !none.warns)
    #expect(none.limit?.contains("2") == true && none.lines.count == 2)
    // Before anybody starts one, so that no work is lost by surprise.
    #expect(
      none.lines.last
        == "What you write in it is gone when you end it, and after 7 days at the latest.")
    #expect(try look(.none, end: .gone).lines.first == "The try-out is over.")

    let making = try look(.making)
    #expect(making.step == nil && making.canDelete && making.limit == nil)

    // This version makes none, and one that goes away offers nothing until it is gone.
    #expect(TryOutLook.now(TryStatus(state: .off, limitMicro: 0), end: nil) == nil)
    let removing = try look(.removing)
    #expect(removing.step == nil && !removing.canDelete && removing.isMoving && making.isMoving)

    let silent = try look(.on, model: false)
    #expect(silent.step == .open && silent.canDelete && silent.limit == nil)
    #expect(silent.lines.first?.contains("It goes by itself on") == true)
    #expect(silent.lines.last?.contains("do not answer") == true)
    #expect(try look(.on, model: true, spent: 120_000).lines.last?.contains("have used") == true)

    let stopped = try look(.stopped, fault: .fell)
    #expect(stopped.step == .startAgain("copy1") && stopped.canDelete && stopped.warns)
    #expect(stopped.lines.first?.contains("stopped by itself") == true)

    // Opening it once more would only end the same way.
    let late = try look(.on, end: .cameLater)
    #expect(late.step == nil && late.canDelete && late.warns)
    #expect(TryOutLook.now(TryStatus(state: .unknown("later"), limitMicro: 0), end: nil) == nil)
  }

  /// With a model the questions of its bots leave the Mac and cost money, so the band never says that nothing is sent.
  @Test func theBandSaysWhichCopyThisIsAndWhatLeavesTheMac() {
    let kind = { (model: Bool?) in
      TryOutKind(TryStatus(state: .on, limitMicro: 1_000_000, version: "1.1.0", model: model))
    }
    #expect(kind(false).title == "Try-out. Nothing is sent.")
    #expect(kind(false).line == "Version 1.1.0. Its bots do not answer.")
    for said in [kind(true), kind(nil), TryOutKind(nil)] {
      #expect(!said.title.contains("Nothing is sent"))
      #expect(said.line.contains("leaves your Mac, and costs up to"))
    }
  }

  /// This device came after an earlier copy. The next one knows it, and can be opened.
  @Test func anEndIsOfTheCopyThatItWasSaidOf() async throws {
    let (demo, model) = try await page()
    await demo.daemon.tries(on: FakeDaemon())
    await model.read()
    let id = try #require(await demo.daemon.tryStatus.id)
    #expect(model.tryOut(.cameLater, of: id)?.step == nil)
    #expect(model.tryOut(.cameLater, of: "another")?.step == .open)
  }

  @Test func aCopyWithoutAnIdCannotBeDeletedFromThePage() throws {
    for state in [TryStatus.State.making, .on, .stopped] {
      let status = TryStatus(state: state, limitMicro: 1_000_000)
      let look = try #require(TryOutLook.now(status, end: nil))
      #expect(!look.canDelete)
    }
  }

  @Test func onlyTheCopyThatThePageShowsIsDeleted() async throws {
    let (demo, model) = try await page()
    await demo.daemon.tries(on: FakeDaemon())
    await model.read()
    // Another device has deleted it and made a new one.
    await demo.daemon.endTryOut()
    await demo.daemon.tries(on: FakeDaemon())
    let id = try #require(await demo.daemon.tryStatus.id)
    // The question was asked about the first, and the page has read of the second before the owner says yes.
    let asked = try #require(model.tryOut(nil)?.id)
    await model.read()
    #expect(model.tryOut(nil)?.id == id && asked != id)
    await model.deleteTryOut(asked)
    #expect(await demo.daemon.tryStatus.id == id)
    #expect(await demo.daemon.tryStatus.state == .on)
    #expect(model.problem == UpdateModel.anotherIsThere)
    await model.deleteTryOut(id)
    #expect(await demo.daemon.tryStatus.state == .none)
    #expect(model.problem == nil)
  }

  @Test func deletingAnAlreadyGoneCopyReportsNoReplacement() async throws {
    let (demo, model) = try await page()
    await demo.daemon.tries(on: FakeDaemon())
    await model.read()
    let asked = try #require(model.tryOut(nil)?.id)
    await demo.daemon.endTryOut()
    await model.deleteTryOut(asked)
    #expect(model.problem == nil)
    #expect(model.tryOut(nil)?.step == .make)
  }

  @Test func eachFaultHasItsOwnWordsAndSaysThatTheBotsAreFine() throws {
    let faults: [TryFault] = [
      .noRoom, .noMemory, .purgeRunning, .notReached, .macosOld, .notOurs, .notUp, .fell, .failed,
    ]
    let words = try faults.map { try look(.none, fault: $0) }
    #expect(words.allSatisfy { $0.warns && $0.step == .make })
    #expect(Set(words.compactMap(\.lines.first)).count == faults.count)
    #expect(words.suffix(4).allSatisfy { $0.lines.first?.contains("Your bots are fine") == true })
  }

  /// What the owner wants to know before an update is whether it runs with their bots (rule 48 of L95).
  @Test func aNewVersionIsTriedBeforeItIsInstalled() async throws {
    let version = { (state: TryStatus.State, fault: TryFault?) in
      let status = TryStatus(
        state: state, limitMicro: 1_000_000, version: state == .none ? nil : "1.1.0",
        model: false, spentMicro: 0, fault: fault)
      return try #require(TryOutLook.now(status, end: nil, runs: "1.0.0", offered: "1.1.0"))
    }
    #expect(try version(.none, nil).offered == "1.1.0")
    #expect(try version(.making, nil).lines.first?.contains("fetches version 1.1.0") == true)
    let on = try version(.on, nil)
    #expect(on.offered == nil)
    #expect(on.lines.first?.contains("Your bots still have 1.0.0.") == true)
    #expect(try version(.stopped, .notUp).lines.first?.contains("Do not install it") == true)

    let (demo, model) = try await page()
    await demo.daemon.turn { $0.copyToTry = FakeDaemon() }
    let hash = { (letter: String, count: Int) in String(repeating: letter, count: count) }
    let status = UpdateStatus(
      current: UpdateCurrent(version: "1.0.0", commit: hash("a", 40)),
      available: UpdateOffer(
        version: "1.1.0", commit: hash("b", 40), digest: hash("c", 64), notes: ""),
      ways: .ready)
    await demo.daemon.turn { $0.update = status }
    await model.read()
    let offered = try #require(model.tryOut(nil)?.offered)
    await model.makeTryOut(answering: false, version: offered)
    #expect(model.problem == nil && model.tryOut(nil)?.step == .open)
    #expect(await demo.daemon.tryStatus.version == "1.1.0")
    // What runs at the Mac is the same as before, and it is still offered.
    #expect(model.status?.current.version == "1.0.0" && model.look.step != nil)
  }

  @Test func itIsMadeOpenedAndDeletedFromThePage() async throws {
    let (demo, model) = try await page()
    let copy = FakeDaemon()
    await demo.daemon.turn { $0.copyToTry = copy }
    await model.read()
    #expect(model.tryOut(demo.client.tryOutEnd)?.step == .make)
    await model.makeTryOut(answering: true)
    #expect(model.problem == nil && model.tryOut(nil)?.step == .open)
    #expect(await demo.daemon.tryStatus.model == true)

    await model.open(demo.client)
    #expect(model.problem == nil && demo.client.tryOut?.isTryOut == true)
    let id = try #require(model.tryOut(nil)?.id)
    await model.deleteTryOut(id)
    try await eventually("it closed") { demo.client.tryOut == nil }
    #expect(demo.client.tryOutEnd == .gone)
    #expect(model.tryOut(demo.client.tryOutEnd)?.lines.first == "The try-out is over.")
  }

  /// Whether its bots answer was chosen when it was made. Nobody is asked again, so nothing changes by itself.
  @Test func oneThatStartsAgainKeepsWhatWasChosen() async throws {
    let (demo, model) = try await page()
    await demo.daemon.turn { $0.copyToTry = FakeDaemon() }
    var copy = TryStatus(
      state: .stopped, id: "copy7", limitMicro: 1_000_000, version: "1.1.0",
      model: false, spentMicro: 120_000, fault: .fell)
    await demo.daemon.endTryOut(copy)
    await model.read()
    #expect(model.tryOut(nil)?.step == .startAgain("copy7"))
    await model.startTryOut("copy7")
    #expect(model.problem == nil)
    #expect(model.tryOut(nil)?.id == "copy7")
    copy.state = .on
    copy.fault = nil
    #expect(await demo.daemon.tryStatus == copy)
  }

  /// A new one begins at nothing spent, so nobody gets one who asked for the old.
  @Test func oneThatIsGoneDoesNotStartAsANewOne() async throws {
    let (demo, model) = try await page()
    await demo.daemon.turn { $0.copyToTry = FakeDaemon() }
    await demo.daemon.endTryOut(
      TryStatus(state: .stopped, id: "copy7", limitMicro: 1_000_000, model: true))
    await model.read()
    // Another device has deleted it meanwhile.
    await demo.daemon.endTryOut()
    await model.startTryOut("copy7")
    #expect(model.problem == UpdateModel.isGone)
    #expect(await demo.daemon.tryStatus.state == .none)
    #expect(model.tryOut(nil)?.step == .make)
  }

  @Test func anOlderMacHasNoCardForIt() async throws {
    let (demo, model) = try await page()
    await model.read()
    #expect(model.tryOut(nil) != nil)
    await demo.daemon.turn {
      $0.refusals["/try"] = ErrorBody(code: .notFound, message: "", retryable: false)
    }
    await model.read()
    #expect(model.tryOut(nil) == nil && model.problem == nil)
  }

  /// The bots can be made to ask, to see how that looks. Nothing goes to the real Mac from there.
  @Test func whatABotAsksForIsShownAndNobodyCanSignIt() async throws {
    let (demo, _) = try await page()
    await demo.daemon.tries(on: FakeDaemon())
    try await demo.client.openTryOut()
    let tryOut = try #require(demo.client.tryOut)
    let card = Samples().card(Samples().floorApproval())
    let sheet = SigningModel(
      SigningItem(request: .decision(try verify(card), .once), card: card), workspace: tryOut
    ) {}
    await sheet.load()
    sheet.end(of: sheet.reading, isVisible: true)
    #expect(sheet.wasReadToTheEnd && sheet.isTryOut && !sheet.canSign)
    await sheet.sign()
    #expect(await !demo.daemon.seen.contains { $0.path.hasSuffix("/decision") })
  }

  /// A try-out has no vault, so its composer offers no lock.
  @Test func nothingSecretIsTypedInATryOut() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.tries(on: FakeDaemon())
    try await demo.client.openTryOut()
    let tryOut = try #require(demo.client.tryOut)
    #expect(!ComposerState.of("thr_1", in: tryOut).takesSecrets)
    #expect(ComposerState.of("thr_1", in: workspace).takesSecrets)
  }

  @Test func whatBelongsToTheRealBotsHasNoPageInATryOut() {
    let real: [XinuFeatures.Place] = [
      .update, .mac, .connection, .device, .rooms, .setUp, .kept, .leftOver, .folder, .waiting,
      .export, .fromPhone, .nearMe, .vault, .vaultItem("itm_1"), .vaultAdd,
    ]
    #expect(real.allSatisfy { $0.isRealOnly })
    let there: [XinuFeatures.Place] = [
      .thread("thr_1"), .bot("poppy"), .inbox, .today, .heldBack, .activity, .you, .memory(nil),
      .limits, .people("personal"), .ways("personal"),
    ]
    #expect(there.allSatisfy { !$0.isRealOnly })
    let surface = { (id: String) in XinuFeatures.Place.surface(SurfaceRoute(surface: id)).isRealOnly
    }
    #expect([UpdateSurface.id, ConnectionsSurface.id, PutBackSurface.id].allSatisfy(surface))
    #expect([ComputersSurface.id, ImportSurface.id].allSatisfy(surface))
    #expect(!surface("another"))
  }
}

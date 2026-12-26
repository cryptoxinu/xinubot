import Foundation
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuSync
import XinuVerify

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
          state: state, limitMicro: 2_000_000, endsAt: 1_798_100_000_000, model: model,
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

    let silent = try look(.on, model: false)
    #expect(silent.step == .open && silent.canDelete && silent.limit == nil)
    #expect(silent.lines.first?.contains("It goes by itself on") == true)
    #expect(silent.lines.last?.contains("do not answer") == true)
    #expect(try look(.on, model: true, spent: 120_000).lines.last?.contains("have used") == true)

    let stopped = try look(.stopped, fault: .fell)
    #expect(stopped.step == .startAgain && stopped.canDelete && stopped.warns)
    #expect(stopped.lines.first?.contains("stopped by itself") == true)

    // Opening it once more would only end the same way.
    let late = try look(.on, end: .cameLater)
    #expect(late.step == nil && late.canDelete && late.warns)
    #expect(TryOutLook.now(TryStatus(state: .unknown("later"), limitMicro: 0), end: nil) == nil)
  }

  @Test func eachFaultHasItsOwnWordsAndSaysThatTheBotsAreFine() throws {
    let faults: [TryFault] = [.noRoom, .purgeRunning, .notUp, .fell, .failed]
    let words = try faults.map { try look(.none, fault: $0) }
    #expect(words.allSatisfy { $0.warns && $0.step == .make })
    #expect(Set(words.compactMap(\.lines.first)).count == faults.count)
    #expect(words.suffix(3).allSatisfy { $0.lines.first?.contains("Your bots are fine") == true })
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
    await model.deleteTryOut()
    try await eventually("it closed") { demo.client.tryOut == nil }
    #expect(demo.client.tryOutEnd == .gone)
    #expect(model.tryOut(demo.client.tryOutEnd)?.lines.first == "The try-out is over.")
  }

  /// Whether its bots answer was chosen when it was made. Nobody is asked again, so nothing changes by itself.
  @Test func oneThatStartsAgainKeepsWhatWasChosen() async throws {
    let (demo, model) = try await page()
    await demo.daemon.turn { $0.copyToTry = FakeDaemon() }
    await demo.daemon.endTryOut(TryStatus(state: .stopped, limitMicro: 1_000_000, model: false))
    await model.read()
    #expect(model.tryOut(nil)?.step == .startAgain)
    await model.makeTryOut(answering: true)
    #expect(await demo.daemon.tryStatus.model == false)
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

  @Test func whatBelongsToTheRealBotsHasNoPageInATryOut() {
    let real: [Place] = [
      .update, .mac, .connection, .device, .rooms, .setUp, .kept, .leftOver, .folder, .waiting,
    ]
    #expect(real.allSatisfy(\.isRealOnly))
    let there: [Place] = [.thread("thr_1"), .bot("poppy"), .inbox, .you, .memory(nil), .limits]
    #expect(!there.contains(where: \.isRealOnly))
    let surface = { (id: String) in Place.surface(SurfaceRoute(surface: id)).isRealOnly }
    #expect([UpdateSurface.id, ConnectionsSurface.id, PutBackSurface.id].allSatisfy(surface))
    #expect(!surface("another"))
  }
}

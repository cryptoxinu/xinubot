import Foundation
import Synchronization
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// Sheets that no card watches over: a page opened them, and their words came from the Mac or from that page. They let go
/// of them when something is removed, and of a routine when it is another one by now (CHANGES 1362).
@MainActor @Suite struct OwnWordsTests {
  private final class Closed { var value = false }

  /// What the Mac has to be signed. It can be another one a moment later.
  private final class Asked: Sendable {
    let list: Mutex<AutomationsAnswer>
    init(_ sheet: AutomationSheet) { list = Mutex(Asked.answer([sheet])) }
    static func answer(_ sheets: [AutomationSheet]) -> AutomationsAnswer {
      AutomationsAnswer(automations: [], resting: sheets)
    }
    func become(_ sheets: [AutomationSheet]) { list.withLock { $0 = Asked.answer(sheets) } }
  }

  private static let plants = Samples.routineSheet("plants", name: "Water the plants")

  private func request(_ sheet: AutomationSheet = OwnWordsTests.plants) -> SigningRequest {
    .owner(
      .automation(
        OwnerAutomation(
          expiresAt: 0, epoch: 1, deviceId: "", nonce: "", purpose: .enable, items: [sheet.ref])))
  }

  private func open(_ request: SigningRequest) async throws -> (
    demo: Demo, workspace: Workspace, asked: Asked, model: SigningModel, closed: Closed
  ) {
    let (demo, workspace) = try await XinuFeaturesTests.open(.empty)
    let asked = Asked(Self.plants)
    await demo.daemon.turn {
      $0.beside = { method, path, _ in
        guard (method, path) == ("GET", "/automations") else { return nil }
        return try asked.list.withLock { try JSONEncoder().encode($0) }
      }
    }
    let closed = Closed()
    let model = SigningModel(SigningItem(request: request, card: nil), workspace: workspace) {
      closed.value = true
    }
    await model.load()
    return (demo, workspace, asked, model, closed)
  }

  private func remove(from demo: Demo, _ workspace: Workspace) async throws {
    let before = workspace.purges
    let purge = PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: ["thr_gone"], seqs: [],
      proof: Proof(keyId: "key", sig: "sig"))
    await demo.daemon.append(.purgeApplied(purge), in: nil)
    try await eventually("the device heard of it") { workspace.purges > before }
  }

  private func why(_ model: SigningModel) -> String? {
    if case .refused(let why) = model.content { why } else { nil }
  }
  private func words(_ model: SigningModel) -> [String]? {
    if case .owner(_, _, let words, _) = model.content { words } else { nil }
  }
  private func signed(_ demo: Demo) async -> Int {
    await demo.daemon.seen.count { $0.method == "POST" && $0.path.contains("automations") }
  }

  // MARK: Removals

  private static let requests: [SigningRequest] = [
    .owner(Samples.rules),
    .purge(
      OwnerPurge(expiresAt: 0, epoch: 0, deviceId: "", nonce: "", refs: ["thr_gone"]),
      of: "The garden club"),
    .limits([
      OwnerLimit(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", limit: "day", ceilingMicro: 1_000_000)
    ]),
  ]

  @Test(arguments: 0..<4) func aRemovalTakesTheWords(index: Int) async throws {
    let one = index < Self.requests.count ? Self.requests[index] : request()
    let (demo, workspace, _, model, closed) = try await open(one)
    #expect(why(model) == nil)
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    let around = model.around
    try await remove(from: demo, workspace)
    #expect(model.around != around, "the open sheet looks again by this")
    await model.lookAgain()
    #expect(why(model) == SigningModel.removed)
    #expect(!model.canSign && model.newBot == nil && model.botPicture == nil && model.before == [:])
    #expect(!closed.value, "the owner reads why")
    model.dismiss()
    #expect(closed.value)
  }

  /// The log no longer goes back far enough. Until the snapshot is in, nobody knows what was removed.
  @Test func inDoubtTheWordsAreHeldBack() async throws {
    let (demo, workspace, _, model, _) = try await open(request())
    model.end(of: model.reading, isVisible: true)
    let before = words(model)
    await demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("the link is gone") { !workspace.link.isLive }
    await demo.daemon.turn {
      $0.append(.systemResumed(PausedOrResumed(by: "dev_2")), in: nil)
      $0.oldest = $0.log.last!.seq + 1
      $0.refusals["/snapshot"] = ErrorBody(code: .timeout, message: "", retryable: true)
      $0.unreachable = nil
    }
    try await eventually("in doubt") { workspace.isUnsure }
    guard case .loading = model.content else {
      Issue.record("the words are still there")
      return
    }
    #expect(!model.canSign)
    await demo.daemon.turn { $0.refusals["/snapshot"] = nil }
    try await eventually("known") { !workspace.isUnsure }
    await model.lookAgain()
    #expect(before?.isEmpty == false && words(model) == before, "nothing was removed")
  }

  // MARK: The routine

  @Test(arguments: [true, false]) func aRoutineThatIsAnotherOneIsNotSigned(isGone: Bool)
    async throws
  {
    let (_, _, asked, model, _) = try await open(request())
    let next = Samples.routineSheet("plants", name: "Water the plants", version: 2, digest: "c")
    asked.become(isGone ? [] : [next])
    await model.lookAgain()
    #expect(why(model) == SigningModel.changedRoutine && !model.canSign)
  }

  /// The same version, and another works for it now.
  @Test func otherWordsForTheSameVersionAreReadAgain() async throws {
    let (_, _, asked, model, _) = try await open(request())
    model.end(of: model.reading, isVisible: true)
    var same = Self.plants
    same.text += "Asks: Near on this Mac\n"
    asked.become([same])
    await model.lookAgain()
    #expect(words(model)?.last == "Asks: Near on this Mac")
    #expect(!model.canSign, "that line was not read yet")
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
  }

  @Test func afterTheFaceItIsLookedAtOnceMore() async throws {
    let (demo, _, asked, model, closed) = try await open(request())
    model.end(of: model.reading, isVisible: true)
    asked.become([])
    await model.sign()
    #expect(await signed(demo) == 0 && !closed.value && !model.isDone)
    await model.lookAgain()
    #expect(why(model) == SigningModel.changedRoutine)
  }

  @Test func oneThatStaysTheSameIsSigned() async throws {
    let (_, _, _, model, closed) = try await open(request())
    await model.lookAgain()
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil && model.isDone && closed.value)
  }
}

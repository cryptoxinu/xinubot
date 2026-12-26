import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync
import XinuVerify

/// What the bots may do alone, as the daemon says it now, and the two things that need no signature: less, and Stop.
@MainActor @Observable
final class MandatesModel {
  private(set) var mandates: [MandateView] = []
  /// Sheets that wait for a signature. One that does not hold what it says is not among them.
  private(set) var waiting: [VerifiedOffer] = []
  private(set) var isLoaded = false
  private(set) var problem: String?
  /// What is on its way now.
  private(set) var busy: MandateId?

  @ObservationIgnored private let host: any StageHost

  init(host: any StageHost) { self.host = host }

  var working: [MandateView] { mandates.filter { $0.state == .inForce || $0.state == .suspended } }
  var over: [MandateView] { mandates.filter { $0.state == .stopped || $0.state == .ended } }

  func load() async {
    do {
      let answer = try JSONDecoder().decode(
        MandatesAnswer.self, from: await host.read("/mandates"))
      mandates = answer.mandates
      waiting = answer.waiting.compactMap { try? verify($0) }
      problem = nil
      isLoaded = true
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  func stop(_ mandate: MandateView) async {
    await change(mandate, "POST /mandates/\(mandate.mandateId)/stop", [:])
  }

  func remove(_ term: MandateTermView, from mandate: MandateView) async {
    await change(
      mandate, "POST /mandates/\(mandate.mandateId)/shrink",
      [
        "baseRevision": .integer(Int64(mandate.revision)),
        "remove": .array([.string(term.grant.grantId)]),
      ])
  }

  private func change(_ mandate: MandateView, _ route: String, _ body: JSONObject) async {
    guard busy == nil else { return }
    busy = mandate.mandateId
    defer { busy = nil }
    var failed: String?
    do { _ = try await host.now(Mutation(kind: .other, route: route, body: body)) } catch {
      failed = Words.problem(error)
    }
    // Also after a refusal: somebody else may have changed it.
    await load()
    if let failed { problem = failed }
  }
}

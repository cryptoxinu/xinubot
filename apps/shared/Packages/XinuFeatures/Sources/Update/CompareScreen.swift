import Look
import Observation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// Something new for a bot where the owner had changed the same. Theirs stays until they say otherwise here.
enum OfferSurface: Surface {
  static let id = "update_offer"

  static func open(_ bot: GrowthWords.Bot) -> ActionEffect {
    .open(surface: id, ["title": bot.title, "offers": bot.offers.joined(separator: ",")])
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    let offers = parameters["offers"]?.split(separator: ",").map(String.init) ?? []
    return CompareScreen(
      title: parameters["title"] ?? "", model: OfferModel(offers: offers, stage: context.stage))
  }
}

@MainActor @Observable
final class OfferModel {
  /// What is shown now, and nil while it is read.
  private(set) var offer: ProposalRecord?
  private(set) var problem: String?
  /// None waits any more.
  private(set) var isOver = false
  @ObservationIgnored private var left: [ProposalId]
  @ObservationIgnored private let stage: Stage

  init(offers: [ProposalId], stage: Stage) { (left, self.stage) = (offers, stage) }

  /// Shows the first that still waits. One that was answered elsewhere, or that a newer one took along, is left out.
  func read() async {
    problem = nil
    do {
      while let first = left.first {
        if let found = try await stage.host.suggestion(first) {
          offer = found
          return
        }
        left.removeFirst()
      }
      (offer, isOver) = (nil, true)
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  func keepMine() async { await answer("reject", orSign: nil) }

  /// The Mac asks for a signature where the change is one that needs it.
  func take() async {
    guard let offer else { return }
    await answer("accept", orSign: .owner(offer.yes))
  }

  private func answer(_ decision: String, orSign request: SigningRequest?) async {
    guard let offer else { return }
    await stage.perform(
      .now(
        Mutation(
          kind: .other, route: "POST /proposals/\(offer.id)/resolve",
          body: ["decision": .string(decision)]), orSign: request), card: nil)
    // While the signing sheet is open it still waits.
    if stage.signing == nil { await read() }
  }

  var isSigning: Bool { stage.signing != nil }
}

struct CompareScreen: View {
  let title: String
  @State var model: OfferModel
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    SidePage("Compare", id: "update_offer", isSheet: true) {
      VStack(alignment: .leading, spacing: Space.l) {
        VStack(alignment: .leading, spacing: Space.xs) {
          Text(verbatim: title).titleLetters().foregroundStyle(Tint.ink)
            .accessibilityAddTraits(.isHeader)
          Text(
            "A minus stands before your words, a plus before the new ones. All else that you changed stays."
          )
          .font(Letters.second).foregroundStyle(Tint.text2)
        }
        if let problem = model.problem {
          Text(verbatim: problem).font(Letters.message).foregroundStyle(Tint.danger)
            .accessibilityIdentifier("update_offer.problem")
        } else if let offer = model.offer {
          ProposalText(offer.diff)
        } else {
          ProgressView().frame(maxWidth: .infinity)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Space.page).padding(.top, Space.l)
    } buttons: {
      if model.offer != nil {
        Pill("Take the new one", size: .large, id: "update_offer.take") {
          Task { await model.take() }
        }
        Pill("Keep mine", .pale, size: .large, id: "update_offer.keep") {
          Task { await model.keepMine() }
        }
      }
    }
    .task { await model.read() }
    .onChange(of: model.isSigning) { _, isSigning in
      if !isSigning { Task { await model.read() } }
    }
    .onChange(of: model.isOver) { _, isOver in if isOver { dismiss() } }
  }
}

import Foundation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync
import XinuVerify

/// Signs what the owner has just ordered in the open app and the Mac still wants a signature for (R-703). It is tried
/// once for each card. Whatever goes wrong, the card is there as always, with its button.
@MainActor
final class OrderedSigner {
  private let workspace: Workspace
  private let stage: Stage
  private var work: Task<Void, Never>?
  /// The app is in front and open. It is looked at anew before each step.
  var isOpen: () -> Bool = { false }

  /// The Mac may have to freeze a message first.
  static let patience = Duration.seconds(20)

  init(_ workspace: Workspace, stage: Stage) { (self.workspace, self.stage) = (workspace, stage) }

  /// One after the other. A question for the face takes the app out of front for a moment, which must not end the work.
  func take(_ cards: [CardRecord]) {
    guard !cards.isEmpty else { return }
    let before = work
    work = Task { [weak self] in
      await before?.value
      for card in cards { await self?.sign(card) }
    }
  }

  func settled() async { await work?.value }

  /// Share the signing queue with ordinary cards. A missed answer or a cancelled look leaves
  /// the normal draft for the owner. Neither a timer nor a background task tries again.
  func takeTexts() {
    guard let orders = workspace.textOrders, workspace.link.isLive else { return }
    let before = work
    work = Task { [weak self] in
      await before?.value
      guard let self, self.workspace.link.isLive else { return }
      do {
        try await self.workspace.refreshTextOrders()
      } catch {
        // The conversation and lock page both offer Check again on a failed read.
        if !orders.couldNotRead && !(error is CancellationError) {
          self.stage.problem = Words.problem(error)
        }
        return
      }
      for card in orders.cards where card.ordered && card.state == .pending && card.renewal != true
      {
        guard self.isOpen() else { return }
        guard let terms = TextWorkTerms(card.order),
          StrangeAddress.all(in: terms.destinations.flatMap(\.participants).joined(separator: "\n"))
            .isEmpty
        else { continue }
        do {
          try await self.workspace.signTextOrder(card) { self.isOpen() }
        } catch {
          // A reserved order already has a recovery button in its conversation.
          if !orders.interrupted.contains(card.order.orderId) {
            self.stage.problem = Words.problem(error)
          }
        }
      }
    }
  }

  private func sign(_ card: CardRecord) async {
    guard isOpen(), let request = request(card),
      (try? await workspace.store.beginSigning(ordered: card.id)) == true
    else { return }
    let model = SigningModel(SigningItem(request: request, card: card), workspace: workspace) {}
    let running = Task { await model.run() }
    defer { running.cancel() }
    let end = ContinuousClock.now + Self.patience
    while model.orderedIsReady == nil, ContinuousClock.now < end, isOpen() {
      try? await Task.sleep(for: .milliseconds(20))
    }
    // The face may be asked for here. Only a closed app ends it then, and not one that lies under that question.
    _ = await model.signOrdered { [workspace] in workspace.signsOrdered }
  }

  /// What the button of the card would sign, and nothing for a card that has none.
  private func request(_ card: CardRecord) -> SigningRequest? {
    let status = CardStatus(
      state: card.state, link: workspace.link, canApprove: workspace.canApprove,
      now: workspace.now())
    return stage.catalog.actions(card, status).lazy.compactMap { action -> SigningRequest? in
      guard case .sign(let request) = action.effect else { return nil }
      switch request {
      case .decision, .draft: return request
      default: return nil
      }
    }.first
  }
}

struct SignsOrdered: ViewModifier {
  let workspace: Workspace
  let stage: Stage
  @State private var signer: OrderedSigner
  @State private var isFront = false
  @Environment(\.scenePhase) private var scenePhase

  init(workspace: Workspace, stage: Stage) {
    (self.workspace, self.stage) = (workspace, stage)
    _signer = State(initialValue: OrderedSigner(workspace, stage: stage))
  }

  func body(content: Content) -> some View {
    content.onFront { isFront = $0 }
      .task(id: [isReady, canReadTexts]) {
        let isReady = isReady
        signer.isOpen = { [workspace] in isReady && workspace.signsOrdered }
        if canReadTexts { signer.takeTexts() }
        guard isReady else { return }
        for await cards in workspace.store.observeOrdered() { signer.take(cards) }
      }
      .onChange(of: workspace.textOrders?.changes) { if canReadTexts { signer.takeTexts() } }
      .onChange(of: workspace.textOrders == nil ? 0 : workspace.news.textOrders) {
        if canReadTexts { signer.takeTexts() }
      }
  }

  private var canReadTexts: Bool {
    workspace.textOrders != nil && isFront && scenePhase == .active && stage.signing == nil
      && workspace.isAttended && workspace.link.isLive
  }

  /// Not under a sheet that the owner is reading: that one is signed by them or put away.
  private var isReady: Bool {
    isFront && scenePhase == .active && stage.signing == nil && workspace.signsOrdered
  }
}

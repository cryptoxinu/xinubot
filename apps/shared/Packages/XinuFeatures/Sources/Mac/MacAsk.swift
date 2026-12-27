import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// What a key asked for. The window asks about it once more before anything happens.
enum MacAsk: Equatable {
  case notNow(CardRecord)
  case pause
}

extension Stage {
  /// "Not now" of a card, where the card has it and no answer to it is on its way. Never a yes, and never what would end
  /// something: that has a name of its own on the card.
  func notNow(
    for card: CardRecord, in workspace: Workspace, sent item: OutboxItem? = nil
  ) -> CardAction? {
    let status = CardStatus(
      state: card.state, outbox: item?.state, held: item?.held?.id, link: workspace.link,
      refusal: item?.lastError, canApprove: workspace.canApprove, noOK: workspace.whyNoOK(card),
      now: workspace.now())
    guard card.state == .open, !status.isWaiting, !busy.contains(card.id) else { return nil }
    return catalog.actions(card, status).first { $0.putsAway && $0.isNotNow && $0.isUnsigned }
  }
}

extension CardAction {
  /// It says nothing that a signature would have to say.
  var isUnsigned: Bool {
    switch effect {
    case .sign, .now: false
    default: true
    }
  }
}

/// The two questions after a key. Return says yes and Escape says no, as in every alert.
struct MacAsks: ViewModifier {
  @Bindable var desk: Desk
  let stage: Stage
  let workspace: Workspace

  func body(content: Content) -> some View {
    content
      .alert("Not now?", isPresented: isAsking(aboutCard: true), presenting: card) { card in
        Button("Not now") { putOff(card) }.keyboardShortcut(.defaultAction)
        Button("Cancel", role: .cancel) {}
      } message: { card in
        Text(verbatim: NeedWords.whole(card))
      }
      .alert("Pause everything?", isPresented: isAsking(aboutCard: false)) {
        Button("Pause") { pause() }.keyboardShortcut(.defaultAction)
        Button("Cancel", role: .cancel) {}
      } message: {
        Text("Your bots do nothing until you let them work again.")
      }
  }

  private var card: CardRecord? { if case .notNow(let card)? = desk.asks { card } else { nil } }

  private func isAsking(aboutCard: Bool) -> Binding<Bool> {
    Binding(
      get: { desk.asks != nil && (card != nil) == aboutCard },
      set: { if !$0 { desk.asks = nil } })
  }

  private func putOff(_ card: CardRecord) {
    guard let action = stage.notNow(for: card, in: workspace) else { return }
    desk.putOff.insert(card.id)
    Task { await stage.perform(action.effect, card: card) }
  }

  /// It is never kept for later: a pause that comes an hour late would be a surprise.
  private func pause() {
    Task { [stage, workspace] in
      do { try await workspace.pause() } catch { stage.problem = Words.problem(error) }
    }
  }
}

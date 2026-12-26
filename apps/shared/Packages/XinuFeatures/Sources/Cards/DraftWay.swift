import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// How a draft that waits leaves, in one line above its buttons. It is read from the buttons that the card has, so it
/// holds with sending and without.
struct DraftWay: View {
  let model: DraftModule.Model
  let context: CardContext

  /// The buttons by which a message can leave.
  enum Way: Equatable { case send, messages, copy, nowhere }

  static func way(_ draft: DraftCard, _ status: CardStatus, _ actions: [CardAction]) -> Way? {
    guard AfterSend(draft, status) == nil, [.open, .prepared].contains(status.draft ?? draft.state)
    else { return nil }
    let ids = Set(actions.map(\.id))
    return ids.contains("send")
      ? .send : ids.contains("handoff") ? .messages : ids.contains("copy_text") ? .copy : .nowhere
  }

  static func words(_ way: Way, _ draft: DraftCard) -> LocalizedStringResource? {
    switch way {
    // With a permission of the owner it may go without the tap, and a line of its own says that.
    case .send where draft.grantMaySend: nil
    case .send: "Not sent. It goes only when you tap Send and sign."
    case .messages: "Not sent. You send it yourself, in Messages."
    case .copy: "Not sent. Copy it and send it yourself."
    case .nowhere: "Not sent. This version cannot send it. Copy it and send it yourself."
    }
  }

  var body: some View {
    let draft = model.draft
    let actions = context.stage.catalog.actions(model.card, context.status)
    if let way = Self.way(draft, context.status, actions), let words = Self.words(way, draft) {
      VStack(alignment: .leading, spacing: Space.xs) {
        NoteLine(symbol: "paperplane", text: Text(words)).accessibilityIdentifier("draft.way")
        if way == .nowhere, !draft.text.isEmpty {
          QuietAction(.copy, words: "Copy text", id: "draft.copy") {
            Compat.copy(DraftByHand.words(draft))
          }
        }
      }
    }
  }
}

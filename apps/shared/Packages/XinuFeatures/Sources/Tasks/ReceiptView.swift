import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// Under the short answer that says what a bot learnt: the quiet line with its Undo, and what is still open (R-371).
struct ReceiptView: View {
  let receipt: ReceiptBlock
  let bot: BotFace
  let stage: Stage

  var body: some View {
    VStack(alignment: .leading, spacing: Space.tight) {
      ForEach(Array(receipt.lines.enumerated()), id: \.offset) { _, line in
        FootLine(Text(MarkedText.attributed(line.text))) {
          if let title = title(line) {
            FootButton(title, id: "receipt.\(line.action.rawValue)") { act(line) }
          }
        }
        .padding(.horizontal, Space.l)
      }
      if let words = TaskWords.receipt(receipt) {
        QuietLine(
          line: MessageLine(words, undo: TaskWords.act(receipt, bot: bot.slug)), isOwners: false,
          stage: stage, act: act)
      }
    }
    // The name of the message would reach every line in it otherwise. So this part has none of its own, and its lines do.
    .accessibilityElement(children: .contain)
  }

  private var act: QuietLine.Act {
    switch receipt.change {
    case .offered: .use
    case .keptOwn: .apply
    default: .undo
    }
  }

  /// Nil for what this version cannot open.
  private func title(_ line: ReceiptLine) -> LocalizedStringKey? {
    switch line.action {
    case .say where line.say != nil: "Say it"
    case .openList: "Show"
    case .openVault where stage.catalog.hasSurface(Self.vault): "Show"
    default: nil
    }
  }
  private static let vault = "vault"

  private func act(_ line: ReceiptLine) {
    switch line.action {
    case .say: stage.wish = Wish(bot: bot.slug, words: line.say ?? "")
    case .openVault: open(.open(surface: Self.vault, [:]))
    default: open(CanDoSurface.open(bot))
    }
  }
  private func open(_ effect: ActionEffect) { Task { await stage.perform(effect, card: nil) } }
}

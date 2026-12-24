import SwiftUI
import XinuCards
import XinuProtocol

/// Under the short answer that says what a bot learnt: the quiet line with its Undo, and what is still open (R-371).
struct ReceiptView: View {
  let receipt: ReceiptBlock
  let bot: BotFace
  let stage: Stage

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      ForEach(Array(receipt.lines.enumerated()), id: \.offset) { _, line in
        HStack(alignment: .firstTextBaseline, spacing: Space.s) {
          Text(MarkedText.attributed(line.text)).font(Letters.text)
            .frame(maxWidth: .infinity, alignment: .leading)
          if let title = title(line) {
            QuietButton(title, .line, id: "receipt.\(line.action.rawValue)") { act(line) }
          }
        }
      }
      if let words = TaskWords.receipt(receipt) {
        QuietLine(
          line: MessageLine(words, undo: TaskWords.undo(receipt, bot: bot.slug)), stage: stage,
          alignment: .leading)
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("receipt")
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

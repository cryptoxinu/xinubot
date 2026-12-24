import SwiftUI
import XinuCards

/// "Noted", "Trip search changed · Undo": what came of a message, small and without a card of its own (R-388).
struct QuietLine: View {
  let line: MessageLine
  let stage: Stage

  var body: some View {
    HStack(spacing: Space.xs) {
      if let route = line.opens {
        Button {
          act(.open(surface: route.surface, route.parameters))
        } label: {
          words.frame(minHeight: Size.touch).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("line.open")
      } else {
        words
      }
      if let undo = line.undo {
        QuietButton("Undo", .line, id: "line.undo") { act(.queue(undo)) }
      }
    }
    .font(Letters.note).foregroundStyle(Tint.quiet)
    .frame(maxWidth: .infinity)
  }

  private var words: some View { Text(MarkedText.attributed(line.words)) }

  private func act(_ effect: ActionEffect) { Task { await stage.perform(effect, card: nil) } }
}

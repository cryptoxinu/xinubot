import Look
import SwiftUI
import XinuCards

/// "Noted", "Trip search changed · Undo": what came of a message, small and without a card of its own (R-388).
struct QuietLine: View {
  let line: MessageLine
  /// Below a bubble on the right.
  let isOwners: Bool
  let stage: Stage

  var body: some View {
    HStack(spacing: Space.s) {
      if let route = line.opens {
        Button {
          act(.open(surface: route.surface, route.parameters))
        } label: {
          words.frame(minHeight: Size.touch).contentShape(.rect)
        }
        .buttonStyle(RowStyle())
        .padding(.vertical, -Space.card)
        .accessibilityIdentifier("line.open")
      } else {
        words
      }
      if let undo = line.undo {
        WordButton(.ink, id: "line.undo") {
          act(.queue(undo))
        } words: {
          Text("Undo").font(Letters.small.medium)
        }
      }
    }
    .font(Letters.small).foregroundStyle(Tint.text2)
    .padding(.horizontal, Space.l)
    .frame(maxWidth: .infinity, alignment: isOwners ? .trailing : .leading)
  }

  private var words: some View { Text(MarkedText.attributed(line.words)) }

  private func act(_ effect: ActionEffect) { Task { await stage.perform(effect, card: nil) } }
}

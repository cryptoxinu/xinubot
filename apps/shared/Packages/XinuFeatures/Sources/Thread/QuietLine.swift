import SwiftUI
import XinuCards
import XinuStore

/// "Noted", "Trip search changed · Undo": what came of a message, small and without a card of its own (R-388).
struct QuietLine: View {
  let line: MessageLine
  let stage: Stage
  var alignment = Alignment.center
  @State private var isUndone = false

  var body: some View {
    HStack(spacing: Space.xs) {
      if isUndone {
        Text("Undone").accessibilityIdentifier("line.undone")
      } else {
        if let route = line.opens {
          Button {
            act(.open(surface: route.surface, route.parameters))
          } label: {
            words.frame(minHeight: Size.touch).contentShape(.rect)
          }
          .buttonStyle(.plain)
          .accessibilityIdentifier("line.open")
        } else if !line.words.isEmpty {
          words
        }
        if let undo = line.undo {
          QuietButton("Undo", .line, id: "line.undo") { take(back: undo) }
        }
      }
    }
    .font(Letters.note).foregroundStyle(Tint.quiet)
    .frame(maxWidth: .infinity, alignment: alignment)
  }

  private var words: some View { Text(MarkedText.attributed(line.words)) }

  private func act(_ effect: ActionEffect) { Task { await stage.perform(effect, card: nil) } }

  /// At once where the Mac can answer, so that a no is seen. Without a connection it waits like everything else.
  private func take(back undo: Mutation) {
    Task {
      do {
        if stage.host.link.isLive {
          _ = try await stage.host.now(undo)
        } else {
          try await stage.host.queue(undo)
        }
        isUndone = true
      } catch { stage.problem = Words.problem(error) }
    }
  }
}

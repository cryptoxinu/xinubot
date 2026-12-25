import Look
import SwiftUI
import XinuCards
import XinuStore

/// "Noted", "Trip search changed · Undo": what came of a message, small and without a card of its own (R-388).
struct QuietLine: View {
  let line: MessageLine
  /// Below a bubble on the right.
  let isOwners: Bool
  let stage: Stage
  @State private var isUndone = false

  var body: some View {
    HStack(spacing: Space.s) {
      if isUndone {
        Text("Undone").accessibilityIdentifier("line.undone")
      } else {
        if let route = line.opens {
          Button {
            perform(.open(surface: route.surface, route.parameters))
          } label: {
            words.frame(minHeight: Size.touch).contentShape(.rect)
          }
          .buttonStyle(RowStyle())
          .padding(.vertical, -Space.card)
          .accessibilityIdentifier("line.open")
        } else if !line.words.isEmpty {
          words
        }
        if let change = line.undo {
          FootButton("Undo", id: "line.undo") { send(change) }
        }
      }
    }
    .font(Letters.small).foregroundStyle(Tint.text2)
    .padding(.horizontal, Space.l)
    .frame(maxWidth: .infinity, alignment: isOwners ? .trailing : .leading)
  }

  private var words: some View { Text(MarkedText.attributed(line.words)) }

  private func perform(_ effect: ActionEffect) { Task { await stage.perform(effect, card: nil) } }

  /// At once where the Mac can answer, so that a no is seen. Without a connection it waits like everything else.
  private func send(_ change: Mutation) {
    Task {
      do {
        if stage.host.link.isLive {
          _ = try await stage.host.now(change)
        } else {
          try await stage.host.queue(change)
        }
        isUndone = true
      } catch { stage.problem = Words.problem(error) }
    }
  }
}

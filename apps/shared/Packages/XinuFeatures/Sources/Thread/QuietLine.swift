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
  var act = Act.undo
  @State private var isDone = false

  /// What the tap does, and what stands there afterwards.
  enum Act: String {
    case undo, use, apply

    var title: LocalizedStringKey {
      switch self {
      case .undo: "Undo"
      case .use: "Use this one"
      case .apply: "Apply there too"
      }
    }
    var done: LocalizedStringKey { self == .undo ? "Undone" : "Done" }
    /// What a test looks for once it is done.
    var doneId: String {
      switch self {
      case .undo: "line.undone"
      case .use: "line.used"
      case .apply: "line.applied"
      }
    }
  }

  var body: some View {
    HStack(spacing: Space.s) {
      if isDone {
        Text(act.done).accessibilityIdentifier(act.doneId)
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
          FootButton(act.title, id: "line.\(act.rawValue)") { send(change) }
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
        isDone = true
      } catch { stage.problem = Words.problem(error) }
    }
  }
}

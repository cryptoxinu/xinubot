import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

/// "Noted", "Trip search changed · Undo": what came of a message, small and without a card of its own (R-388).
struct QuietLine: View {
  let line: MessageLine
  /// Below a bubble on the right.
  let isOwners: Bool
  let stage: Stage
  var act = Act.undo
  @State private var tap = QuietTap()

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
      switch tap.phase {
      case .done: Text(act.done).accessibilityIdentifier(act.doneId)
      case .waits: Text("Waits for your Mac").accessibilityIdentifier("line.waits")
      case .ready:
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
          FootButton(act.title, id: "line.\(act.rawValue)") {
            Task { await tap.send(change, on: stage) }
          }
        }
      }
    }
    .font(Letters.small).foregroundStyle(Tint.text2)
    .padding(.horizontal, Space.l)
    .frame(maxWidth: .infinity, alignment: isOwners ? .trailing : .leading)
    .task { if let change = line.undo { await tap.look(for: change, on: stage) } }
  }

  private var words: some View { Text(MarkedText.attributed(line.words)) }

  private func perform(_ effect: ActionEffect) { Task { await stage.perform(effect, card: nil) } }
}

/// What became of the tap under a line. It is done when the Mac took it, and not before.
@MainActor @Observable
final class QuietTap {
  enum Phase { case ready, waits, done }
  private(set) var phase = Phase.ready
  @ObservationIgnored private var isBusy = false

  /// At once where the Mac can answer, so that a no is seen. Without a connection it waits like everything else.
  func send(_ change: Mutation, on stage: Stage) async {
    guard !isBusy, phase == .ready else { return }
    isBusy = true
    defer { isBusy = false }
    do {
      if stage.host.link.isLive {
        _ = try await stage.host.now(change)
        phase = .done
      } else {
        try await stage.host.queue(change)
        phase = .waits
        await follow(change, on: stage)
      }
    } catch { stage.problem = Words.problem(error) }
  }

  /// The line comes on the screen again, and an earlier tap may still wait.
  func look(for change: Mutation, on stage: Stage) async {
    if !isBusy { await follow(change, on: stage) }
  }

  private func follow(_ change: Mutation, on stage: Stage) async {
    for await item in stage.host.waiting(change) {
      switch item?.state {
      case .queued, .sending: phase = .waits
      case nil, .accepted, .kept:
        if phase == .waits { phase = .done }
        return
      case .refused, .expired, .held:
        // It lies nowhere else that the owner could see, so the reason is said here and the button is back.
        phase = .ready
        if let item {
          stage.problem = Self.reason(item)
          try? await stage.host.discard(item.id)
        }
        return
      }
    }
  }

  private static func reason(_ item: OutboxItem) -> String {
    switch item.state {
    case .expired: "This waited too long for your Mac. Nothing was done."
    case .held: "This was from before you paired again. Nothing was done."
    default:
      item.lastError.map(Words.refusal) ?? "Your Mac did not take this. Nothing was done."
    }
  }
}

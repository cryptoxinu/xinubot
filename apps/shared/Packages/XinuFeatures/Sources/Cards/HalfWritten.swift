import Observation
import XinuCards
import XinuProtocol

/// Keeps what is half written on a card in the store of this device, the newest last and one write at a time.
@MainActor
final class HalfWritten {
  private let card: CardId
  private let stage: Stage
  private var isRead = false
  private var next: JSONObject??
  private var writing: Task<Void, Never>?

  init(_ context: CardContext) { (card, stage) = (context.card.id, context.stage) }

  /// What was begun here before. Only the first look finds it: from then on what stands on the screen counts.
  func read() async -> JSONObject? {
    guard !isRead else { return nil }
    let kept = await stage.host.halfWritten(on: card)
    isRead = true
    return kept
  }

  /// Nil: nothing is begun. Before the store was read nothing is written, or an empty field would take the words away.
  func keep(_ words: JSONObject?) {
    guard isRead else { return }
    next = .some(words)
    guard writing == nil else { return }
    writing = Task {
      while let words = next {
        next = nil
        await stage.host.keep(halfWritten: words, on: card)
      }
      writing = nil
    }
  }
}

/// The owner's own words for a question. The card in the talk and the one on the full screen have the same.
@MainActor @Observable
final class OwnAnswer {
  var words = "" {
    didSet { if words != oldValue { keep() } }
  }
  @ObservationIgnored private let store: HalfWritten

  static func of(_ context: CardContext) -> OwnAnswer {
    context.stage.one("answer.\(context.card.id)") { OwnAnswer(context) }
  }

  init(_ context: CardContext) { store = HalfWritten(context) }

  func read() async {
    if case .string(let before)? = await store.read()?["text"], words.isEmpty {
      words = before
    } else {
      // Typed while the store was read.
      if !words.isEmpty { keep() }
    }
  }

  private func keep() { store.keep(words.isEmpty ? nil : ["text": .string(words)]) }
}

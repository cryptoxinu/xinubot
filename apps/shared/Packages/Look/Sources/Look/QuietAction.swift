import SwiftUI

/// An act that is only a word, in ink and with a sign beside it, so that it never reads as a caption. The words and
/// their signs stand here and nowhere else.
public struct QuietAction: View {
  public enum Act: CaseIterable, Sendable {
    case keep, undo, putBack, bringBack, reset, add, shuffle, tryNow, searchAgain, copy,
      openComputer
    /// The one word in `danger`, and the one without a sign.
    case stop

    public var words: LocalizedStringResource {
      switch self {
      case .keep: "Keep"
      case .undo: "Undo"
      case .putBack: "Put back"
      case .bringBack: "Bring back"
      case .reset: "Reset"
      case .add: "Add"
      case .shuffle: "Shuffle"
      case .tryNow: "Try now"
      case .searchAgain: "Search again"
      case .copy: "Copy"
      case .openComputer: "Open the computer"
      case .stop: "Stop"
      }
    }

    public var symbol: String? {
      switch self {
      case .keep: "pin"
      case .undo, .putBack, .bringBack, .reset: "arrow.uturn.backward"
      case .add: "plus"
      case .shuffle, .tryNow, .searchAgain: "repeat"
      case .copy: "doc.on.doc"
      case .openComputer: "display"
      case .stop: nil
      }
    }
  }

  private var words: Text
  private let before: String?
  private let leadsOn: Bool
  private let kind: WordKind
  private let id: String
  private let action: () -> Void

  public init(_ act: Act, id: String, action: @escaping () -> Void) {
    words = Text(act.words)
    before = act.symbol
    leadsOn = false
    kind = act == .stop ? .danger : .ink
    self.id = id
    self.action = action
  }

  /// One of them with words of its own: "Add a sign-in".
  public init(
    _ act: Act, words: LocalizedStringResource, id: String, action: @escaping () -> Void
  ) {
    self.init(act, id: id, action: action)
    self.words = Text(words)
  }

  /// One that leads somewhere, named after the place: "All 14 rows", "Sources".
  public init(to place: Text, id: String, action: @escaping () -> Void) {
    words = place
    before = nil
    leadsOn = true
    kind = .ink
    self.id = id
    self.action = action
  }

  public var body: some View {
    WordButton(kind, id: id, action: action) {
      HStack(spacing: Space.xs) {
        if let before { sign(before).font(Letters.wordSymbol) }
        words
        if leadsOn { sign("chevron.right").font(Letters.chevron) }
      }
    }
  }

  private func sign(_ name: String) -> some View {
    Image(systemName: name).accessibilityHidden(true)
  }
}

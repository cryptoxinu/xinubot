import SwiftUI
import XinuProtocol

/// Where the owner was in a talk that they had scrolled up in. An id and two numbers, so that it may outlive the lock.
struct ReadingPlace: Equatable, Sendable {
  /// The first row in view.
  let row: String
  /// Where that row begins. An answer is often longer than the window, and then it begins above it.
  let top: CGFloat
  /// How many rows there were from this one to the end.
  let reach: Int
}

/// Which rows of a talk are in view. No view is drawn from it, so it may change with every frame.
@MainActor final class RowsInView {
  struct Span: Equatable {
    let top: CGFloat
    let bottom: CGFloat
  }

  var spans: [String: Span] = [:]
  /// How far the talk is scrolled, as `ScrollPosition` counts it.
  var offset: CGFloat = 0
  private var telling: Task<Void, Never>?

  /// The place in a talk of these rows.
  func place(in items: [TimelineItem]) -> ReadingPlace? {
    for (index, item) in items.enumerated() {
      if let span = spans[item.id], span.bottom > 0 {
        return ReadingPlace(row: item.id, top: span.top, reach: items.count - index)
      }
    }
    return nil
  }

  /// Tells once the talk has come to rest.
  func settle(_ tell: @escaping @MainActor () -> Void) {
    telling?.cancel()
    telling = Task {
      try? await Task.sleep(for: .milliseconds(150))
      if !Task.isCancelled { tell() }
    }
  }

  /// The rows go away together with the talk, and that is no reading.
  func end() { telling?.cancel() }
}

extension View {
  /// Says where this row lies in the talk, when somebody wants to know.
  func told(as row: String, to rows: RowsInView?) -> some View {
    modifier(ToldRow(row: row, rows: rows))
  }
}

private struct ToldRow: ViewModifier {
  let row: String
  let rows: RowsInView?

  func body(content: Content) -> some View {
    if let rows {
      content
        .onGeometryChange(for: RowsInView.Span.self) { geometry in
          let frame = geometry.frame(in: .scrollView)
          return RowsInView.Span(top: frame.minY, bottom: frame.maxY)
        } action: {
          rows.spans[row] = $0
        }
        .onDisappear { rows.spans[row] = nil }
    } else {
      content
    }
  }
}

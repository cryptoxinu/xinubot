import SwiftUI
import XinuProtocol

extension ScrollPhase {
  /// Page adjustments are immediate. An animated trip has its own destination.
  var holdsRows: Bool { self == .tracking || self == .interacting || self == .animating }
}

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
    /// From the start of the talk, however far it is scrolled.
    var at: CGFloat = 0
  }

  var spans: [String: Span] = [:]
  /// How far the talk is scrolled, as `ScrollPosition` counts it.
  var offset: CGFloat = 0
  /// How far it is scrolled when its last row stands right above the field.
  var endOffset: CGFloat = 0
  private var telling: Task<Void, Never>?
  private var pending: (@MainActor () -> Void)?
  private var leaving: [String: Span] = [:]
  private var before: [String: Span] = [:]
  private var watched: (row: String, tell: @MainActor () -> Void)?

  /// The place in a talk of these rows.
  func place(in items: [TimelineItem]) -> ReadingPlace? {
    for (index, item) in items.enumerated() {
      if let span = spans[item.id] ?? leaving[item.id], span.bottom > 0 {
        return ReadingPlace(row: item.id, top: span.top, reach: items.count - index)
      }
    }
    return nil
  }

  /// The Mac may report the new rows or discard the old ones before reporting the length of the page.
  func beforePage(nearTop: Bool) { before = nearTop ? spans : [:] }

  /// Only a row that survives the insertion can tell how far the page moved it.
  func row(in items: [TimelineItem], room: CGFloat) -> KeptPlace.Row? {
    let layout = before.isEmpty ? spans : before
    defer { before = [:] }
    for item in items {
      if let span = layout[item.id], span.bottom > 0, span.top < room {
        return KeptPlace.Row(id: item.id, at: span.at)
      }
    }
    return nil
  }

  /// Where this row lies now. Nil while it still says where it lay before the last scroll.
  func settled(_ row: String) -> KeptPlace.Row? {
    guard let span = spans[row], abs(span.at - span.top - offset) < 1 else { return nil }
    return KeptPlace.Row(id: row, at: span.at)
  }

  /// Tells each time this row has moved. One row at a time.
  func watch(_ row: String, _ tell: @escaping @MainActor () -> Void) { watched = (row, tell) }

  func unwatch() { watched = nil }

  /// A touch or a jump can interrupt a page before the scroll view reports any movement.
  func changed(to phase: ScrollPhase, place: inout KeptPlace) -> CGFloat? {
    guard phase.holdsRows || phase == .idle else { return nil }
    if phase.holdsRows { unwatch() }
    return place.endCoasting(atRest: phase == .idle, offset: offset)
  }

  func moved(_ row: String, to span: Span) {
    spans[row] = span
    if let watched, watched.row == row { watched.tell() }
  }

  /// A new talk may already be open. An ended pairing, though, has forgotten every talk.
  func remember(_ thread: ThreadId, in desk: Desk, items: [TimelineItem], follows: Bool) {
    guard desk.spot != nil else { return }
    if follows {
      desk.reading[thread] = nil
    } else if let place = place(in: items) {
      desk.reading[thread] = place
    }
  }

  /// Tells once the talk has come to rest.
  func settle(_ tell: @escaping @MainActor () -> Void) {
    telling?.cancel()
    leaving.removeAll()
    pending = tell
    telling = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(150))
      guard !Task.isCancelled, let self else { return }
      // Rows recycled during an ordinary scroll no longer count.
      leaving.removeAll()
      telling = nil
      end()
    }
  }

  /// SwiftUI may remove the rows before it tells the talk that it is going away.
  func remove(_ row: String) {
    if let span = spans.removeValue(forKey: row), pending != nil { leaving[row] = span }
  }

  /// Switching talks can come before the last scroll has settled.
  func end() {
    telling?.cancel()
    telling = nil
    let tell = pending
    pending = nil
    tell?()
    leaving.removeAll()
  }
}

extension CoordinateSpaceProtocol where Self == NamedCoordinateSpace {
  /// All rows of a talk, with what stands above the first one.
  static var talkRows: NamedCoordinateSpace { .named("thread.rows") }
}

extension View {
  /// Says where this row lies in the talk.
  func told(as row: String, to rows: RowsInView) -> some View {
    onGeometryChange(for: RowsInView.Span.self) { geometry in
      let frame = geometry.frame(in: .scrollView)
      return RowsInView.Span(
        top: frame.minY, bottom: frame.maxY, at: geometry.frame(in: .talkRows).minY)
    } action: {
      rows.moved(row, to: $0)
    }
    .onDisappear { rows.remove(row) }
  }
}

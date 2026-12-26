import Look
import SwiftUI
import XinuProtocol

/// A thing that a finger has lifted, and how far from its place it is.
struct Flight: Equatable {
  /// Which one of its block, counted as they stand.
  let thing: Int
  var way = CGSize.zero

  /// A finger rests on a thing before it lifts it, so that the page still scrolls. A pointer pulls it at once.
  static let needsRest = Size.target == Size.touch
  static let rest = 0.25
  static let least: CGFloat = 4
}

extension View {
  /// What can be carried to another place. `land` hears how far it was carried when it is let go.
  func carried(
    _ thing: Int, _ flight: GestureState<Flight?>, land: @escaping (CGSize) -> Void
  ) -> some View { modifier(Carried(thing: thing, flight: flight, land: land)) }

  /// How a thing looks while it is carried: larger shadows are its own matter, this turns it and takes it along.
  func inFlight(_ way: CGSize?) -> some View {
    rotationEffect(.degrees(way == nil ? 0 : KitSize.lifted)).offset(way ?? .zero)
  }
}

private struct Carried: ViewModifier {
  let thing: Int
  let flight: GestureState<Flight?>
  let land: (CGSize) -> Void

  // The way is counted on the screen: in the thing itself it would turn and move along.
  func body(content: Content) -> some View {
    if Flight.needsRest {
      content.gesture(
        LongPressGesture(minimumDuration: Flight.rest)
          .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .global))
          .updating(flight) { value, flight, _ in
            guard case .second(true, let drag) = value else { return }
            flight = Flight(thing: thing, way: drag?.translation ?? .zero)
          }
          .onEnded { value in
            if case .second(true, let drag?) = value { land(drag.translation) }
          })
    } else {
      content.gesture(
        DragGesture(minimumDistance: Flight.least, coordinateSpace: .global)
          .updating(flight) { drag, flight, _ in
            flight = Flight(thing: thing, way: drag.translation)
          }
          .onEnded { land($0.translation) })
    }
  }
}

/// The dashed outline of a place that is empty: one that a lifted thing has left, or a seat that is free.
struct GhostLine<Outline: InsettableShape>: View {
  let outline: Outline
  var dash = KitSize.ghostDash

  var body: some View {
    outline.strokeBorder(
      Tint.faint, style: StrokeStyle(lineWidth: KitSize.ghost, lineCap: .round, dash: dash))
  }
}

/// Under a part that a finger has changed: the way back to how the bot had it.
struct PutBack: View {
  let block: BlockId
  @Environment(KitModel.self) private var model
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    if model.canPutBack(block) {
      QuietAction(.putBack, id: "kit.putBack") {
        withAnimation(Motion.unless(reduceMotion, Motion.settle)) { model.putBack(block) }
      }
      .frame(maxWidth: .infinity, alignment: .trailing)
    }
  }
}

/// What the ones that stand out mean, under a drawing that has no room for it.
struct MeansLine: View {
  let words: String?

  var body: some View {
    if let words {
      HStack(spacing: Space.tight) {
        Circle().fill(KitTone.full).frame(width: KitSize.keyDot, height: KitSize.keyDot)
        Text(verbatim: words).letters(.small).foregroundStyle(Tint.text2).wraps()
      }
      .accessibilityHidden(true)
    }
  }
}

/// As wide as it is offered and as high as `height` says for that width.
struct HighFor: Layout {
  let height: @Sendable (CGFloat) -> CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width.map { $0.isFinite ? max($0, 1) : KitSize.oneColumn }
    return CGSize(width: width ?? KitSize.stripItem, height: height(width ?? KitSize.stripItem))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    for view in subviews { view.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size)) }
  }
}

import SwiftUI

/// Drawn as small as the design has it, and as large as a finger needs.
///
/// Room around a control does not count: a tap there is not a tap on the control. So the room has to be inside of it,
/// in its label, and what stands around the control must not see that room. The label says by its guides where its drawn
/// part ends, and those pass through the button to the layout around it.
extension View {
  /// In the label of a control, or before a gesture: at least as large as a finger needs, with the drawn part in the
  /// middle.
  public func room() -> some View { room(least: Size.target) }

  func room(least: CGFloat) -> some View {
    RoomLayout(least: least) { self }.contentShape(.rect)
  }

  /// Around a control whose label has `room()`: it takes the place of what is drawn, and no more.
  public func asDrawn() -> some View { DrawnLayout { self } }

  /// A button with a style of this package that is drawn smaller than its target.
  public func target() -> some View { target(least: Size.target) }

  func target(least: CGFloat) -> some View { asDrawn().environment(\.targetSide, least) }

  /// For the label of a button that may be drawn smaller than its target.
  @ViewBuilder func roomIfAsked(_ side: CGFloat?) -> some View {
    if let side { room(least: side) } else { contentShape(.rect) }
  }
}

extension EnvironmentValues {
  @Entry var targetSide: CGFloat?
}

extension HorizontalAlignment {
  private enum Leading: AlignmentID {
    static func defaultValue(in context: ViewDimensions) -> CGFloat { 0 }
  }
  private enum Trailing: AlignmentID {
    static func defaultValue(in context: ViewDimensions) -> CGFloat { context.width }
  }
  fileprivate static let drawnLeading = HorizontalAlignment(Leading.self)
  fileprivate static let drawnTrailing = HorizontalAlignment(Trailing.self)
}

extension VerticalAlignment {
  private enum Top: AlignmentID {
    static func defaultValue(in context: ViewDimensions) -> CGFloat { 0 }
  }
  private enum Bottom: AlignmentID {
    static func defaultValue(in context: ViewDimensions) -> CGFloat { context.height }
  }
  fileprivate static let drawnTop = VerticalAlignment(Top.self)
  fileprivate static let drawnBottom = VerticalAlignment(Bottom.self)
}

private struct RoomLayout: Layout {
  let least: CGFloat

  /// Asked for its size with all the room there is, a part that fills its width leaves none on either side.
  private static func missing(_ own: CGFloat, in whole: CGFloat) -> CGFloat {
    own.isFinite && whole.isFinite ? (whole - own) / 2 : 0
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let own = subviews.first?.sizeThatFits(proposal) ?? .zero
    return CGSize(width: max(own.width, least), height: max(own.height, least))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    subviews.first?.place(
      at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center, proposal: proposal)
  }

  func explicitAlignment(
    of guide: HorizontalAlignment, in bounds: CGRect, proposal: ProposedViewSize,
    subviews: Subviews, cache: inout ()
  ) -> CGFloat? {
    guard let own = subviews.first?.dimensions(in: proposal) else { return nil }
    let missing = Self.missing(own.width, in: bounds.width)
    switch guide {
    case .drawnLeading: return missing
    case .drawnTrailing: return missing + own.width
    default: return own[explicit: guide].map { $0 + missing }
    }
  }

  func explicitAlignment(
    of guide: VerticalAlignment, in bounds: CGRect, proposal: ProposedViewSize,
    subviews: Subviews, cache: inout ()
  ) -> CGFloat? {
    guard let own = subviews.first?.dimensions(in: proposal) else { return nil }
    let missing = Self.missing(own.height, in: bounds.height)
    switch guide {
    case .drawnTop: return missing
    case .drawnBottom: return missing + own.height
    default: return own[explicit: guide].map { $0 + missing }
    }
  }
}

private struct DrawnLayout: Layout {
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    subviews.first.map { Self.drawn($0.dimensions(in: proposal)).size } ?? .zero
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    guard let control = subviews.first else { return }
    let drawn = Self.drawn(control.dimensions(in: proposal))
    control.place(
      at: CGPoint(x: bounds.minX - drawn.minX, y: bounds.minY - drawn.minY), proposal: proposal)
  }

  func explicitAlignment(
    of guide: HorizontalAlignment, in bounds: CGRect, proposal: ProposedViewSize,
    subviews: Subviews, cache: inout ()
  ) -> CGFloat? {
    guard let own = subviews.first?.dimensions(in: proposal) else { return nil }
    return own[explicit: guide].map { $0 - Self.drawn(own).minX }
  }

  func explicitAlignment(
    of guide: VerticalAlignment, in bounds: CGRect, proposal: ProposedViewSize,
    subviews: Subviews, cache: inout ()
  ) -> CGFloat? {
    guard let own = subviews.first?.dimensions(in: proposal) else { return nil }
    return own[explicit: guide].map { $0 - Self.drawn(own).minY }
  }

  /// Where the drawn part stands in a control. All of it, where its label has no room.
  private static func drawn(_ own: ViewDimensions) -> CGRect {
    let across = part(own[.drawnLeading], own[.drawnTrailing], of: own.width)
    let down = part(own[.drawnTop], own[.drawnBottom], of: own.height)
    return CGRect(x: across.from, y: down.from, width: across.length, height: down.length)
  }

  /// A stack asks how large a part would be with all the room there is, and there no guide means anything.
  private static func part(_ from: CGFloat, _ to: CGFloat, of own: CGFloat)
    -> (from: CGFloat, length: CGFloat)
  {
    let length = to - from
    guard own.isFinite, length.isFinite else { return (0, own) }
    return (from, max(whole(length), 0))
  }

  /// A difference may be a hair too small, and then what is drawn does not fit in its own size. It goes up to the next
  /// part of a pixel, and what stands on whole pixels stays there: 3,072 parts are whole ones at one, two and three
  /// pixels a point.
  private static func whole(_ length: CGFloat) -> CGFloat {
    (length * 3072 - 0.000_1).rounded(.up) / 3072
  }
}

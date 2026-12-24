import SwiftUI

/// Buttons of one width side by side, or below each other as soon as one of them would have to break its title.
public struct ButtonRow: Layout {
  private let spacing: CGFloat

  public init(spacing: CGFloat = Space.s) { self.spacing = spacing }

  private func columnWidth(_ width: CGFloat, _ count: Int) -> CGFloat {
    (width - spacing * CGFloat(count - 1)) / CGFloat(count)
  }

  private func fits(_ width: CGFloat, _ subviews: Subviews) -> Bool {
    let share = columnWidth(width, subviews.count)
    return subviews.allSatisfy { $0.sizeThatFits(.unspecified).width <= share }
  }

  public func sizeThatFits(
    proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) -> CGSize {
    guard !subviews.isEmpty else { return .zero }
    let widest = subviews.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0
    let width =
      proposal.width ?? widest * CGFloat(subviews.count) + spacing * CGFloat(subviews.count - 1)
    if fits(width, subviews) {
      let share = ProposedViewSize(width: columnWidth(width, subviews.count), height: nil)
      return CGSize(
        width: width, height: subviews.map { $0.sizeThatFits(share).height }.max() ?? 0)
    }
    let heights = subviews.map {
      $0.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
    }
    return CGSize(
      width: width, height: heights.reduce(0, +) + spacing * CGFloat(subviews.count - 1))
  }

  public func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let isRow = fits(bounds.width, subviews)
    let width = isRow ? columnWidth(bounds.width, subviews.count) : bounds.width
    var point = bounds.origin
    for subview in subviews {
      let height =
        isRow
        ? bounds.height
        : subview.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
      subview.place(at: point, proposal: ProposedViewSize(width: width, height: height))
      if isRow { point.x += width + spacing } else { point.y += height + spacing }
    }
  }
}

extension View {
  /// For addresses, names and everything that gets signed: the system never adds a hyphen that is not there.
  public func exactly() -> some View {
    typesettingLanguage(.explicit(Locale.Language(identifier: "zxx")))
  }
}

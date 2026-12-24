import Look
import SwiftUI

/// What a row or a heading says, and what stands at its right. Short words there are never cut and the first part gives
/// way. Together they take at most half of the width, or what the first part leaves free, and break into lines after
/// that: a bot decides how long they are, and never how wide a view is.
struct Beside: Layout {
  var gap: CGFloat
  /// How it stands beside a name of more lines: on its first line, or in the middle of a row.
  var isOnLine = true

  private struct Plan {
    var widths: [CGFloat]
    var sizes: [CGSize]
    var baselines: [CGFloat]
    var width: CGFloat
    var above: CGFloat
    var height: CGFloat
  }

  private func plan(_ proposal: ProposedViewSize, _ subviews: Subviews) -> Plan {
    let ideals = subviews.map { $0.sizeThatFits(.unspecified).width.rounded(.up) }
    let gaps = gap * CGFloat(max(subviews.count - 1, 0))
    let first = ideals.first ?? 0
    var widths = ideals
    if let width = proposal.width, width.isFinite {
      let room = max(width - gaps, 0)
      let rest = Self.shared(
        Array(ideals.dropFirst()), in: max(room / 2, room - first), least: KitSize.besideLeast)
      widths = [max(room - rest.reduce(0, +), 0)] + rest
    } else if proposal.width != nil {
      widths = [.infinity] + ideals.dropFirst()
    }
    let sizes = Swift.zip(subviews, widths).map {
      $0.sizeThatFits(ProposedViewSize(width: $1, height: nil))
    }
    let lines = Swift.zip(subviews, widths).map {
      $0.dimensions(in: ProposedViewSize(width: $1, height: nil))[
        VerticalAlignment.firstTextBaseline]
    }
    let above = lines.max() ?? 0
    let height =
      isOnLine
      ? above + (Swift.zip(sizes, lines).map { $0.height - $1 }.max() ?? 0)
      : sizes.map(\.height).max() ?? 0
    return Plan(
      widths: widths, sizes: sizes, baselines: lines,
      width: sizes.map(\.width).reduce(gaps, +), above: above, height: height)
  }

  /// Each as wide as it wants to be, the widest ones less where there is too little for all.
  static func shared(_ wanted: [CGFloat], in room: CGFloat, least: CGFloat) -> [CGFloat] {
    var widths = wanted
    var (left, count) = (room, wanted.count)
    for place in wanted.indices.sorted(by: { wanted[$0] < wanted[$1] }) {
      widths[place] = min(wanted[place], max(left / CGFloat(count), least))
      left = max(left - widths[place], 0)
      count -= 1
    }
    return widths
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let plan = plan(proposal, subviews)
    return CGSize(width: plan.width, height: plan.height)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let plan = plan(proposal, subviews)
    var x = bounds.minX
    for (place, view) in subviews.enumerated() {
      let size = plan.sizes[place]
      let y = isOnLine ? plan.above - plan.baselines[place] : (plan.height - size.height) / 2
      view.place(
        at: CGPoint(x: x, y: bounds.minY + y),
        proposal: ProposedViewSize(width: plan.widths[place], height: nil))
      x += size.width + gap
    }
  }

  func explicitAlignment(
    of guide: VerticalAlignment, in bounds: CGRect, proposal: ProposedViewSize,
    subviews: Subviews, cache: inout ()
  ) -> CGFloat? {
    guard isOnLine, guide == .firstTextBaseline else { return nil }
    return bounds.minY + plan(proposal, subviews).above
  }
}

/// As wide as it is, up to a limit. What is longer breaks into lines.
struct AtMost: Layout {
  let width: CGFloat

  private func proposed(_ subviews: Subviews) -> ProposedViewSize {
    let own = subviews.first?.sizeThatFits(.unspecified).width.rounded(.up) ?? 0
    return ProposedViewSize(width: min(own, width), height: nil)
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    subviews.first?.sizeThatFits(proposed(subviews)) ?? .zero
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) { subviews.first?.place(at: bounds.origin, proposal: proposed(subviews)) }
}

import Look
import SwiftUI

/// What a row or a heading says, and what stands at its right. Short words there are never cut and the first part gives
/// way. Together they take at most half of the width, or what the first part leaves free, and break into lines after
/// that: a bot decides how long they are, and never how wide a view is.
struct Beside: Layout {
  var gap: CGFloat
  /// How it stands beside a name of more lines: on its first line, or in the middle of a row.
  var isOnLine = true

  struct Plan {
    var widths: [CGFloat]
    var sizes: [CGSize]
    var baselines: [CGFloat]
    var width: CGFloat
    var above: CGFloat
    var height: CGFloat
  }

  /// What one pass found out. A stack asks for the same width many times, and a grid for many widths of the same words.
  struct Cache {
    var plans: [CGFloat?: Plan] = [:]
    var ideals: [CGFloat]?
  }
  func makeCache(subviews: Subviews) -> Cache { Cache() }

  private func plan(_ proposal: ProposedViewSize, _ subviews: Subviews, _ cache: inout Cache)
    -> Plan
  {
    if let known = cache.plans[proposal.width] { return known }
    // One part alone has all of the width, however wide it wants to be.
    let isAlone = subviews.count == 1 && proposal.width?.isFinite == true
    let ideals =
      isAlone
      ? [0] : cache.ideals ?? subviews.map { $0.sizeThatFits(.unspecified).width.rounded(.up) }
    if !isAlone { cache.ideals = ideals }
    let plan = plan(proposal, subviews, ideals)
    cache.plans[proposal.width] = plan
    return plan
  }

  private func plan(_ proposal: ProposedViewSize, _ subviews: Subviews, _ ideals: [CGFloat]) -> Plan
  {
    let gaps = gap * CGFloat(max(subviews.count - 1, 0))
    let first = ideals.first ?? 0
    var widths = ideals
    if let width = proposal.width, width.isFinite {
      let room = max(width - gaps, 0)
      // Inside of a part that is narrow itself there may be less room than the least: then all get the same.
      let least = min(KitSize.besideLeast, room / CGFloat(max(ideals.count, 1)))
      let rest = Self.shared(
        Array(ideals.dropFirst()), in: max(room / 2, room - first), least: least)
      // Words that break into lines are narrower than what they were offered. The first part has what they leave, or the
      // row would be too narrow and stand in the middle of its place.
      let taken = Swift.zip(subviews.dropFirst(), rest).map { part, offered in
        min(
          part.sizeThatFits(ProposedViewSize(width: offered, height: nil)).width.rounded(.up),
          offered)
      }
      widths = [max(room - taken.reduce(0, +), 0)] + rest
    } else if proposal.width != nil {
      widths = [.infinity] + ideals.dropFirst()
    }
    let measured = Swift.zip(subviews, widths).map {
      $0.dimensions(in: ProposedViewSize(width: $1, height: nil))
    }
    let sizes = measured.map { CGSize(width: $0.width, height: $0.height) }
    let lines = measured.map { $0[VerticalAlignment.firstTextBaseline] }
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

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
    let plan = plan(proposal, subviews, &cache)
    return CGSize(width: plan.width, height: plan.height)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache
  ) {
    let plan = plan(proposal, subviews, &cache)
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
    subviews: Subviews, cache: inout Cache
  ) -> CGFloat? {
    guard isOnLine, guide == .firstTextBaseline else { return nil }
    return bounds.minY + plan(proposal, subviews, &cache).above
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

/// Parts of one row that share its width evenly. A part that is wider than its share keeps its own width, and the others
/// share the rest.
struct Evenly: Layout {
  /// How wide each part is in a row of this width.
  static func widths(_ ideals: [CGFloat], in width: CGFloat) -> [CGFloat] {
    var widths = ideals
    var (left, count) = (width, ideals.count)
    for place in ideals.indices.sorted(by: { ideals[$0] > ideals[$1] }) {
      widths[place] = max(ideals[place], left / CGFloat(count))
      left -= widths[place]
      count -= 1
    }
    return widths
  }

  private func widths(_ proposal: ProposedViewSize, _ subviews: Subviews) -> [CGFloat] {
    let ideals = subviews.map { $0.sizeThatFits(.unspecified).width }
    guard let width = proposal.width, width.isFinite else { return ideals }
    return Self.widths(ideals, in: width)
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let widths = widths(proposal, subviews)
    let heights = Swift.zip(subviews, widths).map {
      $0.sizeThatFits(ProposedViewSize(width: $1, height: proposal.height)).height
    }
    return CGSize(width: widths.reduce(0, +), height: heights.max() ?? 0)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    var x = bounds.minX
    for (view, width) in Swift.zip(subviews, widths(proposal, subviews)) {
      view.place(
        at: CGPoint(x: x, y: bounds.midY), anchor: .leading,
        proposal: ProposedViewSize(width: width, height: bounds.height))
      x += width
    }
  }
}

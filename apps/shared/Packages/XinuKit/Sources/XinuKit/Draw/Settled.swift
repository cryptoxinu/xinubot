import SwiftUI

/// Keeps how tall a part is for each width, until something in it changes. How tall a part of a view is never depends
/// on the height that it is offered; without this the stacks around a long table ask every cell of it several times
/// for each letter that is typed beside it.
struct Settled: Layout {
  typealias Cache = [CGFloat?: CGSize]

  func makeCache(subviews: Subviews) -> Cache { [:] }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
    if let known = cache[proposal.width] { return known }
    let size = subviews.reduce(into: CGSize.zero) { size, view in
      let own = view.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
      size = CGSize(width: max(size.width, own.width), height: max(size.height, own.height))
    }
    cache[proposal.width] = size
    return size
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache
  ) {
    for view in subviews {
      view.place(at: bounds.origin, proposal: ProposedViewSize(width: proposal.width, height: nil))
    }
  }
}

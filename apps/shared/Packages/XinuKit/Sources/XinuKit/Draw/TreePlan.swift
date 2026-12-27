import CoreGraphics
import Look
import XinuProtocol

/// Where the boxes of a tree stand. A cup runs to its final at the right, a family from its eldest at the left, and a
/// chain in which nothing branches goes down.
struct TreePlan {
  struct Box {
    /// Which node of the block it is.
    let node: Int
    let frame: CGRect
    /// Over the first box of a round.
    let round: String?
  }
  struct Link {
    let from: CGPoint
    let to: CGPoint
    /// This match is over, so its winner has gone this way.
    let isDecided: Bool
  }

  let size: CGSize
  let isUpright: Bool
  var boxes: [Box] = []
  var links: [Link] = []
  /// How many boxes a card leaves out.
  let hidden: Int

  /// So many ends are seen in a card.
  static let endsInCard = 4
  private static let longestTitle = 40
  private static let longestSide = 24
  private static let longestDetail = 60

  /// Whether every word has room in a box. Longer ones are read as a list.
  static func fits(_ block: TreeBlock) -> Bool {
    block.nodes.allSatisfy { node in
      (node.title?.count ?? 0) <= longestTitle && (node.detail?.count ?? 0) <= longestDetail
        && (node.sides ?? []).allSatisfy { $0.title.count <= longestSide }
    }
  }

  private static func goesDown(_ block: TreeBlock, _ kin: Kin) -> Bool {
    block.kind == .chain && kin.children.allSatisfy { $0.count < 2 }
  }

  /// How many boxes a card leaves out, at any width.
  static func hiddenInCard(_ block: TreeBlock) -> Int {
    let kin = Kin(block.nodes)
    return block.nodes.count - kin.first(endsInCard, isUpright: goesDown(block, kin)).count
  }

  init(_ block: TreeBlock, width: CGFloat, letter: CGFloat, isShort: Bool) {
    let nodes = block.nodes
    let kin = Kin(nodes)
    isUpright = Self.goesDown(block, kin)
    let shown = isShort ? kin.first(Self.endsInCard, isUpright: isUpright) : Set(nodes.indices)
    hidden = nodes.count - shown.count
    let deepest = shown.map { kin.depth[$0] }.max() ?? 0
    // By ends for a tree, by steps for what goes down.
    let rows = Self.rows(kin, shown, isUpright: isUpright)

    let box = KitSize.treeBox * letter
    let gap = KitSize.treeGap
    let hasRounds = nodes.contains { $0.round != nil }
    let hasLines = nodes.contains { ($0.sides ?? []).isEmpty == false && $0.detail != nil }
    let top = hasRounds ? KitSize.treeRound * letter : 0
    let step = isUpright ? box + gap : KitSize.treeRow * letter
    let columns = CGFloat(isUpright ? 1 : deepest + 1)
    let room = (width - gap * (columns - 1)) / columns
    let wide =
      isUpright
      ? min(width, KitSize.chainMost)
      : min(max(room, KitSize.treeLeast * letter), max(KitSize.treeMost * letter, 0))

    var frames: [Int: CGRect] = [:]
    for (node, row) in rows {
      let column = block.kind == .family ? kin.depth[node] : deepest - kin.depth[node]
      let x = isUpright ? 0 : CGFloat(column) * (wide + gap)
      frames[node] = CGRect(x: x, y: top + row * step, width: wide, height: box)
    }
    // From top to bottom in each column, so that a round is named over its first box.
    var named: [CGFloat: String] = [:]
    let order = frames.keys.sorted { one, other in
      let (a, b) = (frames[one] ?? .zero, frames[other] ?? .zero)
      return (a.minX, a.minY, one) < (b.minX, b.minY, other)
    }
    for node in order {
      guard let frame = frames[node] else { continue }
      let round = nodes[node].round
      let isFirst = round != nil && named[frame.minX] != round
      named[frame.minX] = round
      boxes.append(Box(node: node, frame: frame, round: isFirst ? round : nil))
      guard let next = kin.parent[node], let to = frames[next] else { continue }
      let isDecided = block.kind == .cup && nodes[node].done == true
      links.append(Self.link(frame, to, isUpright: isUpright, isDecided: isDecided))
    }
    // What is decided lies over what is not.
    links.sort { !$0.isDecided && $1.isDecided }
    let end = boxes.map(\.frame.maxY).max() ?? 0
    size = CGSize(
      width: boxes.map(\.frame.maxX).max() ?? wide,
      height: end + (hasLines ? KitSize.treeRound * letter : 0))
  }

  private static func link(_ box: CGRect, _ next: CGRect, isUpright: Bool, isDecided: Bool) -> Link
  {
    if isUpright {
      return Link(
        from: CGPoint(x: box.midX, y: box.maxY), to: CGPoint(x: next.midX, y: next.minY),
        isDecided: isDecided)
    }
    let isAfter = next.minX > box.minX
    return Link(
      from: CGPoint(x: isAfter ? box.maxX : box.minX, y: box.midY),
      to: CGPoint(x: isAfter ? next.minX : next.maxX, y: next.midY), isDecided: isDecided)
  }

  /// The row of each box: the ends stand below each other, and every other in the middle of what leads to it.
  private static func rows(_ kin: Kin, _ shown: Set<Int>, isUpright: Bool) -> [Int: CGFloat] {
    var rows: [Int: CGFloat] = [:]
    var next: CGFloat = 0
    func place(_ node: Int) -> CGFloat {
      let before = kin.children[node].filter(shown.contains).map(place)
      let row: CGFloat
      if !isUpright, let first = before.first, let last = before.last {
        row = (first + last) / 2
      } else {
        row = next
        next += 1
      }
      rows[node] = row
      return row
    }
    // Where a card leaves out the end of a chain, the last one that is seen stands for it.
    let ends = shown.filter { node in kin.parent[node].map { !shown.contains($0) } ?? true }
    for node in ends.sorted() { _ = place(node) }
    return rows
  }

  /// The box over which one is let go, other than itself.
  func landing(of box: Int, moved way: CGSize) -> Int? {
    guard boxes.indices.contains(box) else { return nil }
    let from = boxes[box].frame
    let point = CGPoint(x: from.midX + way.width, y: from.midY + way.height)
    let found = boxes.firstIndex { $0.frame.contains(point) }
    return found == box ? nil : found
  }
}

/// Who leads to whom. A bot may send a ring, and one of its boxes is then its end.
private struct Kin {
  private(set) var parent: [Int?]
  private(set) var children: [[Int]]
  private(set) var depth: [Int]
  var roots: [Int] { parent.indices.filter { parent[$0] == nil } }

  init(_ nodes: [TreeNode]) {
    let places = Dictionary(nodes.enumerated().map { ($1.id, $0) }) { first, _ in first }
    var parent = nodes.map { node in node.to.flatMap { places[$0] } }
    for start in parent.indices {
      var seen: Set<Int> = [start]
      var at = parent[start]
      while let node = at {
        if node == start { parent[start] = nil }
        if !seen.insert(node).inserted { break }
        at = parent[node]
      }
    }
    var children = [[Int]](repeating: [], count: nodes.count)
    for (node, next) in parent.enumerated() { if let next { children[next].append(node) } }
    depth = parent.indices.map { start in
      var (steps, at) = (0, parent[start])
      while let node = at { (steps, at) = (steps + 1, parent[node]) }
      return steps
    }
    self.parent = parent
    self.children = children
  }

  /// What a card shows: the last rounds, as far back as there are at most so many ends; of a chain its first steps.
  func first(_ most: Int, isUpright: Bool) -> Set<Int> {
    let all = Array(parent.indices)
    if isUpright {
      let steps = all.sorted { (-depth[$0], $0) < (-depth[$1], $1) }
      return Set(steps.count == most + 1 ? steps[...] : steps.prefix(most))
    }
    var shown = Set(roots.prefix(most))
    for level in 1..<max(all.count, 2) {
      let more = shown.union(all.filter { depth[$0] == level && shown.contains(parent[$0] ?? -1) })
      let ends = more.count { node in !children[node].contains(where: more.contains) }
      guard more.count > shown.count, ends <= most else { break }
      shown = more
    }
    return shown
  }
}

import Look
import SwiftUI
import XinuProtocol

/// Who plays whom, who comes from whom, or what follows what, with lines between the boxes.
struct TreeView: View {
  let block: TreeBlock
  @Environment(KitModel.self) private var model
  @Environment(\.kitForm) private var form
  @Environment(\.dynamicTypeSize) private var size
  @ScaledMetric(relativeTo: .footnote) private var letter: CGFloat = 1

  var body: some View {
    if size.isAccessibilitySize || !TreePlan.fits(block) {
      ListView(block: block.plain)
    } else {
      WithClock { clock in
        KitGroup(title: block.title, aside: block.aside?.amount(clock, in: model.view)) {
          VStack(alignment: .leading, spacing: KitSpace.stats) {
            tree
            if hidden > 0 { MoreLine(words: KitWords.hidden(hidden)) }
            if block.nodes.contains(where: { $0.pick == true }) { MeansLine(words: block.means) }
            PutBack(block: block.id)
          }
        }
      }
    }
  }

  private var isShort: Bool { form == .card }
  private var hidden: Int { isShort ? TreePlan.hiddenInCard(block) : 0 }

  private var tree: some View {
    HighFor(
      height: { [block, letter, isShort] in
        TreePlan(block, width: $0, letter: letter, isShort: isShort).size.height
      }
    ) {
      GeometryReader { place in
        let plan = TreePlan(block, width: place.size.width, letter: letter, isShort: isShort)
        if plan.size.width > place.size.width + 1 {
          StripScroll { Boxes(block: block, plan: plan) }
        } else {
          Boxes(block: block, plan: plan)
        }
      }
    }
    .environment(\.layoutDirection, .leftToRight)
  }
}

private struct Boxes: View {
  let block: TreeBlock
  let plan: TreePlan
  @Environment(KitModel.self) private var model
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @GestureState private var flight: Flight?

  /// Who has won a match is a fact, and no finger changes it.
  private var canMove: Bool { block.kind != .cup && plan.boxes.count > 1 }

  var body: some View {
    let target = flight.flatMap { plan.landing(of: $0.thing, moved: $0.way) }
    ZStack(alignment: .topLeading) {
      ForEach(Array(plan.links.enumerated()), id: \.offset) { _, link in
        LinkLine(link: link)
          .stroke(
            link.isDecided ? AnyShapeStyle(KitTone.full) : AnyShapeStyle(Tint.hairline),
            style: StrokeStyle(lineWidth: KitSize.treeLine, lineCap: .round, lineJoin: .round))
      }
      .accessibilityHidden(true)
      ForEach(Array(plan.boxes.enumerated()), id: \.offset) { place, box in
        self.box(box, place, isTarget: target == place)
      }
    }
    .frame(width: plan.size.width, height: plan.size.height, alignment: .topLeading)
    .accessibilityElement(children: .contain)
    .sensoryFeedback(.selection, trigger: target) { $1 != nil }
  }

  @ViewBuilder private func box(_ box: TreePlan.Box, _ place: Int, isTarget: Bool) -> some View {
    let node = block.nodes[box.node]
    let way = flight.flatMap { $0.thing == place ? $0.way : nil }
    let shape = RoundedRectangle.kit(KitCorner.treeBox)
    if let round = box.round {
      caption(round).position(
        x: box.frame.midX, y: box.frame.minY - KitSize.treeRound / 2
      )
      .accessibilityHidden(true)
    }
    if let detail = node.detail, node.sides?.isEmpty == false {
      caption(detail).position(x: box.frame.midX, y: box.frame.maxY + KitSize.treeRound / 2)
        .accessibilityHidden(true)
    }
    let whole = ZStack {
      if way != nil { GhostLine(outline: shape) }
      NodeBox(node: node, isUpright: plan.isUpright, isLifted: way != nil).inFlight(way)
      if isTarget { shape.stroke(Tint.ink, lineWidth: KitSize.landing) }
    }
    .frame(width: box.frame.width, height: box.frame.height)
    .contentShape(.rect)
    Group {
      if canMove { whole.carried(place, $flight) { land(place, $0) } } else { whole }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: name(node)))
    .accessibilityValue(Text(verbatim: said(node)))
    .accessibilityActions {
      if canMove {
        ForEach(others(place), id: \.self) { other in
          Button(KitWords.swap(with: name(block.nodes[plan.boxes[other].node]))) {
            swap(place, other)
          }
        }
      }
    }
    .accessibilitySortPriority(Double(plan.boxes.count - place))
    .position(x: box.frame.midX, y: box.frame.midY)
    .zIndex(way == nil ? 0 : 1)
  }

  /// As wide as the words in the box under it.
  private func caption(_ words: String) -> some View {
    Text(verbatim: words).letters(.cellNote).foregroundStyle(Tint.text2).lineLimit(1)
      .minimumScaleFactor(KitSize.tileShrink)
      .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, KitSpace.treeBox)
      .frame(width: plan.boxes.first?.frame.width)
  }

  private func name(_ node: TreeNode) -> String {
    node.title ?? (node.sides ?? []).map(\.title).joined(separator: " \u{2013} ")
  }

  /// The round, the score, when it is, and where it leads.
  private func said(_ node: TreeNode) -> String {
    let sides = node.sides ?? []
    let scores = sides.compactMap { side in
      side.score.flatMap { Value($0)?.plainWords }.map { "\(side.title) \($0)" }
    }
    let won = sides.first { $0.won == true }.map { KitWords.won($0.title) }
    let next = block.nodes.first { $0.id == node.to }.map(name).flatMap { $0.isEmpty ? nil : $0 }
    let pick = node.pick == true ? block.means ?? KitWords.pick : nil
    let way = block.kind == .cup ? nil : next.map { "\u{2192} \($0)" }
    let rest = [won, node.detail, pick, way].compactMap(\.self)
    return ([node.round].compactMap(\.self) + scores + rest).joined(separator: ", ")
  }

  private static let others = 7

  /// The boxes that stand next in the order in which they are read.
  private func others(_ place: Int) -> [Int] {
    Array(
      plan.boxes.indices.filter { $0 != place }.sorted { abs($0 - place) < abs($1 - place) }
        .prefix(Self.others))
  }

  private func land(_ place: Int, _ way: CGSize) {
    if let other = plan.landing(of: place, moved: way) { swap(place, other) }
  }

  private func swap(_ one: Int, _ other: Int) {
    let order = Rules.swapped(
      block.nodes.map(\.id), plan.boxes[one].node, plan.boxes[other].node)
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) {
      model.arrange(block.id, as: order)
    }
  }
}

private struct NodeBox: View {
  let node: TreeNode
  let isUpright: Bool
  let isLifted: Bool
  @Environment(\.kitBot) private var bot

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let sides = node.sides, !sides.isEmpty {
        ForEach(Array(sides.enumerated()), id: \.offset) { _, side in line(side) }
      } else if isUpright {
        Beside(gap: Space.s, isOnLine: false) {
          title.frame(maxWidth: .infinity, alignment: .leading)
          if let detail = node.detail { note(detail).multilineTextAlignment(.trailing) }
        }
      } else {
        title
        if let detail = node.detail { note(detail) }
      }
    }
    .padding(.horizontal, KitSpace.treeBox)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .lifted(
      isLifted ? .pop : .card, in: RoundedRectangle.kit(KitCorner.treeBox),
      fill: node.pick == true ? BotTint(bot.colour).lead : Tint.raised)
  }

  private var title: some View {
    Text(verbatim: node.title ?? "").letters(.treeStrong).foregroundStyle(Tint.ink)
      .lineLimit(node.detail == nil || isUpright ? 2 : 1).minimumScaleFactor(KitSize.tileShrink)
  }

  private func note(_ words: String) -> some View {
    Text(verbatim: words).letters(.cellNote).foregroundStyle(Tint.text2)
      .lineLimit(isUpright ? 2 : 1).minimumScaleFactor(KitSize.tileShrink)
  }

  private func line(_ side: Side) -> some View {
    HStack(spacing: Space.xs) {
      Text(verbatim: side.title).lineLimit(1).minimumScaleFactor(KitSize.tileShrink)
        .frame(maxWidth: .infinity, alignment: .leading)
      if let score = side.score.flatMap({ Value($0)?.plainWords }) {
        Text(verbatim: score).lineLimit(1).layoutPriority(1)
      }
    }
    .letters(side.won == true ? .treeStrong : .treeText)
    .foregroundStyle(side.won == true ? Tint.ink : Tint.text2)
  }
}

/// From the side of one box to that of the next, round where it turns.
private struct LinkLine: Shape {
  let link: TreePlan.Link

  func path(in rect: CGRect) -> Path {
    Path { path in
      let (from, to) = (link.from, link.to)
      path.move(to: from)
      let rise = abs(to.y - from.y)
      // Below each other, or side by side: nothing turns.
      guard rise > 1, abs(to.x - from.x) > 1 else { return path.addLine(to: to) }
      let half = (from.x + to.x) / 2
      let corner = min(KitCorner.treeLine, rise / 2, abs(to.x - from.x) / 2)
      let (turn, end) = (CGPoint(x: half, y: from.y), CGPoint(x: half, y: to.y))
      path.addArc(tangent1End: turn, tangent2End: end, radius: corner)
      path.addArc(tangent1End: end, tangent2End: to, radius: corner)
      path.addLine(to: to)
    }
  }
}

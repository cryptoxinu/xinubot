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
      VStack(alignment: .leading, spacing: KitSpace.stats) {
        ListView(block: block.plain, tree: block)
        PutBack(block: block.id)
      }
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

/// Both boxes and rows offer swaps in reading order. A card may show only part of the tree.
struct TreeSwaps {
  private let block: TreeBlock
  private let shown: [Int]

  init(_ block: TreeBlock, boxes: [TreePlan.Box]) {
    self.block = block
    shown = boxes.map(\.node)
  }

  init(_ block: TreeBlock, rows: [[ListRowWords]]) {
    self.block = block
    let places = Dictionary(block.nodes.enumerated().map { ($1.id, $0) }) { first, _ in first }
    shown = rows.joined().compactMap { $0.id.flatMap { places[$0] } }
  }

  /// Who has won a match is a fact, and no finger changes it.
  var canMove: Bool { block.kind != .cup && shown.count > 1 }

  func place(of row: ListRowWords) -> Int? {
    guard canMove else { return nil }
    return shown.firstIndex { block.nodes[$0].id == row.id }
  }

  private static let most = 7

  func others(_ place: Int) -> [Int] {
    guard canMove else { return [] }
    return Array(
      shown.indices.filter { $0 != place }.sorted { abs($0 - place) < abs($1 - place) }
        .prefix(Self.most))
  }

  func actionName(_ other: Int) -> String {
    KitWords.swap(with: block.nodes[shown[other]].treeName)
  }

  @MainActor func swap(_ one: Int, _ other: Int, in model: KitModel, reduceMotion: Bool) {
    let order = Rules.swapped(block.nodes.map(\.id), shown[one], shown[other])
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) {
      model.arrange(block.id, as: order)
    }
  }

  @MainActor func buttons(_ place: Int, in model: KitModel, reduceMotion: Bool) -> some View {
    ForEach(others(place), id: \.self) { other in
      Button(actionName(other)) {
        swap(place, other, in: model, reduceMotion: reduceMotion)
      }
    }
  }
}

extension TreeNode {
  fileprivate var treeName: String {
    title ?? (sides ?? []).map(\.title).joined(separator: " \u{2013} ")
  }
}

private struct Boxes: View {
  let block: TreeBlock
  let plan: TreePlan
  let swaps: TreeSwaps
  @Environment(KitModel.self) private var model
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @GestureState private var flight: Flight?

  init(block: TreeBlock, plan: TreePlan) {
    self.block = block
    self.plan = plan
    swaps = TreeSwaps(block, boxes: plan.boxes)
  }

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
      if swaps.canMove { whole.carried(place, $flight) { land(place, $0) } } else { whole }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: node.treeName))
    .accessibilityValue(Text(verbatim: said(node)))
    .accessibilityActions { swaps.buttons(place, in: model, reduceMotion: reduceMotion) }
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

  /// The round, the score, when it is, and where it leads.
  private func said(_ node: TreeNode) -> String {
    let sides = node.sides ?? []
    let scores = sides.compactMap { side in
      side.score.flatMap { Value($0)?.plainWords }.map { "\(side.title) \($0)" }
    }
    let won = sides.first { $0.won == true }.map { KitWords.won($0.title) }
    let next = block.nodes.first { $0.id == node.to }?.treeName
    let pick = node.pick == true ? block.means ?? KitWords.pick : nil
    let way = block.kind == .cup ? nil : next.flatMap { $0.isEmpty ? nil : "\u{2192} \($0)" }
    let rest = [won, node.detail, pick, way].compactMap(\.self)
    return ([node.round].compactMap(\.self) + scores + rest).joined(separator: ", ")
  }

  private func land(_ place: Int, _ way: CGSize) {
    if let other = plan.landing(of: place, moved: way) {
      swaps.swap(place, other, in: model, reduceMotion: reduceMotion)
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

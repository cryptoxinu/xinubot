import Look
import SwiftUI
import XinuProtocol

/// Things in lanes, best first or step by step. A finger carries each to another place.
struct BoardView: View {
  let block: BoardBlock
  @Environment(KitModel.self) private var model
  @Environment(\.kitForm) private var form

  var body: some View {
    WithClock { clock in
      KitGroup(title: block.title, aside: block.aside?.amount(clock, in: model.view)) {
        VStack(alignment: .leading, spacing: KitSpace.heading) {
          Lanes(block: block, cut: BoardCut(block, in: form))
          PutBack(block: block.id)
        }
      }
    }
  }
}

/// How much of a board its place has room for.
struct BoardCut: Equatable {
  /// How many things of each lane are seen, for the lanes that are.
  let seen: [Int]
  let hidden: Int

  static let lanes = 4
  static let things = 6

  init(_ block: BoardBlock, in form: KitForm) {
    let counts = block.lanes.map(\.tokens.count)
    // A line that hides one thing is about as high as the thing.
    seen =
      form == .card
      ? counts.prefix(Self.lanes).map { $0 == Self.things + 1 ? $0 : min($0, Self.things) } : counts
    hidden = counts.reduce(0, +) - seen.reduce(0, +)
  }
}

/// Where everything on a board stands, in the space of the board.
struct BoardPlaces: Equatable {
  var lanes: [Int: CGRect] = [:]
  /// By the number of the thing, counted over all lanes.
  var things: [Int: CGRect] = [:]

  /// The lane, and how many of its other things stand before the point. `held`: the things that are seen of each lane.
  func landing(
    of thing: Int, moved way: CGSize, among held: [[Int]], isRightToLeft: Bool = false
  ) -> (lane: Int, at: Int)? {
    guard let from = things[thing] else { return nil }
    let point = CGPoint(x: from.midX + way.width, y: from.midY + way.height)
    func away(_ frame: CGRect) -> CGFloat {
      max(frame.minY - point.y, point.y - frame.maxY, 0)
    }
    let known = held.indices.compactMap { lane in lanes[lane].map { (lane: lane, away: away($0)) } }
    guard let lane = known.min(by: { $0.away < $1.away })?.lane else { return nil }
    let before = held[lane].count { other in
      guard other != thing, let frame = things[other] else { return false }
      let half = KitSpace.token / 2
      if point.y > frame.maxY + half { return true }
      if point.y < frame.minY - half { return false }
      return isRightToLeft ? frame.midX > point.x : frame.midX < point.x
    }
    return (lane, before)
  }
}

private struct Lanes: View {
  let block: BoardBlock
  let cut: BoardCut
  @Environment(KitModel.self) private var model
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.layoutDirection) private var direction
  @GestureState private var flight: Flight?
  @State private var places = BoardPlaces()

  /// The numbers of the things that are seen of each lane.
  private var held: [[Int]] {
    var next = 0
    return Swift.zip(block.lanes, cut.seen).map { lane, seen in
      defer { next += lane.tokens.count }
      return Array(next..<next + seen)
    }
  }

  var body: some View {
    let held = held
    let hasLetters = block.lanes.allSatisfy { $0.letter?.isEmpty == false }
    let target = flight.flatMap { landing(of: $0.thing, moved: $0.way) }?.lane
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(held.enumerated()), id: \.offset) { place, things in
        let isFlying = flight.map { things.contains($0.thing) } ?? false
        LaneRow(lane: block.lanes[place], place: place, hasLetter: hasLetters) {
          ForEach(things, id: \.self) { thing in
            token(thing, in: place, at: thing - (things.first ?? 0))
          }
        }
        .background {
          if target == place, !isFlying {
            RoundedRectangle.kit(KitCorner.block).fill(Tint.fillSoft)
          }
        }
        .overlay(alignment: .top) {
          if place > 0 { Rectangle().fill(Tint.hairline).frame(height: KitSize.outline) }
        }
        .onGeometryChange(for: CGRect.self, of: { [id = block.id] in $0.frame(in: .named(id)) }) {
          places.lanes[place] = $0
        }
        // What is carried passes over the other lanes.
        .zIndex(isFlying ? 1 : 0)
      }
      if let more { MoreLine(words: more) }
      if block.lanes.contains(where: { $0.tokens.contains { $0.pick == true } }) {
        MeansLine(words: block.means).padding(.top, KitSpace.heading)
      }
    }
    .coordinateSpace(.named(block.id))
    .sensoryFeedback(.selection, trigger: flight?.thing) { $1 != nil }
  }

  private var more: String? {
    let words = [cut.hidden > 0 ? KitWords.hidden(cut.hidden) : nil, block.more]
    return words.compactMap(\.self).nonEmpty?.joined(separator: ". ")
  }

  private func token(_ thing: Int, in lane: Int, at place: Int) -> some View {
    let token = block.lanes[lane].tokens[place]
    let way = flight.flatMap { $0.thing == thing ? $0.way : nil }
    return ZStack {
      if way != nil { GhostLine(outline: Capsule()) }
      TokenView(token: token, isLifted: way != nil).inFlight(way)
    }
    .contentShape(.capsule)
    .carried(thing, $flight) { land(thing, $0) }
    .onGeometryChange(for: CGRect.self, of: { [id = block.id] in $0.frame(in: .named(id)) }) {
      places.things[thing] = $0
    }
    .zIndex(way == nil ? 0 : 1)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: token.title))
    .accessibilityValue(Text(verbatim: said(token, in: lane)))
    .accessibilityActions {
      if lane > 0 || place > 0 { step(KitWords.moveUp, token, lane, place, by: -1) }
      if lane + 1 < cut.seen.count || place + 1 < cut.seen[lane] {
        step(KitWords.moveDown, token, lane, place, by: 1)
      }
    }
  }

  private func said(_ token: Token, in lane: Int) -> String {
    [block.lanes[lane].title, token.pick == true ? block.means ?? KitWords.pick : nil]
      .compactMap(\.self).joined(separator: ", ")
  }

  /// One place up or down, and from the end of a lane into the next one.
  private func step(_ words: String, _ token: Token, _ lane: Int, _ place: Int, by way: Int)
    -> some View
  {
    Button(words) {
      let next = place + way
      if next < 0 {
        put(token, in: lane - 1, at: cut.seen[lane - 1])
      } else if next >= cut.seen[lane] {
        put(token, in: lane + 1, at: 0)
      } else {
        put(token, in: lane, at: next)
      }
    }
  }

  private func landing(of thing: Int, moved way: CGSize) -> (lane: Int, at: Int)? {
    places.landing(of: thing, moved: way, among: held, isRightToLeft: direction == .rightToLeft)
  }

  private func land(_ thing: Int, _ way: CGSize) {
    guard let to = landing(of: thing, moved: way),
      let from = held.firstIndex(where: { $0.contains(thing) }), let first = held[from].first,
      // Let go where it was: nothing was moved.
      to.lane != from || to.at != thing - first
    else { return }
    put(block.lanes[from].tokens[thing - first], in: to.lane, at: to.at)
  }

  private func put(_ token: Token, in lane: Int, at place: Int) {
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) {
      model.arrange(
        block.id, as: Rules.moved(token.id ?? token.title, in: block, to: lane, at: place))
    }
  }
}

/// A lane: its mark at the left, or its name above where no letter stands for it.
private struct LaneRow<Things: View>: View {
  let lane: Lane
  let place: Int
  let hasLetter: Bool
  @ViewBuilder let things: Things
  @Environment(\.dynamicTypeSize) private var size
  @Environment(\.kitBot) private var bot

  var body: some View {
    let isStacked = !hasLetter || size.isAccessibilitySize
    let layout =
      isStacked
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: KitSpace.token))
      : AnyLayout(HStackLayout(alignment: .top, spacing: KitSpace.lane))
    layout {
      if hasLetter { mark } else { Heading(title: lane.title, aside: count) }
      VStack(alignment: .leading, spacing: KitSpace.heading) {
        if hasLetter, lane.title != lane.letter {
          Text(verbatim: lane.title).letters(.small).foregroundStyle(Tint.text2).wraps()
        }
        if lane.tokens.isEmpty {
          Text(verbatim: KitWords.nothingYet).letters(.small).foregroundStyle(Tint.text2).wraps()
            .frame(minHeight: KitSize.token)
        } else {
          Sentence(gap: KitSpace.token, line: KitSize.token, between: KitSpace.token) { things }
        }
      }
      .padding(.top, isStacked ? 0 : KitSpace.laneTop)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.vertical, KitSpace.laneEdge)
  }

  private var count: String? { lane.tokens.isEmpty ? nil : "\(lane.tokens.count)" }

  private var mark: some View {
    let tint = BotTint(bot.colour)
    return Text(verbatim: lane.letter ?? "").letters(.tab).foregroundStyle(tint.onLane(place))
      .lineLimit(1).minimumScaleFactor(KitSize.tileShrink)
      .dynamicTypeSize(...DynamicTypeSize.xxLarge)
      .frame(width: KitSize.laneMark, height: KitSize.laneMark)
      .background(tint.lane(place), in: .kit(KitCorner.laneMark))
      .accessibilityLabel(Text(verbatim: lane.title)).accessibilityAddTraits(.isHeader)
  }
}

private struct TokenView: View {
  let token: Token
  let isLifted: Bool
  @Environment(\.kitBot) private var bot

  var body: some View {
    HStack(spacing: Space.tight) {
      if let sign { Text(verbatim: sign).letters(token.emoji == nil ? .letters : .control) }
      Text(verbatim: token.title).letters(.control).multilineTextAlignment(.leading).wraps()
    }
    .foregroundStyle(Tint.ink)
    .padding(.leading, sign == nil ? KitSpace.tokenEdge : KitSpace.tokenEdgeMarked)
    .padding(.trailing, KitSpace.tokenEdge).padding(.vertical, KitSpace.sign)
    .frame(minHeight: KitSize.token)
    .lifted(
      isLifted ? .pop : .card, in: Capsule(),
      fill: token.pick == true ? BotTint(bot.colour).lead : Tint.raised)
  }

  private var sign: String? { token.emoji ?? token.letters }
}
